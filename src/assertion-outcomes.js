/** @typedef {{id:string, kind:string, stale?:boolean, testCase?:string, snapshotRevision?:string, assertionRef?:{fileId:string, startLine:number, endLine:number}}} AssertionLink */
/** @typedef {import('./verification-record.js').VerificationCase} NamedCase */
/**
 * Return only named case outcomes that can be tied to this exact assertion.
 * Aggregate suite status is intentionally excluded.
 * @param {AssertionLink | null | undefined} link
 * @param {readonly import('./verification-record.js').VerificationRecord[]} runs
 * @param {readonly AssertionLink[]} allLinks
 */
export function matchingCaseResults(link, runs = [], allLinks = []) {
  if (!link?.assertionRef || link.kind !== 'test-assertion') return [];
  const assertion = link.assertionRef;
  const sameAssertions = allLinks.filter(
    (candidate) =>
      candidate.kind === 'test-assertion' &&
      !candidate.stale &&
      candidate.testCase === link.testCase &&
      candidate.assertionRef?.fileId === assertion.fileId
  );
  const ranges = new Set(
    sameAssertions.map(
      (candidate) => `${candidate.assertionRef?.startLine}:${candidate.assertionRef?.endLine}`
    )
  );
  const ambiguous = ranges.size > 1;
  /** @param {NamedCase} item */
  const overlaps = (item) =>
    item.startLine === undefined ||
    ((item.endLine ?? item.startLine) >= assertion.startLine &&
      item.startLine <= assertion.endLine);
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
