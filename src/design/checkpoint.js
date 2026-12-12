/** @typedef {{id: string, revision: number, baseline: {reproducibility?: object}}} CheckpointDesign */
/** @typedef {{id: string, status: string, stale?: boolean}} CheckpointExecution */
/** @typedef {{
 * id: string,
 * requirementId: string,
 * requirementFingerprint?: string,
 * status: string,
 * reason?: string,
 * executionId?: string,
 * testCaseId?: string,
 * }} CheckpointAcceptance */
/** @typedef {{
 * id: string,
 * status: string,
 * reason?: string,
 * requirementFingerprint?: string,
 * method?: string,
 * assessment?: {evidence?: object[]},
 * evidence?: {citations?: object[], referenceIds?: string[]},
 * }} CheckpointResult */
/** @typedef {{
 * designId: string,
 * designRevision: number,
 * designFingerprint?: string,
 * snapshotRevision?: string,
 * reconciliation?: {compatible?: boolean},
 * results: CheckpointResult[],
 * executions?: CheckpointExecution[],
 * acceptanceChecks?: CheckpointAcceptance[],
 * summary?: object,
 * evidenceVerdict?: object,
 * reproducibility?: object,
 * }} CheckpointReport */

/**
 * A recorded observation lets the next comparison identify regressions.
 * @param {CheckpointDesign} design
 * @param {CheckpointReport} report
 */
export function verificationCheckpoint(design, report) {
  if (report.designId !== design.id || report.designRevision !== design.revision || !report.reconciliation?.compatible)
    throw new Error('Verify this design revision against its repository first.');
  return {
    designFingerprint: report.designFingerprint,
    designRevision: design.revision,
    lastVerifiedRevision: report.snapshotRevision,
    verifiedAt: new Date().toISOString(),
    implementedIds: report.results.filter(item => item.status === 'implemented').map(item => item.id),
    executionIds: [...new Set([
      ...(report.executions ?? []).filter(run => !run.stale).map(run => run.id),
      ...(report.acceptanceChecks ?? []).filter(check => check.status === 'implemented')
        .map(check => check.executionId).filter(Boolean),
    ])],
    summary: report.summary,
    verdict: report.evidenceVerdict,
    acceptanceChecks: (report.acceptanceChecks ?? []).map(check => ({
      id: check.id, requirementId: check.requirementId, status: check.status,
      ...(check.requirementFingerprint ? { requirementFingerprint: check.requirementFingerprint } : {}),
      executionId: check.executionId, ...(check.testCaseId ? { testCaseId: check.testCaseId } : {}),
      detail: check.reason,
    })),
    reproducibility: structuredClone(report.reproducibility ?? design.baseline.reproducibility ?? {}),
    // Keep a bounded record of the reasons; a fresh comparison can reproduce every row.
    results: report.results.slice(0, 100).map(item => ({
      id: item.id, changeId: item.id, status: item.status, detail: item.reason,
      ...(item.requirementFingerprint ? { requirementFingerprint: item.requirementFingerprint } : {}),
      ...(item.method && { method:item.method }),
      evidence: (item.assessment?.evidence ?? item.evidence?.citations ?? []).slice(0, 8),
      referenceIds: (item.evidence?.referenceIds ?? []).slice(0, 12),
    })),
  };
}
