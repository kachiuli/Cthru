/** @typedef {{id: string, requirementId: string, requirementFingerprint?: string, title: string, level: string, executionId?: string, testCaseId?: string}} AcceptanceCheck */
/** @typedef {{id: string, status: string, title: string}} NamedCase */
/** @typedef {{id: string, snapshotRevision: string, status: string, stale?: boolean, command?: string, testCases?: NamedCase[]}} Execution */
/** @typedef {AcceptanceCheck & {status: 'implemented' | 'requires-review' | 'outstanding' | 'conflicting', reason: string, execution?: Execution, testCase?: NamedCase}} AcceptanceResult */

/** @param {{ acceptanceChecks?: AcceptanceCheck[] }} design
 * @param {{ executions?: Execution[], snapshotRevision: string }} catalog
 * @param {Map<string,string>} requirements
 * @returns {AcceptanceResult[]}
 */
export function acceptanceCheckResults(design, catalog, requirements) {
  const executions = new Map((catalog.executions ?? []).map(run => [run.id, run]));
  return (design.acceptanceChecks ?? []).map(check => {
    if (!requirements.has(check.requirementId)) return { ...check, status: 'requires-review',
      reason: 'The linked architectural requirement is no longer active in this design revision.' };
    if (!check.requirementFingerprint) return { ...check, status: 'requires-review',
      reason: 'This older acceptance link does not identify the exact requirement text it checked. Relink current evidence.' };
    if (check.requirementFingerprint !== requirements.get(check.requirementId))
      return { ...check, status: 'requires-review',
        reason: 'The linked architectural requirement changed after this evidence was selected. Relink current evidence.' };
    if (!check.executionId) return { ...check, status: 'outstanding',
      reason: 'Choose a recorded execution or named test case for this acceptance check.' };
    const run = executions.get(check.executionId);
    if (!run) return { ...check, status: 'outstanding',
      reason: `Recorded execution ${check.executionId} is unavailable.` };
    if (run.stale || run.snapshotRevision !== catalog.snapshotRevision)
      return { ...check, status: 'requires-review', execution: run,
        reason: 'The selected execution belongs to older source or rule evidence.' };
    if (check.testCaseId) {
      const testCase = (run.testCases ?? []).find(item => item.id === check.testCaseId);
      if (!testCase) return { ...check, status: 'outstanding', execution: run,
        reason: `Named test case ${check.testCaseId} is unavailable in this execution.` };
      const status = testCase.status === 'passed' ? 'implemented'
        : testCase.status === 'failed' ? 'conflicting' : 'outstanding';
      return { ...check, status, execution: run, testCase,
        reason: testCase.status === 'passed'
          ? `Named test case “${testCase.title}” passed on the current source.`
          : `Named test case “${testCase.title}” is ${testCase.status}.` };
    }
    const status = run.status === 'passed' ? 'implemented'
      : ['failed', 'errored'].includes(run.status) ? 'conflicting' : 'outstanding';
    return { ...check, status, execution: run,
      reason: run.status === 'passed'
        ? 'The selected execution passed on the current source.'
        : `The selected execution is ${run.status}.` };
  });
}

/** @param {{results: {status: string}[], reconciliation?: {compatible?: boolean}, governance?: {rules?: {status: string}[], assessments?: {status: string, exception?: unknown}[]}}} report
 * @param {AcceptanceResult[]} acceptanceChecks
 */
export function evidenceVerdict(report, acceptanceChecks) {
  const required = acceptanceChecks.filter(item => item.level === 'required');
  const statuses = [...report.results.map(item => item.status), ...required.map(item => item.status)];
  const ruleStatuses = (report.governance?.rules ?? []).map(rule => rule.status);
  const governanceAssessments = report.governance?.assessments ?? [];
  let status = 'verified';
  if (report.reconciliation?.compatible === false) status = 'requires-review';
  else if (statuses.includes('conflicting') || ruleStatuses.includes('violation-found') ||
      governanceAssessments.some(item => item.status === 'current-violation' && !item.exception)) status = 'conflicting';
  else if (statuses.some(value => ['requires-review', 'unverifiable'].includes(value)) ||
      ruleStatuses.some(value => ['missing', 'requires-review', 'unresolved', 'not-evaluated'].includes(value)) ||
      governanceAssessments.some(item => ['requires-review', 'potential-violation', 'current-violation'].includes(item.status)))
    status = 'requires-review';
  else if (statuses.includes('partial')) status = 'partial';
  else if (!statuses.length || statuses.includes('outstanding')) status = 'outstanding';
  return {
    status,
    structuralRequirements: report.results.length,
    implementedRequirements: report.results.filter(item => item.status === 'implemented').length,
    requiredChecks: required.length,
    passedRequiredChecks: required.filter(item => item.status === 'implemented').length,
    governanceRules: ruleStatuses.length,
  };
}

/** @param {AcceptanceResult} check */
export function describeAcceptanceResult(check) {
  const target = check.testCaseId ? ` · named case ${check.testCaseId}` : '';
  const command = check.execution?.command ? ` Run ${check.execution.command}.` : '';
  return `${check.title} (${check.level}, ${check.requirementId}) — ${check.status}. ${check.reason}${target}${command}`;
}
