// Presentation hints based on the importing path. Never change rule scope,
// resolution or runtime certainty based on these conventions.
export const purposeNames = {
  application: 'Application', tests: 'Tests', fixtures: 'Fixtures',
  tooling: 'Tooling', docs: 'Documentation', generated: 'Generated',
};

/** @param {string} [path] @returns {keyof typeof purposeNames} */
export function sourcePurpose(path = '') {
  if (/(^|\/)verification\/fixtures?\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path)) return 'fixtures';
  if (/(^|\/)(__fixtures__|fixtures?|__mocks__)(\/|$)|\.fixture\.[^/]+$/i.test(path)) return 'fixtures';
  if (/(^|\/)verification\/(?:browser|checks?|drivers?)(\/|$)/i.test(path) ||
      /(^|\/)verification\/(?:review|browser|verification)-(?:driver|runner|check)\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path))
    return 'tests';
  if (/(^|\/)(__tests__|tests?|spec|e2e)(\/|$)|\.(test|spec|e2e)\.[^/]+$/i.test(path)) return 'tests';
  if (/(^|\/)(docs?|documentation)(\/|$)/i.test(path)) return 'docs';
  if (/(^|\/)(generated|\.next)(\/|$)|(^|\/)next-env\.d\.ts$|\.generated\./i.test(path)) return 'generated';
  if (/(^|\/)(tools?|scripts|\.github|ci)(\/|$)|\.config\.[cm]?[jt]s$/i.test(path)) return 'tooling';
  return 'application';
}

/** @param {Record<string, number>} counts */
export function purposeSummary(counts) {
  const entries = Object.entries(purposeNames).filter(([id]) => counts[id]);
  if (entries.length === 1) return entries[0][0] === 'application' ? '' : entries[0][1] + ' only';
  return entries.map(([id, name]) => counts[id] + ' ' + name.toLowerCase()).join(' · ');
}
