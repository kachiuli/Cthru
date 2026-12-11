// A report can be saved beside a design or read without the local viewer.
// Escape repository-authored Markdown so reports remain inert when shared.
const literal = (value) =>
  String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\\*`_\[\]<>|#]/g, '\\$&');
export const reviewSectionTitles = {
  changes: 'Since the marked baseline',
  dependencies: 'Source dependencies',
  interpretations: 'Interpreted responsibilities and contracts',
  rules: 'Applicable Poteto rules',
  findings: 'Poteto findings',
  tests: 'Linked test assertions',
  executions: 'Recorded executions',
  workflows: 'Saved workflows',
  requests: 'Investigations',
  endorsements: 'Maintainer reviews',
};
function sourceLine(ref) {
  return (
    literal(decodeURIComponent(ref.fileId.replace(/^file:/, ''))) +
    ' lines ' +
    ref.startLine +
    '–' +
    (ref.endLine ?? ref.startLine)
  );
}
export function reviewRow(row) {
  const title = row.title || row.message || row.question || row.id;
  const detail = [
    row.from != null && row.from + ' → ' + row.to,
    row.detail,
    row.requirement,
    row.description,
    row.basis,
    row.reason,
    row.decision,
    row.outcome,
    row.answer,
    row.status,
    row.stale && 'Needs refresh',
    row.statuses?.join(', '),
    row.reviewer && 'Reviewed by ' + row.reviewer,
    ...(row.reasons ?? []),
  ]
    .filter(Boolean)
    .join(' · ');
  return { title, detail };
}

export function reviewMarkdown(report) {
  const lines = [
    '# Change review — ' + literal(report.selection.title),
    '',
    'Repository: ' + literal(report.repositoryName),
    'Source snapshot: ' + literal(report.snapshotRevision),
    'Comparison baseline: ' + literal(report.baseline?.revision ?? 'Not marked yet'),
  ];
  if (report.baseline?.settingsChanged) lines.push('Scan settings changed between these observations.');
  if (report.git) {
    lines.push(
      'Git comparison: ' + literal(report.git.baseCommit) + ' (' + report.git.total + ' changed paths)'
    );
    for (const item of report.git.items)
      lines.push(
        '- ' +
          literal(item.status) +
          ' · ' +
          literal(item.previousPath ? item.previousPath + ' → ' + item.path : item.path)
      );
  }
  const coverage = report.coverage;
  lines.push(
    'Coverage: ' +
      coverage.parsedFiles +
      ' parsed files, ' +
      coverage.unresolvedInternal +
      ' unresolved internal references, ' +
      coverage.unresolvedConfig +
      ' with incomplete compiler context, ' +
      coverage.computedReferences +
      ' computed references.'
  );
  if (report.design) {
    lines.push(
      '',
      '## Design verification',
      '',
      literal(report.design.evidenceVerdict?.status ?? 'Needs review') +
        ' · ' +
        report.design.summary.implemented +
        ' of ' +
        report.design.summary.total +
        ' requirements implemented.'
    );
    for (const result of report.design.results) {
      lines.push(
        '- ' +
          literal(result.title || result.id) +
          ' — ' +
          literal(result.status) +
          ' — ' +
          literal(result.reason)
      );
      for (const ref of (result.evidence?.citations ?? result.assessment?.evidence ?? []).slice(0, 3))
        lines.push('  - ' + sourceLine(ref));
    }
    for (const check of report.design.acceptanceChecks ?? [])
      lines.push(
        '- ' +
          literal(check.title || check.id) +
          ' — ' +
          literal(check.status) +
          ' — ' +
          literal(check.reason)
      );
  }
  for (const [key, title] of Object.entries(reviewSectionTitles)) {
    const page = report.sections[key];
    lines.push('', '## ' + title + ' (' + page.total + ')', '');
    for (const item of page.items) {
      const row = reviewRow(item);
      lines.push('- ' + literal(row.title) + ' — ' + literal(row.detail));
      for (const key of ['inputs', 'outputs', 'effects', 'errors'])
        if (item[key]?.length) lines.push('  - ' + key + ': ' + literal([item[key]].flat().join(', ')));
      for (const ref of (item.evidence ?? []).slice(0, 3)) lines.push('  - ' + sourceLine(ref));
      if (item.testCase && !item.outcomeCount)
        lines.push('  - No recorded outcome for ' + literal(item.testCase) + '.');
      for (const outcome of item.outcomes ?? [])
        lines.push(
          '  - ' +
            literal(outcome.title) +
            ' — ' +
            literal(outcome.status) +
            ' · ' +
            literal(outcome.runId) +
            (outcome.stale ? ' · Needs refresh' : '')
        );
      if (item.outcomeCount > item.outcomes?.length)
        lines.push(
          '  - Showing the latest ' + item.outcomes.length + ' of ' + item.outcomeCount + ' outcomes.'
        );
      for (const step of item.steps ?? [])
        lines.push('  - ' + literal(step.title) + ' — ' + literal(step.status));
      for (const result of item.results ?? [])
        lines.push('  - ' + literal(result.title) + ' — ' + literal(result.status));
      for (const gap of item.gaps ?? []) lines.push('  - Open question: ' + literal(gap));
    }
    if (page.items.length < page.total)
      lines.push('Showing ' + page.items.length + ' of ' + page.total + ' from offset ' + page.offset + '.');
  }
  if (report.excerpts?.length) {
    lines.push('', '## Requested source excerpts', '');
    for (const ref of report.excerpts)
      lines.push(
        literal(ref.path || ref.fileId) + ' · line ' + ref.startLine,
        '',
        ...(ref.text ?? 'Excerpt unavailable.').split(/\r?\n/).map((line) => '    ' + line),
        ''
      );
  }
  return lines.join('\n') + '\n';
}
