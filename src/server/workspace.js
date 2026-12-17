import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, realpath, readdir, writeFile, unlink, stat, lstat } from 'node:fs/promises';
import { archiveDamagedAnalysis, atomicWrite, readAnalysis, writeAnalysis } from './analysis-store.js';
import os from 'node:os';
import path from 'node:path';
import { scanRepository, readSource, workingTreeRevision } from '../analysis/scanner.js';
import { createFilesForNode } from '../selection.js';
import {
  appendVerificationRecord,
  freezeVerificationRecords,
  verificationRecordValidity,
} from '../verification-record.js';
import { effectiveScanSettings, scanSettings, scannerOptions } from './scan-settings.js';
import { SCANNER_VERSION } from '../scanner-version.js';
import { parseRule, evaluateRule, isCurrentEvaluation, analyzeRuleRelationships, summarizeRuleRelationships, validateRuleSelectors } from './rules.js';
import { modelSettings } from './model-settings.js';
import { queryWorkspace, workspaceMetadata } from './query.js';
import { pageSourceText, searchSourceText } from './source-navigation.js';
import { loadPotetoProject, readProjectProfile, workspaceAuthorityReview } from './poteto-project.js';
import { readPotetoBaseline, safeGit } from './poteto-check.js';
import { governanceRuleFingerprints } from './rule-fingerprint.js';
import { reviewNotes, updateReviewMemory } from './review-memory.js';
import { buildChangeReview } from './change-review.js';
import { INITIAL_VERIFICATION_LIMIT } from './browser-state.js';
import { executionEvidenceTime } from '../design/verification-presentation.js';
import { repositorySourceContext } from './design-context.js';
import {
  previewRuleArchive as buildRuleArchivePreview,
  projectRuleArchivePatch,
  ruleFileFingerprint,
  validateRuleArchiveRequest,
} from './rule-archive.js';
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
const defaultWorkspaceBase = () => process.env.CTHRU_WORKSPACE || path.join(os.homedir(), '.cthru-workspace');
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
  return digest([selection, documents, edges, relevant.map((item) => [
    item.rule, item.stale, ...(item.authorityReview?.length ? [item.authorityReview] : []),
  ])]);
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

export async function readWorkspaceRules(dir, snapshot, previous = [], profile = null) {
  const entries = [];
  const errors = [];
  const authorityTexts = new Map();
  for (const name of (await readdir(dir)).filter((name) => /\.ya?ml$/i.test(name)).sort()) {
    let diskRaw;
    try {
      const filename = path.join(dir, name);
      if (!inside(dir, await realpath(filename)) || (await stat(filename)).size > 65536)
        throw new Error('Rule must be a local YAML file under 64 KiB.');
      const raw = await readFile(filename, 'utf8');
      diskRaw = raw;
      const rule = parseRule(raw);
      const authorityReview = await workspaceAuthorityReview(snapshot.root, rule, profile, authorityTexts);
      const reusable = previous.find(
        (item) =>
          item.name === name &&
          item.raw === raw &&
          !item.stale &&
          isCurrentEvaluation(item.evaluation, snapshot)
      );
      if (reusable) {
        if (entries.some((item) => item.rule.id === reusable.rule.id)) {
          throw new Error('Duplicate rule ID ' + reusable.rule.id);
        }
        entries.push({ ...reusable, authorityReview, diskRaw, source: 'workspace', readOnly: false, filename });
        continue;
      }
      validateRuleSelectors(snapshot, rule);
      if (entries.some((item) => item.rule.id === rule.id)) throw new Error('Duplicate rule ID ' + rule.id);
      entries.push({
        name,
        raw,
        diskRaw,
        rule,
        authorityReview,
        stale: false,
        source: 'workspace',
        readOnly: false,
        filename,
        evaluation: evaluateRule(snapshot, rule),
      });
    } catch (error) {
      errors.push(name + ' — ' + error.message);
      const good = previous.find((item) => item.name === name);
      if (good && !entries.some((item) => item.rule.id === good.rule.id)) {
        entries.push({
          ...good,
          diskRaw: diskRaw ?? good.diskRaw ?? null,
          stale: true,
          evaluation: evaluateRule(snapshot, good.rule),
        });
      }
    }
  }
  return { rules: entries, ruleErrors: errors };
}

export function checkoutDirectory(canonicalRoot, base = defaultWorkspaceBase()) {
  return path.join(path.resolve(base), digest(path.resolve(canonicalRoot)).slice(0, 20));
}

export async function readSavedCheckout(root, base = defaultWorkspaceBase()) {
  const canonical = await realpath(path.resolve(root));
  const workspace = checkoutDirectory(canonical, base);
  const saved = await readAnalysis(workspace);
  if (![1, 2].includes(saved?.version) || saved.snapshot?.root !== canonical) return null;
  return { state: saved, workspace, rulesDirectory: path.join(workspace, 'rules') };
}

/** Keep a repository's map, editable rules, and source-linked explanations together in a separate local workspace. */
export function createWorkspace(
  base = process.env.CTHRU_WORKSPACE || path.join(os.homedir(), '.cthru-workspace'),
  hooks = {}
) {
  let current;
  let dir;
  let scanProgress = null;
  let openingSnapshot = null;
  let serverToken;
  // Parsed facts contain plain declarations and references only. Resolution is
  // recomputed for every scan so compiler and package configuration changes
  // cannot reuse an old dependency target.
  const parsedFactsCache = new Map();
  const basePath = path.resolve(base);
  const lastFile = path.join(basePath, 'last.json');

  const persist = candidate => writeAnalysis(dir, candidate);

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
      verificationRuns: freezeVerificationRecords(candidate.verificationRuns ?? []),
      explanations,
      agentAnalysis: markAgentAnalysisStale(
        candidate.agentAnalysis ?? emptyAgentAnalysis(),
        candidate.snapshot,
        candidate.rules,
        previousSnapshot
      ),
    };
  }

  async function readActiveRules(root, workspaceFolder, snapshot, previousRules = [], previousProject = null) {
    const project = await loadPotetoProject(root, snapshot, {
      profile: previousProject?.profile ?? null,
      rules: previousRules.filter((entry) => entry.source === 'project'),
    });
    const workspaceResult = await readWorkspaceRules(
      path.join(workspaceFolder, 'rules'), snapshot,
      previousRules.filter((entry) => entry.source !== 'project'), project.profile
    );
    const authoritativeIds = new Set(project.rules.map((entry) => entry.rule.id));
    const authoritativeNames = new Set(project.rules.map((entry) => entry.name));
    const duplicates = workspaceResult.rules.filter((entry) => {
      const projectRule = project.rules.find((item) => item.rule.id === entry.rule.id);
      return projectRule && digest(projectRule.rule) === digest(entry.rule);
    });
    const conflicts = workspaceResult.rules.filter((entry) =>
      !duplicates.includes(entry) &&
      (authoritativeIds.has(entry.rule.id) || authoritativeNames.has(entry.name))
    );
    const workspaceRules = workspaceResult.rules.filter(
      (entry) => !conflicts.includes(entry) && !duplicates.includes(entry)
    );
    const ruleErrors = [
      ...(project.retained ? ['Invalid .poteto/project.yaml. Showing the last valid map and scope. Repair the profile and rescan.'] : []),
      ...project.errors,
      ...workspaceResult.ruleErrors,
      ...conflicts.map((entry) =>
        `${entry.name} — A repository-owned Poteto rule has the same ID or filename. The project rule remains authoritative.`
      ),
    ];
    return {
      rules: [...project.rules, ...workspaceRules],
      ruleErrors,
      potetoProject: {
        present: project.present,
        profile: project.profile,
        ...(project.retained && { retained: true }),
        profilePath: project.profilePath,
        rulesPath: project.rulesPath,
        profileRaw: project.profileRaw,
        authorityDocuments: project.authorityDocuments ?? [],
        errors: project.errors,
      },
    };
  }

  async function scan(root, requestedSettings, repair = false, beforePublish = null, reviewBudget = false) {
    const startedAt = Date.now();
    const update = (progress) => { scanProgress = { root, startedAt, ...progress }; };
    update({ phase: 'inventory' });
    try {
      return await scanAndStore(root, requestedSettings, update, repair, beforePublish, reviewBudget);
    } finally {
      scanProgress = null;
      openingSnapshot = null;
    }
  }

  async function scanAndStore(root, requestedSettings, onProgress, repair, beforePublish, reviewBudget) {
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
    const folder = checkoutDirectory(canonical, actualBase);
    await mkdir(folder, { recursive: true });
    if (path.relative(folder, await realpath(folder)) !== '') throw new Error('Invalid workspace directory.');
    const ruleDir = path.join(folder, 'rules');
    await mkdir(ruleDir, { recursive: true });
    if (path.relative(ruleDir, await realpath(ruleDir)) !== '') throw new Error('Invalid rules directory.');
    const recovered = repair ? await archiveDamagedAnalysis(folder) : null;
    const previous = recovered?.state ?? await readAnalysis(folder);
    if (!current && previous?.snapshot?.root === canonical) openingSnapshot = previous.snapshot;
    const header = await readProjectProfile(canonical);
    const invalidProfile = header.present && !header.profile;
    if (invalidProfile && (!previous?.potetoProject?.profile || requestedSettings || repair || beforePublish)) {
      throw Object.assign(
        new Error('The Poteto project profile is invalid. The previous map and scan settings were retained. ' +
          (header.errors[0] ?? 'Repair .poteto/project.yaml and rescan.')),
        { code: 'POTETO_PROFILE_INVALID', details: header.errors }
      );
    }
    const sameProjectSettings = JSON.stringify(previous?.potetoProject?.profile?.scan) === JSON.stringify(header.profile?.scan);
    const { settings, sources } = effectiveScanSettings(requestedSettings, header, previous?.snapshot?.scanSettings,
      sameProjectSettings ? previous?.snapshot?.scanSettingsSource : undefined);
    const startedAt = performance.now();
    // Keep the last matched inventory and policy together. readActiveRules
    // retains the authoritative project definitions and explicitly marks them stale.
    const snapshot = invalidProfile ? previous.snapshot : await scanRepository(canonical, {
      ...scannerOptions(settings), onProgress, previousSnapshot: previous?.snapshot, reviewBudget,
      parseCache: parsedFactsCache, parseCacheLimit: 20_000,
    });
    onProgress({ phase: 'saving' });
    if (!invalidProfile) {
      snapshot.scanSettings = settings;
      snapshot.scanSettingsSource = sources;
      snapshot.scanElapsedMs = Math.round(performance.now() - startedAt);
    }
    const readFailure = snapshot.warnings.find((warning) =>
      ['directory-read-error', 'read-error', 'stat-error'].includes(warning.code)
    );
    if (previous && readFailure)
      throw new Error(
        'Scan could not read ' +
          (readFailure.path || 'the repository') +
          '. The previous snapshot was retained.'
      );
    const { rules, ruleErrors, potetoProject } = await readActiveRules(
      canonical,
      folder,
      snapshot,
      previous?.rules,
      previous?.potetoProject
    );
    if (potetoProject.present !== header.present || potetoProject.profileRaw !== header.profileRaw)
      throw new Error('The project profile changed during the scan. Rescan the checkout.');
    const sameStructuralState =
      previous?.snapshot?.revision === snapshot.revision &&
      digest((previous?.rules ?? []).map((entry) => [entry.name, entry.raw, entry.diskRaw, entry.stale, entry.authorityReview])) ===
        digest(rules.map((entry) => [entry.name, entry.raw, entry.diskRaw, entry.stale, entry.authorityReview])) &&
      digest(previous?.potetoProject ?? null) === digest(potetoProject);
    let candidate = withCacheState(
      {
        version: 2,
        repositoryId: repositoryId(snapshot),
        stateRevision:
          sameStructuralState && previous?.stateRevision ? previous.stateRevision : nextStateRevision(),
        snapshot,
        rules,
        ruleErrors,
        potetoProject,
        agentAnalysis: previous?.agentAnalysis ?? emptyAgentAnalysis(),
        validationErrors: previous?.validationErrors ?? [],
        verificationRuns: previous?.verificationRuns ?? [],
        explanations: previous?.explanations ?? {},
        investigations: previous?.investigations ?? {},
        reviewMemory: previous?.reviewMemory,
      },
      recovered ? null : previous?.snapshot ?? null
    );
    if (recovered) {
      const makeStale = record => ({
        ...record,
        stale: true,
        staleReasons: [...new Set([
          ...(record.staleReasons ?? []),
          'The structural snapshot was repaired. Reassess this interpretation against the rebuilt map.',
        ])],
      });
      candidate = {
        ...candidate,
        stateRevision: nextStateRevision(),
        agentAnalysis: Object.fromEntries(
          Object.entries(candidate.agentAnalysis).map(([key, records]) => [key, records.map(makeStale)])
        ),
        explanations: Object.fromEntries(
          Object.entries(candidate.explanations ?? {}).map(([key, entry]) => [key, { ...entry, stale: true }])
        ),
        validationErrors: [
          ...(candidate.validationErrors ?? []),
          {
            at: new Date().toISOString(),
            code: 'ANALYSIS_REPAIRED',
            error: `Structural facts were rebuilt. The prior manifest is archived as ${recovered.archive}.`,
          },
        ].slice(-20),
      };
    }
    if (beforePublish) await beforePublish(candidate);
    await writeAnalysis(folder, candidate, previous?.snapshot);
    await atomicWrite(lastFile, JSON.stringify({ root: canonical }));
    current = candidate;
    dir = folder;
    return state();
  }

  function withVerificationValidity(record, ruleFingerprints, freeze = false) {
    const validity = verificationRecordValidity(
      record,
      current.snapshot.revision,
      ruleFingerprints,
      record.scope?.membershipFingerprint ? verificationContext() : undefined
    );
    if (freeze) {
      Object.freeze(validity.staleRuleIds);
      Object.freeze(validity.untrackedRuleIds);
    }
    const view = { ...record, ...validity };
    return freeze ? Object.freeze(view) : view;
  }

  function verificationView(limit = null) {
    const ruleFingerprints = governanceRuleFingerprints(current.rules);
    const total = current.verificationRuns.length;
    const records = limit === null
      ? current.verificationRuns
      : current.verificationRuns.slice(Math.max(0, total - limit));
    const verificationRuns = records.map((record) =>
      withVerificationValidity(record, ruleFingerprints, true));
    const latest = new Map();
    if (limit !== null && current.rules.length) {
      for (const run of current.verificationRuns) {
        for (const id of run.scope?.ruleIds ?? []) {
          if (!latest.has(id) || executionEvidenceTime(run) >= executionEvidenceTime(latest.get(id)))
            latest.set(id, run);
        }
      }
    }
    return {
      verificationRuns,
      ...(limit === null ? {} : {
        latestRuleRuns: Object.fromEntries([...latest].map(([id, run]) => {
          const { scope, testCases, ...summary } = withVerificationValidity(run, ruleFingerprints);
          return [id, {...summary, scope:{kind:scope.kind, ruleIds:[id]}, testCases:[]}];
        })),
        verificationHistory: {
          total,
          returned: verificationRuns.length,
          nextOffset: verificationRuns.length < total ? verificationRuns.length : null,
          hasMore: verificationRuns.length < total,
          limit,
        },
      }),
      verificationRuleFingerprints: Object.fromEntries(ruleFingerprints),
    };
  }

  function state({ summary = false } = {}) {
    if (!current) return { snapshot: null, model: modelSettings(), workspace: basePath, scannerVersion: SCANNER_VERSION };
    const { reviewMemory, ...publicState } = current;
    const { snapshot, rules } = current;
    let relationships;
    return {
      ...publicState,
      hasReviewBaseline: Boolean(reviewMemory?.baseline),
      ...verificationView(summary ? INITIAL_VERIFICATION_LIMIT : null),
      // Detail, search and design requests don't consume rule intersections.
      get relationships() {
        return relationships ??= summary
          ? summarizeRuleRelationships(snapshot, rules)
          : analyzeRuleRelationships(snapshot, rules.map(entry => entry.rule));
      },
      scannerVersion: SCANNER_VERSION,
      model: modelSettings(),
      workspace: dir,
    };
  }

  async function reloadRules() {
    if (!current) return state();
    const { rules, ruleErrors, potetoProject } = await readActiveRules(
      current.snapshot.root,
      dir,
      current.snapshot,
      current.rules,
      current.potetoProject
    );
    const definitions = entries => entries.map(({ name, raw, diskRaw, stale, source, authorityReview }) =>
      [name, raw, diskRaw, stale, source, authorityReview ?? []]);
    const projectDefinitions = entries => definitions(entries.filter((entry) => entry.source === 'project'));
    if (
      digest(projectDefinitions(rules)) !== digest(projectDefinitions(current.rules)) ||
      digest(potetoProject) !== digest(current.potetoProject)
    ) {
      // Repository-owned Poteto definitions contribute to the working-tree identity.
      // Rescan so their rules and the structural snapshot always describe one revision.
      return scan(current.snapshot.root);
    }
    if (potetoProject.profile) {
      try {
        const baseline = current.snapshot.files.find(file => file.path === '.poteto/baseline.json');
        await readPotetoBaseline(current.snapshot.root, baseline?.hash ?? null);
      } catch (error) {
        if (error.code === 'RULES_STALE') return scan(current.snapshot.root);
        // Maintenance reports baseline format errors. Other lenses can still use this snapshot.
        if (error.code !== 'POTETO_BASELINE') throw error;
      }
    }
    if (digest(definitions(rules)) !== digest(definitions(current.rules)) ||
        digest(ruleErrors) !== digest(current.ruleErrors)) {
      const candidate = withCacheState({
        ...current,
        rules,
        ruleErrors,
        potetoProject,
        stateRevision: nextStateRevision(),
      });
      await persist(candidate);
      current = candidate;
    }
    return state();
  }

  async function savedRoot(strict = false) {
    const raw = await optionalText(lastFile);
    if (raw === null) return null;
    const damaged = () => Object.assign(
      new Error('The recent-project pointer is damaged. Choose Open repository; saved repository analyses were not changed.'),
      { code: 'RECENT_PROJECT_INVALID' }
    );
    try {
      const value = JSON.parse(raw);
      if (typeof value?.root === 'string' && value.root.trim()) return value.root;
      if (strict) throw damaged();
      return null;
    } catch {
      if (strict) throw damaged();
      return null;
    }
  }

  async function initialize(defaultRoot, requestedSettings) {
    let root = defaultRoot;
    if (!root) root = await savedRoot(true);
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
      const folder = checkoutDirectory(canonicalRoot, basePath);
      const saved = await readAnalysis(folder);
      if ([1, 2].includes(saved?.version) && saved.snapshot.root === canonicalRoot) {
        saved.repositoryId ??= repositoryId(saved.snapshot);
        saved.stateRevision ??= nextStateRevision();
        saved.agentAnalysis ??= emptyAgentAnalysis();
        saved.validationErrors ??= [];
        saved.verificationRuns ??= [];
        saved.snapshot.scanSettings = scanSettings(saved.snapshot.scanSettings);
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
      throw new AgentAnalysisError(
        'The active snapshot changed. Reload the map and try again.',
        'SNAPSHOT_STALE'
      );
    if (request.inventoryRevision !== undefined &&
        request.inventoryRevision !== (current.snapshot.inventoryRevision ?? current.snapshot.revision))
      throw new AgentAnalysisError('The file inventory changed. Reload the map and retry.', 'INVENTORY_STALE');
    if (request.scannedAt !== undefined && request.scannedAt !== current.snapshot.scannedAt)
      throw new AgentAnalysisError('The repository was rescanned. Reload the map and retry.', 'SCAN_STALE');
    if (request.stateRevision !== undefined && request.stateRevision !== current.stateRevision) {
      throw new AgentAnalysisError('Workspace state changed. Read current context and retry.', 'STATE_STALE');
    }
  }

  function ruleStateIdentity(rules, ruleErrors) {
    return digest({
      rules: rules.map((entry) => [entry.name, entry.raw, entry.diskRaw, entry.stale, entry.source, entry.authorityReview ?? []]),
      errors: ruleErrors ?? [],
    });
  }

  async function assertRuleFilesMatch(expectedRules, expectedErrors, message) {
    const live = await readActiveRules(
      current.snapshot.root,
      dir,
      current.snapshot,
      expectedRules,
      current.potetoProject
    );
    if (
      ruleStateIdentity(expectedRules, expectedErrors) !==
      ruleStateIdentity(live.rules, live.ruleErrors)
    ) {
      throw new AgentAnalysisError(message, 'RULES_STALE');
    }
  }

  async function assertRuleFilesCurrent(message) {
    await assertRuleFilesMatch(current.rules, current.ruleErrors, message);
  }

  async function saveRule(raw, name, previousRaw, expectedStateRevision) {
    if (expectedStateRevision !== undefined && expectedStateRevision !== current.stateRevision) {
      throw new AgentAnalysisError('Workspace state changed. Refresh the rule before saving.', 'STATE_STALE');
    }
    await assertRuleFilesCurrent(
      'Rule files changed after this state was read. Refresh Cthru before saving.'
    );
    if (typeof raw !== 'string' || Buffer.byteLength(raw) > 65536)
      throw new Error('Rule YAML must be under 64 KiB.');
    const rule = parseRule(raw);
    validateRuleSelectors(current.snapshot, rule);
    const existing = current.rules.find((item) => item.name === name);
    if (name && !existing) throw new Error('The saved rule changed. Refresh and try again.');
    if (existing?.source === 'project') {
      throw new AgentAnalysisError(
        'This rule is owned by the repository. Preview the edit, then apply the project-file patch through the normal coding workflow.',
        'PROJECT_RULE_READ_ONLY'
      );
    }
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
    const previousDiskRaw = await optionalText(filename);
    if (previousDiskRaw !== (previousRaw ?? null))
      throw new Error('This rule file changed on disk. Refresh to load the latest version.');
    const rules = materializeRules(
      [
        ...current.rules.filter((item) => item !== existing),
        {
          name: fileName,
          raw,
          diskRaw: raw,
          rule,
          authorityReview: await workspaceAuthorityReview(current.snapshot.root, rule, current.potetoProject?.profile),
          stale: false,
          source: 'workspace',
          readOnly: false,
          filename,
        },
      ],
      current.snapshot
    );
    const candidate = withCacheState(
      {
        ...current,
        rules,
        ruleErrors: (current.ruleErrors ?? []).filter((error) => !error.startsWith(fileName + ' — ')),
        stateRevision: nextStateRevision(),
      },
      current.snapshot
    );
    await atomicWrite(filename, raw);
    try {
      await hooks.afterRuleWrite?.({ filename });
      await assertRuleFilesMatch(
        candidate.rules,
        candidate.ruleErrors,
        'Another rule file changed while this rule was being saved. Refresh Cthru before saving.'
      );
      await persist(candidate);
    } catch (error) {
      try {
        if ((await optionalText(filename)) === raw) {
          if (previousDiskRaw === null) await unlink(filename);
          else await atomicWrite(filename, previousDiskRaw);
        } else {
          throw new Error('The rule file changed again before it could be restored.');
        }
      } catch (restoreError) {
        throw new AgentAnalysisError(
          'The rule file was written, but shared state could not be saved or restored. Refresh and reconcile the rule file before continuing.',
          'RULE_SAVE_PARTIAL',
          [error.message, restoreError.message]
        );
      }
      throw error;
    }
    current = candidate;
    return state();
  }

  function previewRuleArchive(ruleId) {
    const entry = current.rules.find(item => item.rule.id === ruleId);
    if (!entry) throw new Error('The rule is unavailable. Reload analysis and try again.');
    const preview = buildRuleArchivePreview(entry, {
      ...current,
      ruleRelationships: summarizeRuleRelationships(current.snapshot, current.rules),
    });
    return entry.source === 'project'
      ? { ...preview, patch: projectRuleArchivePatch(entry) }
      : preview;
  }

  async function archiveRule(request) {
    if (request?.stateRevision !== current.stateRevision)
      throw new AgentAnalysisError('Workspace state changed. Preview the archive again.', 'STATE_STALE');
    await assertRuleFilesCurrent(
      'Rule files changed after this archive was previewed. Reload analysis and preview again.'
    );
    const entry = current.rules.find(item => item.rule.id === request?.ruleId);
    if (!entry) throw new Error('The rule is unavailable. Reload analysis and try again.');
    validateRuleArchiveRequest(entry, request, current.stateRevision);
    const ruleDir = path.join(dir, 'rules');
    const ruleDirReal = await realpath(ruleDir);
    const filename = await realpath(entry.filename);
    const sourceStat = await lstat(entry.filename);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink() ||
        filename !== path.resolve(entry.filename) ||
        !inside(ruleDirReal, filename) || path.dirname(filename) !== ruleDirReal)
      throw new Error('The rule file moved outside the active workspace rule directory.');
    if (ruleFileFingerprint({ diskRaw: await readFile(filename, 'utf8') }) !== request.fileFingerprint)
      throw new Error('The rule file changed. Preview the archive again.');
    const archiveDir = path.join(dir, 'archived-rules');
    await mkdir(archiveDir, { recursive: true });
    const archiveDirReal = await realpath(archiveDir);
    if ((await lstat(archiveDir)).isSymbolicLink() || !inside(dir, archiveDirReal))
      throw new Error('The rule archive directory moved outside this workspace.');
    const extension = path.extname(entry.name);
    const base = path.basename(entry.name, extension);
    const archiveName = `${base}-${Date.now()}${extension}`;
    const archivedFilename = path.join(archiveDirReal, archiveName);
    const rules = materializeRules(
      current.rules.filter(item => item !== entry),
      current.snapshot
    );
    const candidate = withCacheState({
      ...current,
      rules,
      ruleErrors: (current.ruleErrors ?? []).filter(error => !error.startsWith(entry.name + ' — ')),
      stateRevision: nextStateRevision(),
    }, current.snapshot);
    await link(filename, archivedFilename);
    await unlink(filename);
    try {
      if ((await realpath(archivedFilename)) !== path.resolve(archivedFilename) ||
          ruleFileFingerprint({ diskRaw: await readFile(archivedFilename, 'utf8') }) !== request.fileFingerprint)
        throw new Error('The rule file changed while it was being archived.');
      await hooks.afterRuleWrite?.({ filename, archivedFilename });
      if (ruleFileFingerprint({ diskRaw: await readFile(archivedFilename, 'utf8') }) !== request.fileFingerprint)
        throw new Error('The rule file changed while it was being archived.');
      await assertRuleFilesMatch(
        candidate.rules,
        candidate.ruleErrors,
        'Another rule file changed while this rule was being archived. Reload analysis and retry.'
      );
      await persist(candidate);
    } catch (error) {
      try {
        if (await optionalText(filename) !== null || await optionalText(archivedFilename) === null)
          throw new Error('The archived rule changed before it could be restored.');
        await link(archivedFilename, filename);
        await unlink(archivedFilename);
      } catch (restoreError) {
        throw new AgentAnalysisError(
          'The rule was archived, but shared state could not be saved or restored. Reload and reconcile the rule files.',
          'RULE_ARCHIVE_PARTIAL',
          [error.message, restoreError.message]
        );
      }
      throw error;
    }
    current = candidate;
    return { ...state(), archivedRule: { id: entry.rule.id, name: archiveName } };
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
      const { interpret } = await import('./model.js');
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
    const state = request?.collection === 'investigations' ? { ...current, ...verificationView() } : current;
    return queryWorkspace(state, request);
  }

  // One membership index per immutable state, shared across runs and rules.
  const verificationContexts = new WeakMap();
  function verificationContext() {
    if (verificationContexts.has(current)) return verificationContexts.get(current);
    const filesForNode = createFilesForNode(current.snapshot, current.agentAnalysis);
    const knownNodeIds = new Set(['repository']);
    for (const component of current.snapshot.components ?? []) knownNodeIds.add(component.id);
    for (const pkg of current.snapshot.packages ?? []) knownNodeIds.add(pkg.id);
    for (const file of current.snapshot.files ?? []) {
      knownNodeIds.add(file.id);
      for (const symbol of file.symbols ?? []) knownNodeIds.add(symbol.id);
    }
    for (const edge of current.snapshot.edges ?? []) knownNodeIds.add(edge.id);
    for (const group of current.agentAnalysis.groups ?? []) knownNodeIds.add(group.id);
    for (const relationship of current.agentAnalysis.relationships ?? []) knownNodeIds.add(relationship.id);
    const context = {
      repositoryId: current.repositoryId,
      snapshotRevision: current.snapshot.revision,
      stateRevision: current.stateRevision,
      fileIds: new Set(current.snapshot.files.map((file) => file.id)),
      fileLineCounts: new Map(
        current.snapshot.files
          .filter((file) => Number.isInteger(file.lineCount))
          .map((file) => [file.id, file.lineCount])
      ),
      ruleIds: new Set(current.rules.map((entry) => entry.rule.id)),
      ruleFingerprints: governanceRuleFingerprints(current.rules),
      resolveEvidenceLink: (id) =>
        (current.agentAnalysis.evidenceLinks ?? []).find((record) => record.id === id) ?? null,
      resolveNodeFileIds: (nodeId) => {
        const fileIds = filesForNode(nodeId);
        if (!knownNodeIds.has(nodeId) && !(nodeId.startsWith('directory:') && fileIds.length))
          return null;
        return fileIds;
      },
      fingerprintFileIds: fileIds => 'sha256:' + digest([...new Set(fileIds)].sort()),
    };
    verificationContexts.set(current, context);
    return context;
  }

  async function importVerification(record) {
    const appended = appendVerificationRecord(
      current.verificationRuns,
      record,
      verificationContext(),
      new Date().toISOString()
    );
    // Commit-pinned retries must re-establish live provenance before taking the
    // idempotent return. An unchanged record cannot make a moved checkout current.
    const sourceContext = appended.record.sourceCommit
      ? await repositorySourceContext(current.snapshot.root)
      : null;
    if (sourceContext) {
      if (!sourceContext.sourceCommit)
        throw new AgentAnalysisError(
          'Verification sourceCommit cannot be checked against an exact Git checkout root. Open the tested checkout before importing this result.',
          'SOURCE_CONTEXT_UNAVAILABLE'
        );
      if (sourceContext.dirty)
        throw new AgentAnalysisError(
          'A commit-pinned verification result cannot be attached to a dirty checkout. Import a local result without sourceCommit, or use a clean checkout of the tested commit.',
          'SOURCE_WORKTREE_DIRTY'
        );
      if (sourceContext.sourceCommit.toLowerCase() !== appended.record.sourceCommit)
        throw new AgentAnalysisError(
          'Verification sourceCommit does not match the checked-out commit. Open a clean checkout of the tested commit before importing this result.',
          'SOURCE_COMMIT_MISMATCH'
        );
    }
    // Read Git provenance before the source fingerprint. If the checkout moves
    // between those reads, the later fingerprint rejects the stale snapshot.
    if (appended.changed || sourceContext) {
      const liveRevision = await workingTreeRevision(
        current.snapshot.root,
        scannerOptions(scanSettings(current.snapshot.scanSettings))
      );
      if (liveRevision !== current.snapshot.revision)
        throw new AgentAnalysisError(
          'Repository files changed after this snapshot. Refresh Cthru before importing verification.',
          'WORKTREE_STALE'
        );
    }
    if (!appended.changed)
      return {
        record: appended.record,
        imported: false,
        verificationRuns: current.verificationRuns.length,
        snapshotRevision: current.snapshot.revision,
        stateRevision: current.stateRevision,
      };
    if (current.stateRevision !== appended.record.importedStateRevision)
      throw new AgentAnalysisError(
        'Workspace state changed. Read current metadata and retry the import.',
        'STATE_STALE'
      );
    const candidate = {
      ...current,
      verificationRuns: appended.runs,
      stateRevision: nextStateRevision(),
    };
    await persist(candidate);
    current = candidate;
    return {
      record: appended.record,
      imported: true,
      verificationRuns: current.verificationRuns.length,
      snapshotRevision: current.snapshot.revision,
      stateRevision: current.stateRevision,
    };
  }

  function listVerifications(request = {}) {
    const offset = Number(request.offset ?? 0);
    const limit = Number(request.limit ?? INITIAL_VERIFICATION_LIMIT);
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new Error('Verification offset must be a non-negative integer.');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 30)
      throw new Error('Verification limit must be an integer from 1 to 30.');
    const ruleFingerprints = governanceRuleFingerprints(current.rules);
    const total = current.verificationRuns.length;
    // Stored history is chronological. Slice only the requested tail before
    // reversing so a page remains O(limit) instead of copying years of runs.
    const end = Math.max(0, total - offset);
    const start = Math.max(0, end - limit);
    const items = current.verificationRuns.slice(start, end).reverse().map((record) =>
      withVerificationValidity(record, ruleFingerprints));
    const nextOffset = offset + items.length < total ? offset + items.length : null;
    return {
      repositoryId: current.repositoryId,
      snapshotRevision: current.snapshot.revision,
      stateRevision: current.stateRevision,
      offset,
      limit,
      total,
      returned: items.length,
      nextOffset,
      hasMore: nextOffset !== null,
      items,
    };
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

  async function assertAnalysisInputsCurrent() {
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
    await assertRuleFilesCurrent(
      'Rule files changed after this state was read. Refresh Cthru and request new context.'
    );
  }

  async function submitAnalysis(update) {
    const startingState = current;
    const checkState = () => {
      if (current !== startingState) throw new AgentAnalysisError('Workspace changed while validating evidence. Request fresh context.', 'STATE_STALE');
    };
    try {
      await assertRuleFilesCurrent(
        'Rule files changed after this state was read. Refresh Cthru and request new context.'
      );
      checkState();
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
        async (fileId, start, end) => {
          await hooks.beforeEvidenceRead?.({ fileId, startLine: start, endLine: end });
          checkState();
          try {
            return await readSource(startingState.snapshot, fileId, start, end);
          } catch (error) {
            throw new AgentAnalysisError(
              'Repository source changed while evidence was being checked. Refresh Cthru and request new context.',
              'WORKTREE_STALE',
              [error.message]
            );
          }
        },
        update
      );
      await assertAnalysisInputsCurrent();
      checkState();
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
      if (error instanceof AgentAnalysisError && current === startingState) await recordValidationError(error);
      throw error;
    }
  }

  async function reviewAction(input) {
    if (!input.stateRevision || current.repositoryId !== input.repositoryId || input.stateRevision !== current.stateRevision)
      throw new AgentAnalysisError('Read the current change review before saving.', 'STATE_STALE');
    if ((input.snapshotRevision ?? input.revision) !== current.snapshot.revision)
      throw new AgentAnalysisError('The review belongs to a different source snapshot. Refresh it before saving.', 'SNAPSHOT_STALE');
    const started = current;
    let commit = null;
    if (input.action === 'mark-reviewed') {
      try { commit = (await safeGit(started.snapshot.root,['rev-parse','--verify','HEAD'])).stdout.trim(); }
      catch { /* An uncommitted or non-Git repository still has a source fingerprint. */ }
    }
    await assertAnalysisInputsCurrent();
    if (current !== started) throw new AgentAnalysisError('Workspace changed while reviewing. Reload the review.', 'STATE_STALE');
    const reviewMemory = updateReviewMemory(started,input,commit);
    const candidate = {...started,reviewMemory,stateRevision:nextStateRevision()};
    await persist(candidate);
    current = candidate;
    return { repositoryId:current.repositoryId, stateRevision:current.stateRevision, snapshotRevision:current.snapshot.revision,
      ...(input.action === 'ask' && {requestId:reviewMemory.requests[0].id}),
      ...(input.action === 'save-workflow' && {workflowId:reviewMemory.workflows[0].id}) };
  }

  async function acquireServerLock(subjectRoot) {
    let selectedRoot = subjectRoot;
    if (!selectedRoot) selectedRoot = await savedRoot() ?? process.cwd();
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
    serverToken = token;
    return async () => {
      serverToken = undefined;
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
    repair: (root, settings) => scan(root, settings, true),
    initialize,
    guard,
    assertAnalysisInputsCurrent,
    saveRule,
    previewRuleArchive,
    archiveRule,
    explain,
    context,
    metadata,
    query,
    importVerification,
    listVerifications,
    submitAnalysis,
    reviewAction,
    diagramWorkflows: () => current?.reviewMemory?.workflows?.length ? reviewNotes(current).workflows : [],
    changeReview: (input,design) => buildChangeReview({...current,...verificationView()},input,{design,source}),
    acquireServerLock,
    ownsServerLock: token => Boolean(serverToken && token === serverToken),
    progress: () => scanProgress,
    openingSnapshot: () => openingSnapshot,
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
