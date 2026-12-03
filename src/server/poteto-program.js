import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { scanRepository } from '../analysis/scanner.js';
import { markAgentAnalysisStale, repositoryId } from './agent-analysis.js';
import { scanSettings, scannerOptions } from './scan-settings.js';
import { checkoutDirectory, readSavedCheckout, readWorkspaceRules } from './workspace.js';
import { loadPotetoProject, instructionsForPath } from './poteto-project.js';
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
  const needsLocal = ['init', 'instructions', 'review'].includes(operation);
  const saved = needsLocal ? (await readSavedCheckout(root))?.state : null;
  const selectedSettings = scanSettings(settings, saved?.snapshot?.scanSettings);
  const started = performance.now();
  const snapshot = await scanRepository(root, scannerOptions(selectedSettings));
  snapshot.scanSettings = selectedSettings;
  snapshot.scanElapsedMs = Math.round(performance.now() - started);
  const portable = await loadPotetoProject(root, snapshot);
  if (portable.errors.length) throw invalid(portable.errors.join('\n'));
  if (!portable.present && !['init','instructions'].includes(operation))
    throw invalid('No .poteto/project.yaml in this checkout. Preview adoption with cthru poteto init --repo .');
  let local = { rules: [], ruleErrors: [] };
  if (needsLocal && (saved || operation === 'init')) {
    try {
      local = await readWorkspaceRules(path.join(checkoutDirectory(root), 'rules'), snapshot,
        (saved?.rules ?? []).filter(entry => entry.source !== 'project'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const activeRules = operation === 'instructions' && !portable.present ? local.rules : portable.rules;
  const rulesForFreshness = [...portable.rules, ...local.rules.filter(entry =>
    !portable.rules.some(other => other.rule.id === entry.rule.id))];
  const agentAnalysis = operation === 'review' && saved?.agentAnalysis
    ? markAgentAnalysisStale(saved.agentAnalysis, snapshot, rulesForFreshness, saved.snapshot)
    : undefined;
  const baseline = ['check','review'].includes(operation) ? await readPotetoBaseline(root) : null;
  return { root, snapshot, project: portable.profile, rules: activeRules, localRules: local.rules, baseline,
    localErrors: local.ruleErrors, agentAnalysis,
    repositoryId: repositoryId(snapshot) };
}

export async function runPotetoOperation(operation, context, options = {}) {
  const common = { repositoryId: context.repositoryId, projectId: context.project?.projectId ?? null,
    snapshotRevision: context.snapshot.revision, scanSettings: context.snapshot.scanSettings,
    scanElapsedMs: context.snapshot.scanElapsedMs, scanCoverage: context.snapshot.coverage };
  switch (operation) {
    case 'init':
      return { ...common, ...(await buildAdoptionPlan(context, options)),
        workspaceRules: context.localRules.map(entry => ({
          ruleId: entry.rule.id, title: entry.rule.title, stale: entry.stale,
          alreadyInProject: context.rules.some(rule => rule.rule.id === entry.rule.id),
        })), workspaceWarnings: context.localErrors };
    case 'instructions':
      return { ...common, source: context.project ? 'project' : 'workspace-preview', authority: context.project?.authority ?? [],
        workspaceWarnings: context.project ? [] : context.localErrors,
        ...instructionsForPath(context.snapshot, context.rules, options.path, options.task) };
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
  const live = loaded.rules.find(entry => entry.name === name);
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
  const resolved = instructionsForPath(state.snapshot, [entry], options.path, options.task);
  const matching = resolved.matches[0];
  const record = matching ?? resolved.excluded[0] ?? resolved.uncertain[0] ?? resolved.skippedTask[0];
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
    localPreview: !profile,
    checkDescription,
    ciDescription: ({ advisory: 'Advisory report', all: 'Gate confirmed violations', new: 'Gate findings above the reviewed baseline' })[profile?.ci] ?? 'Local workspace preview',
    authority: profile?.authority ?? [], sync: projection,
  };
}
