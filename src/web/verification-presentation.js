/** @typedef {{title: string, status: string, id?: string, fileId?: string, startLine?: number, endLine?: number, expected?: string, observed?: string, assertion?: string}} PresentationTestCase */
/** @typedef {{id: string, command?: string, status: string, stale?: boolean, completedAt?: string, importedAt?: string, scope?: 'repository' | {kind?: string, label?: string}, summary?: string, testCases?: readonly PresentationTestCase[]}} ExecutionEvidence */
/** @typedef {{level: string, status: string, title: string, reason: string, requirementId?: string, testCase?: PresentationTestCase, execution?: ExecutionEvidence}} AcceptancePresentation */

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

/**
 * @param {AcceptancePresentation} check
 * @param {readonly ExecutionEvidence[]} [executions]
 */
export function newerConflictingEvidence(check, executions = []) {
  if (!check.execution || !check.testCase?.title || check.testCase.status === 'failed') return '';
  const execution = check.execution;
  const testCase = check.testCase;
  const selectedTime = time(execution);
  const conflict = orderedExecutionEvidence({ executions }).find(run =>
    !run.stale && run.id !== execution.id &&
    (execution.stale || (selectedTime && time(run) > selectedTime)) &&
    (run.testCases ?? []).some(item => {
      const sameCase = testCase.id && item.id
        ? item.id === testCase.id
        : item.title === testCase.title;
      return sameCase && ['failed', 'errored'].includes(item.status);
    }));
  if (!conflict) return '';
  const conflictTime = time(conflict);
  const chronology = selectedTime && conflictTime && conflictTime > selectedTime
    ? 'Newer conflicting evidence'
    : 'Current conflicting evidence';
  return chronology + ' is available from ' + conflict.command +
    '. Review it before retaining this older selection.';
}
