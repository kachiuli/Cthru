import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { scanRepository, workingTreeRevision } from '../analysis/scanner.js';
import { parseFactsFingerprint } from '../scanner.js';
import { markAgentAnalysisStale, repositoryId } from './agent-analysis.js';
import { effectiveScanSettings, scannerOptions } from './scan-settings.js';
import { checkoutDirectory, readSavedCheckout, readWorkspaceRules } from './workspace.js';
import { loadPotetoProject, readProjectProfile, instructionsForPath, instructionsForPaths } from './poteto-project.js';
import { buildAdoptionPlan, checkPotetoSync, createFilePatch } from './poteto-adoption.js';
import { potetoCheck, potetoReview, capturePotetoBaseline, readPotetoBaseline } from './poteto-check.js';
import { parseRule, validateRuleSelectors } from './rules.js';
import { selectionFragment } from '../viewer-link.js';

function invalid(message) {
  return Object.assign(new Error(message), { code: 'POTETO_INVALID', exitCode: 2 });
}

// Headless operations never acquire the viewer lock or switch its active subject.
export async function preparePotetoContext(operation, requestedRoot, settings = {}) {
  const root = await realpath(path.resolve(requestedRoot));
  const needsLocal = ['init', 'instructions', 'review', 'design'].includes(operation);
  const saved = needsLocal ? (await readSavedCheckout(root))?.state : null;
  const header = await readProjectProfile(root);
  if (header.errors.length) throw invalid(header.errors.join('\n'));
  const { settings: selectedSettings, sources } = effectiveScanSettings(settings, header, saved?.snapshot?.scanSettings);
  const started = performance.now();
  const options = scannerOptions(selectedSettings);
  // Inventory fingerprints include scanner version, limits, scope and every file.
  // Always reload policy from disk, even when we can reuse the syntax facts.
  const reuse = operation === 'instructions' && saved?.snapshot?.inventoryRevision &&
    saved.snapshot.parseFactsFingerprint &&
    saved.snapshot.parseFactsFingerprint === parseFactsFingerprint(saved.snapshot.files,saved.snapshot.edges) &&
    saved.snapshot.inventoryRevision === await workingTreeRevision(root, {...options, verifyInventory:true});
  const snapshot = reuse ? saved.snapshot : await scanRepository(root, options);
  snapshot.scanSettings = selectedSettings;
  snapshot.scanSettingsSource = sources;
  snapshot.scanElapsedMs = Math.round(performance.now() - started);
  const portable = await loadPotetoProject(root, snapshot);
  if (header.present !== portable.present || header.profileRaw !== portable.profileRaw)
    throw Object.assign(new Error('Project profile changed during the scan. Retry the command.'), {code:'RULES_STALE',status:409});
  if (portable.errors.length) throw invalid(portable.errors.join('\n'));
  if (!portable.present && !['init','instructions','design'].includes(operation))
    throw invalid('No .poteto/project.yaml in this checkout. Preview adoption with cthru poteto init --repo .');
  let local = { rules: [], ruleErrors: [] };
  if (needsLocal && (saved || operation === 'init')) {
    try {
      local = await readWorkspaceRules(path.join(checkoutDirectory(root), 'rules'), snapshot,
        (saved?.rules ?? []).filter(entry => entry.source !== 'project'), portable.profile);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const activeRules = operation === 'instructions' && !portable.present ? local.rules : portable.rules;
  const rulesForFreshness = [...portable.rules, ...local.rules.filter(entry =>
    !portable.rules.some(other => other.rule.id === entry.rule.id))];
  const agentAnalysis = ['review', 'design'].includes(operation) && saved?.agentAnalysis
    ? markAgentAnalysisStale(saved.agentAnalysis, snapshot, rulesForFreshness, saved.snapshot)
    : undefined;
  const baseline = ['check','review'].includes(operation) ? await readSnapshotBaseline(snapshot) : null;
  return { root, snapshot, reusedSnapshot: Boolean(reuse), project: portable.profile, rules: operation === 'design' ? rulesForFreshness : activeRules, localRules: local.rules, baseline,
    checkLocalRules: operation === 'instructions' && !portable.present && Boolean(saved),
    ...(operation === 'design' && { stateRevision: saved?.stateRevision ?? null, verificationRuns: saved?.verificationRuns ?? [] }),
    localErrors: local.ruleErrors, agentAnalysis,
    repositoryId: repositoryId(snapshot) };
}

export async function runPotetoOperation(operation, context, options = {}) {
  const common = { repositoryId: context.repositoryId, projectId: context.project?.projectId ?? null,
    snapshotRevision: context.snapshot.revision, scanSettings: context.snapshot.scanSettings,
    scanSettingsSource: context.snapshot.scanSettingsSource,
    scanElapsedMs: context.snapshot.scanElapsedMs, scanCoverage: context.snapshot.coverage };
  switch (operation) {
    case 'init':
      return { ...common, ...(await buildAdoptionPlan(context, options)),
        workspaceRules: context.localRules.map(entry => ({
          ruleId: entry.rule.id, title: entry.rule.title, stale: entry.stale,
          alreadyInProject: context.rules.some(rule => rule.rule.id === entry.rule.id),
        })), workspaceWarnings: context.localErrors };
    case 'instructions': {
      const paths = options.paths ?? [options.path];
      const results = instructionsForPaths(context.snapshot, context.rules, paths, options.task);
      return { ...common, reusedSnapshot:context.reusedSnapshot, source: context.project ? 'project' : 'workspace-preview', authority: context.project?.authority ?? [],
        workspaceWarnings: context.project ? [] : context.localErrors,
        ...(paths.length === 1 ? results[0] : { task: options.task, results }) };
    }
    case 'check':
      return { ...common, ...(await potetoCheck(context, options)) };
    case 'review': {
      const review = await potetoReview(context, { ...options, loadBaseRules: async (root, snapshot) => {
        const baseProject = await loadPotetoProject(root, snapshot);
        if (baseProject.errors.length) throw invalid(baseProject.errors.join('\n'));
        return baseProject.rules;
      } });
      for (const collection of [review.affected, review.affectedRules, review.confirmed, review.unresolved]) {
        for (const item of collection?.items ?? []) {
          if (item.selectionId) item.viewerFragment = item.selectionKind === 'rule'
            ? selectionFragment(context.repositoryId, 'repository', { rule: item.ruleId })
            : selectionFragment(context.repositoryId, item.selectionId, { rule: item.ruleId });
        }
      }
      return { ...common, ...review, analysisAvailable: Boolean(context.agentAnalysis) };
    }
    case 'baseline':
      return { ...common, baseline: await capturePotetoBaseline(context) };
    case 'sync': {
      const result = await checkPotetoSync(context);
      return { ...common, ...result, exitCode: result.ok ? 0 : 4 };
    }
    default:
      throw invalid('Unknown Poteto operation.');
  }
}

function readSnapshotBaseline(snapshot) {
  const file = snapshot.files.find(item => item.path === '.poteto/baseline.json');
  return readPotetoBaseline(snapshot.root, file?.hash ?? null);
}

// A historical diff may take time. Check the live input before returning a gate or debt baseline.
export async function confirmPotetoRevision(context) {
  const current = await workingTreeRevision(context.root, scannerOptions(context.snapshot.scanSettings));
  if (current !== context.snapshot.revision)
    throw Object.assign(new Error('Checkout changed during evaluation. Retry against the current files.'), {code:'SNAPSHOT_STALE',status:409});
  if (context.checkLocalRules) {
    const folder = path.join(checkoutDirectory(context.root), 'rules');
    const next = await readWorkspaceRules(folder, context.snapshot, context.localRules, null);
    const definitions = rules => rules.map(entry => [entry.name, entry.raw, entry.diskRaw, entry.stale]);
    if (JSON.stringify([definitions(next.rules), next.ruleErrors]) !==
        JSON.stringify([definitions(context.localRules), context.localErrors]))
      throw Object.assign(new Error('Workspace rules changed. Request instructions again.'), {code:'RULES_STALE',status:409});
  }
}

export async function projectMaintenance(state, options = {}) {
  const project = state.potetoProject?.profile;
  if (!project || state.potetoProject.errors?.length) throw invalid('Refresh or repair the project profile and rules to evaluate CI.');
  const rules = state.rules.filter(entry => entry.source === 'project');
  const context = { project, root: state.snapshot.root, snapshot: state.snapshot, rules,
    baseline: await readSnapshotBaseline(state.snapshot) };
  const report = potetoCheck(context, { limit: options.limit, offset: options.offset });
  const sync = await checkPotetoSync(context);
  return { ...report, profile: project, stateRevision: state.stateRevision,
    scanSettings: state.snapshot.scanSettings, scanSettingsSource: state.snapshot.scanSettingsSource,
    sync: { ok: sync.ok, files: sync.files.map(item => item.path), warnings: sync.warnings } };
}

export async function projectRulePatch(state, { ruleId, previousRaw, raw }) {
  const previousProject = { ...state.potetoProject, rules: state.rules.filter(entry => entry.source === 'project') };
  const loaded = await loadPotetoProject(state.snapshot.root, state.snapshot, previousProject);
  if (!loaded.profile) throw invalid('A valid project profile is required to prepare a patch.');
  const current = ruleId && state.rules.find(entry => entry.rule.id === ruleId && entry.source === 'project');
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 64 * 1024) throw invalid('Project rule YAML must fit within 64 KiB.');
  const rule = parseRule(raw);
  validateRuleSelectors(state.snapshot, rule);
  if (ruleId && (!current || rule.id !== ruleId)) throw invalid('Keep the stable ID when editing a project rule.');
  if (!current && state.rules.some(entry => entry.rule.id === rule.id)) throw invalid('That rule ID already exists.');
  const name = current?.name ?? rule.id + '.yaml';
  if (!/^[a-zA-Z0-9_.-]{1,240}\.ya?ml$/i.test(name)) throw invalid('Choose a shorter project rule ID or filename.');
  const live = loaded.rules.find(entry => entry.name === name) ??
    loaded.rules.find(entry => entry.name.toLowerCase() === name.toLowerCase());
  if (live && (!current || live.rule.id !== current.rule.id))
    throw Object.assign(new Error(`Cannot write "${rule.id}" into ${name}. That file belongs to "${live.rule.id}".`),
      { code: 'RULES_STALE', status: 409 });
  if (current && live?.name !== current.name)
    throw Object.assign(new Error('The project rule file moved or was removed. Refresh before exporting.'), {code:'RULES_STALE',status:409});
  const before = live?.diskRaw ?? live?.raw ?? null;
  const target = live?.projectPath ?? '.poteto/rules/' + name;
  const otherErrors = loaded.errors.filter(message => !(current?.stale && message.startsWith(target + ' — ')));
  const interveningId = loaded.rules.some(entry => entry.rule.id === rule.id && entry.name !== name);
  if (otherErrors.length || interveningId || before !== previousRaw || JSON.stringify(loaded.profile) !== JSON.stringify(state.potetoProject?.profile))
    throw Object.assign(new Error('Project files changed or need repair. Refresh the workspace before exporting.'), {code:'RULES_STALE',status:409});
  return { ruleId: rule.id, path: target, patch: createFilePatch(target, before, raw) };
}

export async function deliveryPreview(state, options) {
  const entry = state.rules.find(item => item.rule.id === options.ruleId);
  if (!entry) throw invalid('Unknown rule.');
  const candidates = entry.source === 'project' ? state.rules.filter(item => item.source === 'project') : state.rules;
  const resolved = instructionsForPath(state.snapshot, candidates, options.path, options.task);
  const selected = item => item.ruleId === entry.rule.id;
  const matching = resolved.matches.find(selected);
  const record = matching ?? resolved.excluded.find(selected) ?? resolved.uncertain.find(selected) ?? resolved.skippedTask.find(selected);
  const scopeLabel = entry.stale ? 'Last valid rule · needs refresh' : {
    applies: 'Governed path', excluded: 'Explicitly excluded', uncertain: 'Scope uncertain',
  }[record?.status] ?? 'Outside rule scope';
  const profile = entry.source === 'project' ? state.potetoProject?.profile : null;
  let projection;
  if (profile) {
    const context = { root: state.snapshot.root, snapshot: state.snapshot, project: profile,
      rules: state.rules.filter(item => item.source === 'project'), localRules: [] };
    const status = await checkPotetoSync(context);
    projection = status.ok ? 'Agent project instructions are in sync.' : 'Agent project instructions need synchronization.';
  }
  const applies = record?.status === 'applies';
  let checkDescription = 'No deterministic check defined.';
  if (record?.status === 'uncertain' || entry.stale) checkDescription = 'Scope or rule needs review.';
  else if (!applies) checkDescription = 'Outside the evaluated scope for this path.';
  else if (entry.rule.check?.kind === 'forbid-import')
    checkDescription = 'Cthru checks direct executable imports to ' + entry.rule.check.targets.join(', ') + '.';
  else if (entry.rule.check?.kind === 'allow-import') checkDescription = 'Declared permission; checked for rule conflicts.';
  return {
    ruleId: entry.rule.id, scopeLabel, reason: record?.reason ?? 'No inclusion matches this repository-relative path.',
    instruction: entry.stale ? null : matching?.instruction, agents: matching && !entry.stale ? profile?.agents ?? [] : [],
    configuredAgents: profile?.agents ?? [], governed: applies, task: options.task, taskGuidance: matching?.instruction ?? null,
    conflicts: resolved.conflicts.filter(conflict => conflict.ruleIds.includes(entry.rule.id)),
    localPreview: !profile,
    checkDescription,
    ciDescription: ({ advisory: 'Advisory report', all: 'Gate confirmed violations', new: 'Gate findings above the reviewed baseline' })[profile?.ci] ?? 'Local workspace preview',
    authority: profile?.authority ?? [], sync: projection,
  };
}
