// A report can be saved beside a design or read without the local viewer.
// Escape repository-authored Markdown so reports remain inert when shared.
/** @typedef {import('./change-review.types.js').ChangeReviewReport} ChangeReviewReport */
/** @typedef {import('./change-review.types.js').ReviewCoverage} ReviewCoverage */
/** @typedef {import('./change-review.types.js').ReviewRowData} ReviewRowData */
/** @typedef {import('./change-review.types.js').ReviewRowSummary} ReviewRowSummary */
/** @typedef {import('./change-review.types.js').ReviewSectionName} ReviewSectionName */
/** @typedef {import('./change-review.types.js').ReviewEvidenceReference} ReviewEvidenceReference */

/** @param {unknown} value */
const literal = (value) =>
  String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\\*`_\[\]<>|#]/g, '\\$&');
/** @type {Readonly<Record<ReviewSectionName, string>>} */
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

/** @type {readonly ReviewSectionName[]} */
const reviewSectionNames = [
  'changes',
  'dependencies',
  'interpretations',
  'rules',
  'findings',
  'tests',
  'executions',
  'workflows',
  'requests',
  'endorsements',
];

/** @param {ReviewCoverage} [coverage] */
export function reviewCoverageSummary(coverage = {}) {
  const parts = [
    `${coverage.inventoriedFiles ?? coverage.parsedFiles ?? 0} inventoried files`,
    `${coverage.parsedFiles ?? 0} parsed`,
    `${coverage.excludedFiles ?? 0} excluded`,
    `${coverage.unsupportedFiles ?? 0} unsupported`,
    `${(coverage.skippedByLimit ?? 0) + (coverage.skippedByError ?? 0)} skipped`,
    `${coverage.partialParsedFiles ?? 0} partially parsed`,
    `${coverage.unresolvedInternal ?? 0} unresolved internal references`,
    `${coverage.unresolvedConfig ?? 0} with incomplete compiler context`,
    `${coverage.uncertainConditionalReferences ?? 0} with uncertain export conditions`,
    `${coverage.uncertainModuleLoads ?? 0} with uncertain runtime loading`,
    `${coverage.computedReferences ?? 0} computed references`,
  ];
  if (coverage.inventoryTruncated) parts.push('inventory truncated');
  return parts.join(' · ');
}

/** @param {ReviewEvidenceReference} ref */
function sourceLine(ref) {
  return (
    literal(decodeURIComponent(ref.fileId.replace(/^file:/, ''))) +
    ' lines ' +
    ref.startLine +
    '–' +
    (ref.endLine ?? ref.startLine)
  );
}

/** @param {string | readonly string[] | undefined} values @returns {readonly string[]} */
function detailValues(values) {
  if (typeof values === 'string') return [values];
  return values ?? [];
}

/** @param {ReviewRowData} row @returns {ReviewRowSummary} */
export function reviewRow(row) {
  const title = row.title || row.message || row.question || row.id;
  const detail = [
    row.from != null && row.from + ' → ' + row.to,
    row.detail,
    row.requirement,
    row.description,
    row.basis,
    row.assessment && 'Assessment ' + row.assessment,
    row.uncertainty && 'Uncertainty ' + row.uncertainty,
    row.reason,
    row.decision,
    row.outcome,
    row.answerStatus && 'Answer evidence ' + row.answerStatus,
    row.answer,
    row.archived && 'Archived',
    row.selectionStatus === 'needs review' && 'Original selection needs review',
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

/** @param {ChangeReviewReport} report */
export function reviewMarkdown(report) {
  const lines = [
    '# Change review — ' + literal(report.selection.title),
    '',
    'Repository: ' + literal(report.repositoryName),
    'Source snapshot: ' + literal(report.snapshotRevision),
    'Comparison baseline: ' + literal(report.baseline?.revision ?? 'Not marked yet'),
  ];
  if (report.baseline?.settingsChanged) lines.push('Scan settings changed between these observations.');
  if (report.selection.warning) lines.push(literal(report.selection.warning));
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
  lines.push('Coverage: ' + reviewCoverageSummary(coverage) + '.');
  if (coverage.inventoryTruncated)
    lines.push('The repository inventory was truncated; absent files or dependencies are not proof of removal.');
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
  for (const key of reviewSectionNames) {
    const title = reviewSectionTitles[key];
    const page = report.sections[key];
    lines.push('', '## ' + title + ' (' + page.total + ')', '');
    for (const item of page.items) {
      const row = reviewRow(item);
      lines.push('- ' + literal(row.title) + ' — ' + literal(row.detail));
      /** @type {Array<[string, readonly string[]]>} */
      const details = [
        ['inputs', detailValues(item.inputs)],
        ['outputs', detailValues(item.outputs)],
        ['effects', detailValues(item.effects)],
        ['errors', detailValues(item.errors)],
      ];
      for (const [name, values] of details)
        if (values.length) lines.push('  - ' + name + ': ' + literal(values.join(', ')));
      for (const ref of (item.evidence ?? [])) lines.push('  - ' + sourceLine(ref));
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
            (outcome.nameOnly ? ' · File and title match only, assertion unconfirmed' : '') +
            (outcome.stale ? ' · Needs refresh' : '')
        );
      const displayedOutcomeCount = item.outcomes?.length ?? 0;
      if ((item.outcomeCount ?? 0) > displayedOutcomeCount)
        lines.push(
          '  - Showing the latest ' + displayedOutcomeCount + ' of ' + item.outcomeCount + ' outcomes.'
        );
      for (const step of item.steps ?? [])
        lines.push('  - ' + literal(step.title) + ' — ' + literal(step.status));
      for (const result of item.results ?? [])
        lines.push('  - ' + literal(result.title) + ' — evidence ' +
          literal(result.evidenceStatus ?? 'unavailable') + ' · freshness ' + literal(result.status));
      if (item.supersedes) lines.push('  - Replaces archived investigation ' + literal(item.supersedes));
      for (const gap of item.gaps ?? []) lines.push('  - Open question: ' + literal(gap));
    }
    if (page.items.length < page.total)
      lines.push('Showing ' + page.items.length + ' of ' + page.total + ' from offset ' + page.offset + '.');
  }
  if (report.excerpts?.length) {
    lines.push('', '## Requested source excerpts', '');
    if ((report.excerptCount ?? report.excerpts.length) > report.excerpts.length)
      lines.push('Selected excerpts · ' + report.excerpts.length + ' of ' + report.excerptCount + ' locations. See the citations for the remaining sources.');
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
