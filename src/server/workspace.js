import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, realpath, readdir, rename, writeFile, unlink, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scanRepository, readSource, workingTreeRevision } from '../analysis/scanner.js';
import { scanSettings, scannerOptions } from './scan-settings.js';
import { SCANNER_VERSION } from '../scanner-version.js';
import { parseRule, evaluateRule, analyzeRuleRelationships, validateRuleSelectors } from './rules.js';
import { interpret, modelSettings } from './model.js';
import { queryWorkspace, workspaceMetadata } from './query.js';
import { pageSourceText, searchSourceText } from './source-navigation.js';
import {
  AgentAnalysisError,
  buildAgentContext,
  emptyAgentAnalysis,
  markAgentAnalysisStale,
  nextStateRevision,
  repositoryId,
  validateAndMergeAgentAnalysis,
  verifyAgentAnalysisEvidence,
} from './agent-analysis.js';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const inside = (parent, child) => {
  const relative = path.relative(parent, child);
  return (
    relative === '' ||
    (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
  );
};

async function optionalText(filename) {
  try {
    return await readFile(filename, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function atomicWrite(filename, text) {
  const temporary = filename + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, text, { flag: 'wx', mode: 0o600 });
    await rename(temporary, filename);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

function selectedFiles(snapshot, selection) {
  const { kind, id } = selection;
  if (kind === 'repository' && id === 'repository') return snapshot.files;
  if (kind === 'component') {
    const component = snapshot.components.find((item) => item.id === id);
    if (component) return snapshot.files.filter((file) => file.componentId === id);
  }
  if (kind === 'edge') {
    const edge = snapshot.edges.find((item) => item.id === id);
    if (edge) return snapshot.files.filter((file) => file.id === edge.sourceId || file.id === edge.targetId);
  }
  const file = snapshot.files.find((item) =>
    kind === 'file' ? item.id === id : kind === 'symbol' && item.symbols.some((symbol) => symbol.id === id)
  );
  if (file) return [file];
  throw new Error('This item is missing from the current snapshot.');
}

function interpretationFingerprint(snapshot, rules, selection, result) {
  const subjects = selectedFiles(snapshot, selection);
  const ids = new Set([
    ...subjects.map((file) => file.id),
    ...(result.observedFileIds ?? result.metadata?.observedFileIds ?? []),
    ...result.references.map((ref) => ref.fileId),
  ]);
  for (const group of result.groups ?? []) for (const fileId of group.fileIds) ids.add(fileId);
  for (const record of [...(result.evidence ?? []), ...(result.relationships ?? [])]) {
    for (const ref of record.references ?? []) ids.add(ref.fileId);
  }
  const edges = snapshot.edges.filter((edge) => ids.has(edge.sourceId) || ids.has(edge.targetId));
  const support = new Set([...ids, ...edges.flatMap((edge) => [edge.sourceId, edge.targetId])]);
  const documents = snapshot.files.filter((file) => support.has(file.id)).map((file) => [file.id, file.hash]);
  const relevant = rules.filter(
    (item) =>
      (result.ruleIds ?? result.metadata?.ruleIds ?? []).includes(item.rule.id) ||
      item.evaluation.included.some((id) => ids.has(id))
  );
  return digest([selection, documents, edges, relevant.map((item) => [item.rule, item.stale])]);
}

function materializeRules(entries, snapshot) {
  return entries.map((entry) => {
    const evaluation = evaluateRule(snapshot, entry.rule);
    return {
      ...entry,
      stale: Boolean(entry.stale || evaluation.selectorDiagnostics?.length),
      evaluation,
    };
  });
}

async function readRules(dir, snapshot, previous = []) {
  const entries = [];
  const errors = [];
  for (const name of (await readdir(dir)).filter((name) => /\.ya?ml$/i.test(name)).sort()) {
    try {
      const filename = path.join(dir, name);
      if (!inside(dir, await realpath(filename)) || (await stat(filename)).size > 65536)
        throw new Error('Rule must be a local YAML file under 64 KiB.');
      const raw = await readFile(filename, 'utf8');
      const reusable = previous.find(
        (item) =>
          item.name === name &&
          item.raw === raw &&
          !item.stale &&
          item.evaluation?.evaluatedRevision === snapshot.revision
      );
      if (reusable) {
        if (entries.some((item) => item.rule.id === reusable.rule.id)) {
          throw new Error('Duplicate rule ID ' + reusable.rule.id);
        }
        entries.push(reusable);
        continue;
      }
      const rule = parseRule(raw);
      validateRuleSelectors(snapshot, rule);
      if (entries.some((item) => item.rule.id === rule.id)) throw new Error('Duplicate rule ID ' + rule.id);
      entries.push({ name, raw, rule, stale: false, evaluation: evaluateRule(snapshot, rule) });
    } catch (error) {
      errors.push(name + ' — ' + error.message);
      const good = previous.find((item) => item.name === name);
      if (good && !entries.some((item) => item.rule.id === good.rule.id)) {
        entries.push({
          ...good,
          stale: true,
          evaluation: evaluateRule(snapshot, good.rule),
        });
      }
    }
  }
  return { rules: entries, ruleErrors: errors };
}

/** Keep a repository's map, editable rules, and source-linked explanations together in a separate local workspace. */
export function createWorkspace(
  base = process.env.CTHRU_WORKSPACE || path.join(os.homedir(), '.cthru-workspace')
) {
  let current;
  let dir;
  const basePath = path.resolve(base);
  const lastFile = path.join(basePath, 'last.json');

  async function persist(candidate, folder = dir) {
    await atomicWrite(path.join(folder, 'analysis.json'), JSON.stringify(candidate));
  }

  function withCacheState(candidate, previousSnapshot = null) {
    const explanations = {};
    for (const [key, entry] of Object.entries(candidate.explanations ?? {})) {
      try {
        const signature = interpretationFingerprint(
          candidate.snapshot,
          candidate.rules,
          entry.selection,
          entry.result
        );
        explanations[key] = {
          ...entry,
          stale: signature !== entry.fingerprint || entry.model !== modelSettings().model,
        };
      } catch {
        explanations[key] = { ...entry, stale: true };
      }
    }
    return {
      ...candidate,
      explanations,
      agentAnalysis: markAgentAnalysisStale(
        candidate.agentAnalysis ?? emptyAgentAnalysis(),
        candidate.snapshot,
        candidate.rules,
        previousSnapshot
      ),
    };
  }

  async function scan(root, requestedSettings) {
    if (typeof root !== 'string' || !root.trim()) throw new Error('Enter a local repository directory.');
    const canonical = await realpath(path.resolve(root));
    // Check before creating storage, including when an ancestor of the workspace is selected.
    let actualBase = basePath;
    let existing = basePath;
    while (true) {
      try {
        actualBase = path.join(await realpath(existing), path.relative(existing, basePath));
        break;
      } catch (error) {
        if (error.code !== 'ENOENT' || existing === path.dirname(existing)) throw error;
        existing = path.dirname(existing);
      }
    }
    if (inside(canonical, actualBase) || inside(actualBase, canonical))
      throw new Error('Choose a repository separate from the Cthru analysis workspace.');
    const folder = path.join(actualBase, digest(canonical).slice(0, 20));
    await mkdir(folder, { recursive: true });
    if (path.relative(folder, await realpath(folder)) !== '') throw new Error('Invalid workspace directory.');
    const ruleDir = path.join(folder, 'rules');
    await mkdir(ruleDir, { recursive: true });
    if (path.relative(ruleDir, await realpath(ruleDir)) !== '') throw new Error('Invalid rules directory.');
    const previous = JSON.parse((await optionalText(path.join(folder, 'analysis.json'))) ?? 'null');
    const settings = scanSettings(requestedSettings, previous?.snapshot?.scanSettings);
    const startedAt = performance.now();
    const snapshot = await scanRepository(canonical, scannerOptions(settings));
    snapshot.scanSettings = settings;
    snapshot.scanElapsedMs = Math.round(performance.now() - startedAt);
    const readFailure = snapshot.warnings.find((warning) =>
      ['directory-read-error', 'read-error', 'stat-error'].includes(warning.code)
    );
    if (previous && readFailure)
      throw new Error(
        'Scan could not read ' +
          (readFailure.path || 'the repository') +
          '. The previous snapshot was retained.'
      );
    const { rules, ruleErrors } = await readRules(path.join(folder, 'rules'), snapshot, previous?.rules);
    const sameStructuralState =
      previous?.snapshot?.revision === snapshot.revision &&
      digest((previous?.rules ?? []).map((entry) => [entry.name, entry.raw, entry.stale])) ===
        digest(rules.map((entry) => [entry.name, entry.raw, entry.stale]));
    const candidate = withCacheState(
      {
        version: 2,
        repositoryId: repositoryId(snapshot),
        stateRevision:
          sameStructuralState && previous?.stateRevision ? previous.stateRevision : nextStateRevision(),
        snapshot,
        rules,
        ruleErrors,
        agentAnalysis: previous?.agentAnalysis ?? emptyAgentAnalysis(),
        validationErrors: previous?.validationErrors ?? [],
        explanations: previous?.explanations ?? {},
        investigations: previous?.investigations ?? {},
      },
      previous?.snapshot ?? null
    );
    await persist(candidate, folder);
    await atomicWrite(lastFile, JSON.stringify({ root: canonical }));
    current = candidate;
    dir = folder;
    return state();
  }

  function state() {
    if (!current) return { snapshot: null, model: modelSettings(), workspace: basePath, scannerVersion: SCANNER_VERSION };
    const relationships = analyzeRuleRelationships(
      current.snapshot,
      current.rules.map((entry) => entry.rule)
    );
    return {
      ...current,
      relationships,
      scannerVersion: SCANNER_VERSION,
      model: modelSettings(),
      workspace: dir,
    };
  }

  async function reloadRules() {
    if (!current) return state();
    const { rules, ruleErrors } = await readRules(path.join(dir, 'rules'), current.snapshot, current.rules);
    const definitions = entries => entries.map(({ name, raw, stale }) => [name, raw, stale]);
    if (digest(definitions(rules)) !== digest(definitions(current.rules)) ||
        digest(ruleErrors) !== digest(current.ruleErrors)) {
      const candidate = withCacheState({ ...current, rules, ruleErrors, stateRevision: nextStateRevision() });
      await persist(candidate);
      current = candidate;
    }
    return state();
  }

  async function initialize(defaultRoot, requestedSettings) {
    let root = defaultRoot;
    if (!root) {
      const last = JSON.parse((await optionalText(lastFile)) ?? 'null');
      root = last?.root;
    }
    root ||= process.cwd();
    try {
      await scan(root, requestedSettings);
    } catch (error) {
      let canonicalRoot;
      try {
        canonicalRoot = await realpath(path.resolve(root));
      } catch {
        canonicalRoot = path.resolve(root);
      }
      const folder = path.join(basePath, digest(canonicalRoot).slice(0, 20));
      const saved = JSON.parse((await optionalText(path.join(folder, 'analysis.json'))) ?? 'null');
      if ([1, 2].includes(saved?.version) && saved.snapshot.root === canonicalRoot) {
        saved.repositoryId ??= repositoryId(saved.snapshot);
        saved.stateRevision ??= nextStateRevision();
        saved.agentAnalysis ??= emptyAgentAnalysis();
        saved.validationErrors ??= [];
        current = withCacheState(
          { ...saved, rules: materializeRules(saved.rules, saved.snapshot) },
          saved.snapshot
        );
        dir = folder;
      }
      throw error;
    }
  }

  function guard(request) {
    if (!current || request.root !== current.snapshot.root || request.revision !== current.snapshot.revision)
      throw new Error('The active snapshot changed. Reload the map and try again.');
    if (request.stateRevision !== undefined && request.stateRevision !== current.stateRevision) {
      throw new AgentAnalysisError('Workspace state changed. Read current context and retry.', 'STATE_STALE');
    }
  }

  async function saveRule(raw, name, previousRaw, expectedStateRevision) {
    if (expectedStateRevision !== undefined && expectedStateRevision !== current.stateRevision) {
      throw new AgentAnalysisError('Workspace state changed. Refresh the rule before saving.', 'STATE_STALE');
    }
    if (typeof raw !== 'string' || Buffer.byteLength(raw) > 65536)
      throw new Error('Rule YAML must be under 64 KiB.');
    const rule = parseRule(raw);
    validateRuleSelectors(current.snapshot, rule);
    const existing = current.rules.find((item) => item.name === name);
    if (name && !existing) throw new Error('The saved rule changed. Refresh and try again.');
    if (existing && existing.rule.id !== rule.id) throw new Error('Keep the saved rule ID stable.');
    if (current.rules.some((item) => item.rule.id === rule.id && item !== existing))
      throw new Error('This rule ID already exists.');
    const fileName = existing?.name ?? rule.id + '.yaml';
    if (path.basename(fileName) !== fileName || !/^[a-zA-Z0-9_.-]+\.ya?ml$/.test(fileName))
      throw new Error('Use a filename-safe rule ID.');
    const ruleDir = path.join(dir, 'rules');
    if (path.relative(ruleDir, await realpath(ruleDir)) !== '')
      throw new Error('Rules directory moved. Refresh the workspace.');
    const filename = path.join(ruleDir, fileName);
    if ((await optionalText(filename)) !== (previousRaw ?? null))
      throw new Error('This rule file changed on disk. Refresh to load the latest version.');
    const rules = materializeRules(
      [...current.rules.filter((item) => item !== existing), { name: fileName, raw, rule, stale: false }],
      current.snapshot
    );
    const candidate = withCacheState(
      {
        ...current,
        rules,
        stateRevision: nextStateRevision(),
      },
      current.snapshot
    );
    await atomicWrite(filename, raw);
    await persist(candidate);
    current = candidate;
    return state();
  }

  async function explain(selection, force = false) {
    const key = JSON.stringify([selection.kind, selection.id]);
    const cached = current.explanations[key];
    if (cached && !cached.stale && !force) return cached;
    const files = new Set(selectedFiles(current.snapshot, selection).map((file) => file.id));
    const rules = current.rules
      .filter((item) => !item.stale && item.evaluation.included.some((id) => files.has(id)))
      .map((item) => item.rule);
    let result;
    try {
      result = await interpret(current.snapshot, selection, { rules });
    } catch (error) {
      const attempt = {
        status: 'failed',
        code: error.code || 'MODEL_UNAVAILABLE',
        revision: current.snapshot.revision,
        at: new Date().toISOString(),
      };
      const candidate = {
        ...current,
        investigations: { ...current.investigations, [key]: attempt },
      };
      await persist(candidate);
      current = candidate;
      throw error;
    }
    const entry = {
      selection,
      result,
      model: modelSettings().model,
      generatedAt: new Date().toISOString(),
      stale: false,
      fingerprint: interpretationFingerprint(current.snapshot, current.rules, selection, result),
    };
    const attempt = {
      status: 'completed',
      at: entry.generatedAt,
      revision: current.snapshot.revision,
    };
    const candidate = {
      ...current,
      explanations: { ...current.explanations, [key]: entry },
      investigations: { ...current.investigations, [key]: attempt },
    };
    await persist(candidate);
    current = candidate;
    return entry;
  }

  async function context(selection) {
    return buildAgentContext({
      snapshot: current.snapshot,
      rules: current.rules,
      analysis: current.agentAnalysis,
      selection,
      repositoryId: current.repositoryId,
      stateRevision: current.stateRevision,
      source: (fileId, start, end) => readSource(current.snapshot, fileId, start, end),
    });
  }

  function metadata() {
    return workspaceMetadata(current);
  }

  function query(request) {
    return queryWorkspace(current, request);
  }

  async function source(fileId, start, end) {
    const file = current.snapshot.files.find(
      (candidate) => candidate.id === fileId || candidate.path === fileId
    );
    const excerpt = await readSource(current.snapshot, fileId, start, end);
    return { ...excerpt, fileId: file.id, hash: file.hash };
  }

  async function sourcePage(fileId, start, end, startByte = 0) {
    const file = current.snapshot.files.find(
      (candidate) => candidate.id === fileId || candidate.path === fileId
    );
    const excerpt = await readSource(current.snapshot, fileId, start, end);
    return {
      path: excerpt.path,
      totalLines: excerpt.totalLines,
      fileId: file.id,
      hash: file.hash,
      ...pageSourceText(excerpt, startByte),
    };
  }

  async function search(fileId, literal, start, end) {
    const file = current.snapshot.files.find(
      (candidate) => candidate.id === fileId || candidate.path === fileId
    );
    if (!file) throw new Error(`File is not present in this snapshot: ${fileId}`);
    const excerpt = await readSource(current.snapshot, fileId, start, end);
    return {
      path: excerpt.path,
      totalLines: excerpt.totalLines,
      fileId: file.id,
      hash: file.hash,
      ...searchSourceText(excerpt, literal),
    };
  }

  async function recordValidationError(error) {
    const validationErrors = [
      ...(current.validationErrors ?? []),
      {
        at: new Date().toISOString(),
        code: error.code ?? 'ANALYSIS_INVALID',
        error: error.message,
        details: error.details ?? [],
      },
    ].slice(-20);
    const candidate = { ...current, validationErrors };
    await persist(candidate);
    current = candidate;
  }

  async function submitAnalysis(update) {
    try {
      const liveRevision = await workingTreeRevision(
        current.snapshot.root,
        scannerOptions(scanSettings(current.snapshot.scanSettings))
      );
      if (liveRevision !== current.snapshot.revision) {
        throw new AgentAnalysisError(
          'Repository files changed after this snapshot. Refresh Cthru and request new context.',
          'WORKTREE_STALE'
        );
      }
      const liveRules = await readRules(path.join(dir, 'rules'), current.snapshot, current.rules);
      const savedRuleState = digest({
        rules: current.rules.map((entry) => [entry.name, entry.raw, entry.stale]),
        errors: current.ruleErrors,
      });
      const liveRuleState = digest({
        rules: liveRules.rules.map((entry) => [entry.name, entry.raw, entry.stale]),
        errors: liveRules.ruleErrors,
      });
      if (savedRuleState !== liveRuleState) {
        throw new AgentAnalysisError(
          'Rule files changed after this state was read. Refresh Cthru and request new context.',
          'RULES_STALE'
        );
      }
      const agentAnalysis = validateAndMergeAgentAnalysis({
        snapshot: current.snapshot,
        rules: current.rules,
        current: current.agentAnalysis,
        update,
        expected: {
          repositoryId: current.repositoryId,
          stateRevision: current.stateRevision,
        },
      });
      await verifyAgentAnalysisEvidence(
        agentAnalysis,
        current.snapshot,
        (fileId, start, end) => readSource(current.snapshot, fileId, start, end),
        update
      );
      if (digest(agentAnalysis) === digest(current.agentAnalysis)) return state();
      const candidate = {
        ...current,
        agentAnalysis,
        stateRevision: nextStateRevision(),
      };
      await persist(candidate);
      current = candidate;
      return state();
    } catch (error) {
      if (error instanceof AgentAnalysisError) await recordValidationError(error);
      throw error;
    }
  }

  async function acquireServerLock(subjectRoot) {
    let selectedRoot = subjectRoot;
    if (!selectedRoot) {
      const last = JSON.parse((await optionalText(lastFile)) ?? 'null');
      selectedRoot = last?.root ?? process.cwd();
    }
    if (selectedRoot) {
      let subject;
      try {
        subject = await realpath(path.resolve(selectedRoot));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        subject = path.resolve(selectedRoot);
      }
      let existing = basePath;
      while (true) {
        try {
          const actualBase = path.join(await realpath(existing), path.relative(existing, basePath));
          if (inside(subject, actualBase) || inside(actualBase, subject)) {
            throw new Error('Choose a CTHRU_WORKSPACE separate from the subject repository.');
          }
          break;
        } catch (error) {
          if (error.code !== 'ENOENT' || existing === path.dirname(existing)) throw error;
          existing = path.dirname(existing);
        }
      }
    }
    await mkdir(basePath, { recursive: true });
    const filename = path.join(basePath, 'server.lock');
    const token = randomUUID();
    const claim = async () => {
      const temporary = filename + '.' + token + '.claim';
      try {
        await writeFile(
          temporary,
          JSON.stringify({
            pid: process.pid,
            token,
            createdAt: new Date().toISOString(),
          }),
          { flag: 'wx', mode: 0o600 }
        );
        await link(temporary, filename);
        await unlink(temporary);
        return;
      } catch (error) {
        await unlink(temporary).catch(() => {});
        if (error.code !== 'EEXIST') throw error;
      }
      let owner;
      try {
        owner = JSON.parse(await readFile(filename, 'utf8'));
      } catch {
        owner = null;
      }
      if (Number.isInteger(owner?.pid)) {
        try {
          process.kill(owner.pid, 0);
          throw new Error(`Another Cthru server is using this workspace (process ${owner.pid}).`);
        } catch (error) {
          if (!['ESRCH', 'EINVAL'].includes(error.code)) throw error;
          throw new Error(
            `The Cthru workspace has a stale server lock. Remove ${filename} after confirming no Cthru server is running.`
          );
        }
      }
      throw new Error(
        `The Cthru workspace lock is unreadable. Remove ${filename} after confirming no Cthru server is running.`
      );
    };
    await claim();
    return async () => {
      try {
        const owner = JSON.parse(await readFile(filename, 'utf8'));
        if (owner.token === token) await unlink(filename);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    };
  }

  return {
    state,
    reloadRules,
    scan,
    initialize,
    guard,
    saveRule,
    explain,
    context,
    metadata,
    query,
    submitAnalysis,
    acquireServerLock,
    workspaceBase: basePath,
    refresh: () => scan(current.snapshot.root),
    source,
    sourcePage,
    search,
    preview: (raw, name) => {
      const rule = parseRule(raw);
      validateRuleSelectors(current.snapshot, rule);
      return evaluateRule(
        current.snapshot,
        rule,
        current.rules.find((item) => item.name === name)?.rule ?? null
      );
    },
  };
}
