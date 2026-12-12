import { createHash } from 'node:crypto';

const hash = value => 'sha256:' + createHash('sha256').update(String(value ?? '')).digest('hex');

export function ruleFileFingerprint(entry) {
  return hash(entry?.diskRaw ?? entry?.raw ?? '');
}

/**
 * Return the impact and concurrency token before a rule is archived. This
 * function never changes the repository or workspace.
 */
export function previewRuleArchive(entry, state) {
  if (!entry?.rule?.id) throw new TypeError('A current rule entry is required.');
  const ruleId = entry.rule.id;
  const evaluation = entry.evaluation ?? {};
  const related = state.ruleRelationships ?? {};
  const includesRule = item => item?.ruleIds?.includes(ruleId);
  const verificationRuns = (state.verificationRuns ?? []).filter(run =>
    run.scope?.ruleIds?.includes(ruleId));
  const assessments = (state.agentAnalysis?.assessments ?? []).filter(item =>
    item.ruleId === ruleId);
  return Object.freeze({
    ruleId,
    title: entry.rule.title,
    source: entry.source ?? 'workspace',
    name: entry.name,
    path: entry.projectPath ?? entry.name,
    stateRevision: state.stateRevision,
    fileFingerprint: ruleFileFingerprint(entry),
    action: entry.source === 'project' ? 'prepare-project-patch' : 'archive-workspace-rule',
    impact: Object.freeze({
      governedFiles: (evaluation.included ?? []).length,
      excludedFiles: (evaluation.excluded ?? []).length,
      findings: (evaluation.findings ?? []).length,
      assessments: assessments.length,
      verificationRuns: verificationRuns.length,
      overlaps: (related.overlaps ?? []).filter(includesRule).length,
      conflicts: [
        ...(related.conflicts ?? []),
        ...(related.potentialConflicts ?? []),
      ].filter(includesRule).length,
    }),
  });
}

/**
 * Validate the token immediately before the workspace performs an atomic move.
 * Empty analysis collections are preserved. Archiving changes rule delivery,
 * never mapped source files or saved evidence.
 */
export function validateRuleArchiveRequest(entry, request, currentStateRevision) {
  if (!entry?.rule?.id || !request || typeof request !== 'object')
    throw new TypeError('A current rule and archive request are required.');
  if (entry.source === 'project')
    throw new Error('Repository-owned rules require a reviewable project patch.');
  if (request.ruleId !== entry.rule.id)
    throw new Error('The rule changed. Preview the archive again.');
  if (request.stateRevision !== currentStateRevision)
    throw new Error('Workspace state changed. Preview the archive again.');
  if (request.fileFingerprint !== ruleFileFingerprint(entry))
    throw new Error('The rule file changed. Preview the archive again.');
  return Object.freeze({
    ruleId: entry.rule.id,
    name: entry.name,
    fileFingerprint: request.fileFingerprint,
  });
}

/** Build an inert unified deletion patch for a repository-owned rule. */
export function projectRuleArchivePatch(entry) {
  if (entry?.source !== 'project' || !entry.projectPath)
    throw new TypeError('A repository-owned rule with a project path is required.');
  const raw = String(entry.diskRaw ?? entry.raw ?? '').replace(/\r\n/g, '\n');
  const lines = raw.endsWith('\n') ? raw.slice(0, -1).split('\n') : raw.split('\n');
  const path = entry.projectPath.replaceAll('\\', '/');
  return [
    `--- a/${path}`,
    '+++ /dev/null',
    `@@ -1,${lines.length} +0,0 @@`,
    ...lines.map(line => '-' + line),
    '',
  ].join('\n');
}
