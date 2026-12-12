const time = run => Date.parse(run.completedAt || run.importedAt || '') || 0;

export function orderedExecutionEvidence(report) {
  return [...(report.executions ?? [])].sort((left, right) => {
    const freshness = Number(Boolean(left.stale)) - Number(Boolean(right.stale));
    if (freshness) return freshness;
    const failure = Number(!['failed', 'errored'].includes(left.status)) -
      Number(!['failed', 'errored'].includes(right.status));
    return failure || time(right) - time(left);
  });
}

export function executionEvidenceLabel(run, testCase) {
  const subject = testCase?.title ?? run.command;
  const status = testCase?.status ?? run.status;
  const scope = run.scope?.label || (run.scope === 'repository' || run.scope?.kind === 'repository'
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

export function leadingAcceptanceFailure(report) {
  const failed = (report.acceptanceChecks ?? []).find(check =>
    check.level === 'required' && check.status === 'conflicting');
  if (!failed) return null;
  return {
    ...(failed.testCase?.fileId && failed.testCase.startLine && { source: failed.testCase }),
    title: failed.testCase?.title ? failed.testCase.title + ' failed' : failed.title + ' failed',
    reason: failed.reason,
    summary: failed.execution?.summary,
    command: failed.execution?.command,
  };
}

export function newerConflictingEvidence(check, executions = []) {
  if (!check.execution || !check.testCase?.title || check.testCase.status === 'failed') return '';
  const selectedTime = time(check.execution);
  const conflict = orderedExecutionEvidence({ executions }).find(run =>
    !run.stale && run.id !== check.execution.id &&
    (check.execution.stale || (selectedTime && time(run) > selectedTime)) &&
    (run.testCases ?? []).some(item => {
      const sameCase = check.testCase.id && item.id
        ? item.id === check.testCase.id
        : item.title === check.testCase.title;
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
