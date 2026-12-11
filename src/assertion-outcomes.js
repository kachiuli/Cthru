/**
 * Return only named case outcomes that can be tied to this exact assertion.
 * Aggregate suite status is intentionally excluded.
 */
export function matchingCaseResults(link, runs = [], allLinks = []) {
  if (!link || link.kind !== 'test-assertion') return [];
  const sameAssertions = allLinks.filter(
    (candidate) =>
      candidate.kind === 'test-assertion' &&
      !candidate.stale &&
      candidate.testCase === link.testCase &&
      candidate.assertionRef?.fileId === link.assertionRef?.fileId
  );
  const ranges = new Set(
    sameAssertions.map(
      (candidate) => `${candidate.assertionRef.startLine}:${candidate.assertionRef.endLine}`
    )
  );
  const ambiguous = ranges.size > 1;
  const overlaps = (item) =>
    item.startLine === undefined ||
    (item.endLine >= link.assertionRef?.startLine &&
      item.startLine <= link.assertionRef?.endLine);
  return runs.flatMap((run) =>
    link.stale && run.snapshotRevision !== link.snapshotRevision
      ? []
      : (run.testCases ?? [])
          .filter(
            (item) =>
              item.fileId === link.assertionRef?.fileId &&
              item.title === link.testCase &&
              ((item.evidenceLinkId === link.id && overlaps(item)) ||
                (!item.evidenceLinkId &&
                  overlaps(item) &&
                  (!ambiguous ||
                    (item.startLine === link.assertionRef?.startLine &&
                      item.endLine === link.assertionRef?.endLine))))
          )
          .map((testCase) => ({ run, testCase }))
  );
}
