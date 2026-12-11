import { createHash } from 'node:crypto';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, canonical(value[key])])
    );
  }
  return value;
}

/**
 * Fingerprint the requirement definition and the concrete membership it was
 * resolved against. Verification linked to a rule is only current while both
 * remain unchanged.
 */
export function governanceRuleFingerprint(entry) {
  if (!entry?.rule || entry.stale) return null;
  const content = {
    rule: entry.rule,
    ...(entry.authorityReview?.length ? {authority: entry.authorityReview.map(({path,startLine,endLine,currentFingerprint,status}) => ({
      path, startLine, endLine, currentFingerprint, status,
    }))} : {}),
    included: [...(entry.evaluation?.included ?? [])].sort(),
    excluded: [...(entry.evaluation?.excluded ?? [])].sort(),
  };
  return 'sha256:' + createHash('sha256')
    .update(JSON.stringify(canonical(content)))
    .digest('hex');
}

export function governanceRuleFingerprints(entries = []) {
  return new Map(entries.flatMap((entry) => {
    const fingerprint = governanceRuleFingerprint(entry);
    return fingerprint ? [[entry.rule.id, fingerprint]] : [];
  }));
}
