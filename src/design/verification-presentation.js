/** @typedef {{title: string, status: string, id?: string, fileId?: string, startLine?: number, endLine?: number, expected?: string, observed?: string, assertion?: string}} PresentationTestCase */
/** @typedef {{id: string, command?: string, status: string, stale?: boolean, completedAt?: string, importedAt?: string, scope?: 'repository' | {kind?: string, label?: string, nodeId?: string, fileIds?: readonly string[], ruleIds?: readonly string[]}, snapshotRevision?: string, staleRuleIds?: readonly string[], summary?: string, testCases?: readonly PresentationTestCase[]}} ExecutionEvidence */
/** @typedef {{level: string, status: string, title: string, reason: string, requirementId?: string, testCaseId?: string, testCase?: PresentationTestCase, execution?: ExecutionEvidence}} AcceptancePresentation */

/** @param {{completedAt?: string, importedAt?: string}} run */
const time = run => Date.parse(run.completedAt || run.importedAt || '') || 0;

/** @param {{executions?: readonly ExecutionEvidence[]}} report */
export function orderedExecutionEvidence(report) {
  return [...(report.executions ?? [])].sort((left, right) => {
    const freshness = Number(Boolean(left.stale)) - Number(Boolean(right.stale));
    if (freshness) return freshness;
    const failure = Number(!['failed', 'errored'].includes(left.status)) -
      Number(!['failed', 'errored'].includes(right.status));
    return failure || time(right) - time(left);
  });
}

// Count whole executions and individual test cases in the same order as the
// picker. A later page must not repeat the "entire execution" option.
/** @param {readonly ExecutionEvidence[]} runs */
export function executionPage(runs, query = '', offset = 0) {
  const limit = 40;
  if (!Number.isSafeInteger(offset) || offset < 0 || typeof query !== 'string' || query.length > 500)
    throw new Error('Invalid evidence page or filter.');
  const term = query.trim().toLowerCase();
  let total = 0;
  const items = [];
  for (const run of orderedExecutionEvidence({ executions: runs })) {
    const { testCases = [], scope } = run;
    const label = typeof scope === 'object' ? scope.label : scope;
    const whole = !term || [run.id, run.command, run.status, label].join(' ').toLowerCase().includes(term);
    const start = total;
    if (whole) total++;
    const matches = whole ? testCases : testCases.filter(item =>
      [item.title, item.id, item.fileId, item.status].join(' ').toLowerCase().includes(term));
    const casesStart = total;
    total += matches.length;
    if (start === total || total <= offset || start >= offset + limit) continue;
    const cases = matches.slice(Math.max(0, offset - casesStart), Math.max(0, offset + limit - casesStart));
    const { id, status, command, stale, snapshotRevision, staleRuleIds, completedAt, importedAt } = run;
    items.push({ id, status, command, stale, snapshotRevision, staleRuleIds, completedAt, importedAt,
      scope: typeof scope === 'object' ? { kind: scope.kind, label } : scope,
      includeExecution: whole && start >= offset, testCases: cases.map(({ id, title, fileId, status }) =>
        ({ id, title, fileId, status })) });
  }
  return { items, offset, total, limit };
}

/** @param {ExecutionEvidence} run @param {PresentationTestCase} [testCase] */
export function executionEvidenceLabel(run, testCase) {
  const subject = testCase?.title ?? run.command;
  const status = testCase?.status ?? run.status;
  const objectScope = run.scope && typeof run.scope === 'object' ? run.scope : null;
  const scope = objectScope?.label || (run.scope === 'repository' || objectScope?.kind === 'repository'
    ? 'repository scope' : 'selected files');
  const date = run.completedAt || run.importedAt;
  return [
    subject,
    status ? status[0].toUpperCase() + status.slice(1) : '',
    run.stale ? 'older evidence' : 'current evidence',
    scope,
    date ? new Date(date).toLocaleString() : '',
  ].filter(Boolean).join(' · ');
}

/** @param {{acceptanceChecks?: readonly AcceptancePresentation[]}} report */
export function leadingAcceptanceFailure(report) {
  const failed = (report.acceptanceChecks ?? []).find(check =>
    check.level === 'required' && check.status === 'conflicting');
  if (!failed) return null;
  const subject = failed.testCase?.title ?? failed.title;
  return {
    ...(failed.testCase?.fileId && failed.testCase.startLine && { source: failed.testCase }),
    ...(failed.requirementId && { requirementId: failed.requirementId }),
    title: subject[0].toUpperCase() + subject.slice(1) + ' failed',
    reason: failed.reason,
    summary: failed.execution?.summary,
    command: failed.execution?.command,
    ...(failed.testCase?.expected && { expected: failed.testCase.expected }),
    ...(failed.testCase?.observed && { observed: failed.testCase.observed }),
    ...(failed.testCase?.assertion && { assertion: failed.testCase.assertion }),
  };
}

/** @param {ExecutionEvidence['scope']} scope */
function scopeKey(scope) {
  if (!scope) return null;
  const value = typeof scope === 'string' ? { kind: scope } : scope;
  return JSON.stringify([value.kind, value.nodeId, [...(value.fileIds ?? [])].sort(), [...(value.ruleIds ?? [])].sort()]);
}

/** Find a competing result without changing the selected execution.
 * @param {AcceptancePresentation} check
 * @param {readonly ExecutionEvidence[]} executions
 */
export function executionConflict(check, executions) {
  const { execution, testCase } = check;
  if (!execution || (check.testCaseId && !testCase) || (testCase ?? execution).status === 'failed') return;
  const selectedTime = time(execution);
  const scope = testCase ? null : scopeKey(execution.scope);
  let conflict;
  for (const run of executions) {
    if (run.stale || run.id === execution.id || (conflict && time(run) <= time(conflict))) continue;
    if (!execution.stale && (!selectedTime || time(run) <= selectedTime)) continue;
    if (testCase) {
      const failed = run.testCases?.some(item => {
        if (!['failed', 'errored'].includes(item.status)) return false;
        if (testCase.fileId && item.fileId && item.fileId !== testCase.fileId) return false;
        return testCase.id && item.id ? item.id === testCase.id : item.title === testCase.title;
      });
      if (!failed) continue;
    } else if (!execution.command || run.command !== execution.command || !scope ||
               !['failed', 'errored'].includes(run.status) || scopeKey(run.scope) !== scope) continue;
    conflict = run;
  }
  if (!conflict) return;
  const chronology = selectedTime && time(conflict) > selectedTime ? 'Newer' : 'Current';
  return { id: conflict.id, warning: chronology + ' conflicting evidence from ' +
    (conflict.command || 'a recorded run') + ' (' + conflict.id + '). Review the failure before keeping this result.' };
}

/** @param {AcceptancePresentation} check @param {readonly ExecutionEvidence[]} [executions] */
export function newerConflictingEvidence(check, executions = []) {
  return executionConflict(check, executions)?.warning ?? '';
}
