/** @typedef {{id:string, kind:string, stale?:boolean, testCase?:string, snapshotRevision?:string, assertionRef?:{fileId:string, startLine:number, endLine:number}}} AssertionLink */
/** @typedef {import('./verification.types.js').VerificationCase} NamedCase */
/** @typedef {import('./verification.types.js').VerificationRecord} VerificationRecord */
/** @typedef {{run: VerificationRecord, testCase: NamedCase}} IndexedOutcome */

/** @param {string} fileId @param {string} title */
const outcomeKey = (fileId, title) => fileId + '\u0000' + title;

/** Build the exact-name/source index once for a set of recorded runs and links.
 * Callers still apply range and stable-link checks in matchingCaseResults.
 * @param {readonly VerificationRecord[]} runs
 * @param {readonly AssertionLink[]} allLinks
 * @returns {{runs: readonly VerificationRecord[], cases: Map<string, IndexedOutcome[]>, ranges: Map<string, Set<string>>}}
 */
export function createAssertionOutcomeIndex(runs = [], allLinks = []) {
  /** @type {Map<string, IndexedOutcome[]>} */
  const cases = new Map();
  for (const run of runs) {
    for (const testCase of run.testCases ?? []) {
      const key = outcomeKey(testCase.fileId, testCase.title);
      let bucket = cases.get(key);
      if (!bucket) cases.set(key, bucket = []);
      bucket.push({ run, testCase });
    }
  }
  /** @type {Map<string, Set<string>>} */
  const ranges = new Map();
  for (const link of allLinks) {
    if (link.kind !== 'test-assertion' || link.stale || !link.assertionRef || !link.testCase) continue;
    const key = outcomeKey(link.assertionRef.fileId, link.testCase);
    let bucket = ranges.get(key);
    if (!bucket) ranges.set(key, bucket = new Set());
    bucket.add(link.assertionRef.startLine + ':' + link.assertionRef.endLine);
  }
  return { runs, cases, ranges };
}
/** A file and title can identify several tests. Keep this hint separate from verified links.
 * @param {NamedCase} item */
export function nameOnlyMatch(item) {
  return !item.evidenceLinkId && item.startLine === undefined;
}

/**
 * Return named case candidates, including name-only matches for older records.
 * Aggregate suite status is intentionally excluded.
 * @param {AssertionLink | null | undefined} link
 * @param {readonly VerificationRecord[]} runs
 * @param {readonly AssertionLink[]} allLinks
 * @param {ReturnType<typeof createAssertionOutcomeIndex>} [index]
 */
export function matchingCaseResults(link, runs = [], allLinks = [], index) {
  if (!link?.assertionRef || !link.testCase || link.kind !== 'test-assertion') return [];
  const assertion = link.assertionRef;
  const lookup = index ?? createAssertionOutcomeIndex(runs, allLinks);
  const key = outcomeKey(assertion.fileId, link.testCase);
  const ranges = lookup.ranges.get(key) ?? new Set();
  const ambiguous = ranges.size > 1;
  const allowedRuns = runs === lookup.runs ? null : new Set(runs);
  /** @param {NamedCase} item */
  const overlaps = (item) =>
    item.startLine === undefined ||
    ((item.endLine ?? item.startLine) >= assertion.startLine &&
      item.startLine <= assertion.endLine);
  return (lookup.cases.get(key) ?? []).filter(({ run, testCase: item }) =>
    (!allowedRuns || allowedRuns.has(run)) &&
    (!link.stale || run.snapshotRevision === link.snapshotRevision) &&
    ((item.evidenceLinkId === link.id && overlaps(item)) ||
      (!item.evidenceLinkId && overlaps(item) &&
        (!ambiguous || (item.startLine === assertion.startLine && item.endLine === assertion.endLine)))));
}
