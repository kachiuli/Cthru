import { executionConflict } from './verification-presentation.js';

/** @typedef {{id: string, requirementId: string, requirementFingerprint?: string, title: string, level: string, evidenceKind?: 'behavior'|'command', executionId?: string, testCaseId?: string}} AcceptanceCheck */
/** @typedef {{id: string, status: string, title: string, fileId?:string, startLine?:number, endLine?:number, expected?:string, observed?:string, assertion?:string}} NamedCase */
/** @typedef {{id: string, snapshotRevision: string, status: string, stale?: boolean, scope?: import('./verification-presentation.js').ExecutionEvidence['scope'], command?: string, summary?:string, completedAt?:string, importedAt?:string, counts?:{total:number,passed:number,failed:number,skipped:number,todo:number}, testCases?: NamedCase[]}} Execution */
/** @typedef {AcceptanceCheck & {status: 'implemented' | 'requires-review' | 'outstanding' | 'conflicting', reason: string, execution?: Execution, testCase?: NamedCase, conflictingEvidence?: string, conflictingExecutionId?: string, conflictingExecution?: Execution, conflictingTestCase?: NamedCase}} AcceptanceResult */

/** @param {{ acceptanceChecks?: AcceptanceCheck[] }} design
 * @param {{ executions?: Execution[], snapshotRevision: string }} catalog
 * @param {Map<string,string>} requirements
 * @returns {AcceptanceResult[]}
 */
export function acceptanceCheckResults(design, catalog, requirements) {
  const executions = new Map((catalog.executions ?? []).map(run => [run.id, run]));
  /** @type {AcceptanceResult[]} */
  const results = (design.acceptanceChecks ?? []).map(check => {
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
    const testCase = check.testCaseId ? run.testCases?.find(item => item.id === check.testCaseId) : undefined;
    if (run.stale || run.snapshotRevision !== catalog.snapshotRevision)
      return { ...check, status: 'requires-review', execution: run, testCase,
        reason: 'The selected execution belongs to older source or rule evidence.' };
    if (check.evidenceKind === 'behavior' && !check.testCaseId)
      return { ...check, status: 'requires-review', execution: run,
        reason: 'Behavioral acceptance requires a named passing case. A successful general command does not establish this behavior.' };
    if (check.testCaseId) {
      if (!testCase) return { ...check, status: 'outstanding', execution: run,
        reason: `Named test case ${check.testCaseId} is unavailable in this execution.` };
      const status = testCase.status === 'passed' ? 'implemented'
        : testCase.status === 'failed' ? 'conflicting' : 'outstanding';
      return { ...check, status, execution: run, testCase,
        reason: testCase.status === 'passed'
          ? `Named test case “${testCase.title}” passed on the current source.`
          : testCase.status === 'failed'
            ? `Named test case “${testCase.title}” failed on the current source.`
            : `Named test case “${testCase.title}” is ${testCase.status}.` };
    }
    const status = run.status === 'passed' ? 'implemented'
      : ['failed', 'errored'].includes(run.status) ? 'conflicting' : 'outstanding';
    if (status === 'implemented' && run.counts && run.counts.passed === 0) {
      const pending = (run.counts.skipped ?? 0) + (run.counts.todo ?? 0);
      return { ...check, status: 'requires-review', execution: run,
        reason: run.counts.total === 0
          ? 'The selected command reported zero tests. It does not establish the required behavior.'
          : 'The selected command reported no passing tests' + (pending ? '; ' + pending + ' were skipped or pending' : '') + '. Review or replace this evidence.' };
    }
    if (status === 'implemented' && check.evidenceKind !== 'command')
      return { ...check, status: 'requires-review', execution: run,
        reason: 'Older whole-run evidence needs review. Link a named test or explicitly choose command success.' };
    return { ...check, status, execution: run,
      reason: run.status === 'passed'
        ? 'The selected execution passed on the current source.'
        : 'The selected execution ' + (run.status === 'failed' ? 'failed' : 'is ' + run.status) + '.' };
  });
  // Compare before the Design picker narrows runs to implementation files.
  // A newer failure may be scoped only to the file that contains the test.
  const current = (catalog.executions ?? []).filter(run => !run.stale && run.snapshotRevision === catalog.snapshotRevision);
  for (const result of results) {
    const conflict = executionConflict(result, current);
    if (!conflict) continue;
    result.conflictingExecutionId = conflict.id;
    result.conflictingEvidence = conflict.warning;
    result.conflictingExecution = /** @type {Execution} */ (conflict.execution);
    result.conflictingTestCase = /** @type {NamedCase | undefined} */ (conflict.testCase);
    if (result.status === 'implemented') {
      result.status = 'requires-review';
      result.reason = conflict.warning;
    }
  }
  return results;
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
  const run = check.conflictingExecution ?? check.execution;
  const testCase = check.conflictingTestCase ?? check.testCase;
  const summary = run?.summary ? ' Recorded result: “' + run.summary.slice(0, 600) + '”' : '';
  const expected = testCase?.expected
    ? ' Expected outcome: “' + testCase.expected.slice(0, 600) + '”' : '';
  const observed = testCase?.observed
    ? ' Observed outcome: “' + testCase.observed.slice(0, 600) + '”' : '';
  const assertion = testCase?.assertion
    ? ' Reported assertion: “' + testCase.assertion.slice(0, 600) + '”' : '';
  const source = testCase?.fileId
    ? ' Test source: ' + testCase.fileId + (testCase.startLine ? ':' + testCase.startLine +
      (testCase.endLine && testCase.endLine !== testCase.startLine ? '–' + testCase.endLine : '') : '') + '.'
    : '';
  const command = run?.command ? ' Rerun: ' + run.command + '.' : '';
  const reference = [check.id, check.testCaseId, run?.id].filter(Boolean).join(' · ');
  return check.title + ' — ' + check.status + '. ' + check.reason +
    (reference ? ' Reference: ' + reference + '.' : '') + summary + expected + observed + assertion +
    source + command;
}
