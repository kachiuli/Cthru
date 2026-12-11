/** Select the exact key or the most specific single-wildcard package map entry.
 * Node compares the prefix before the asterisk first, then the full key length.
 * @template {{key: string}} T
 * @param {T[] | undefined} entries
 * @param {string} specifier
 * @returns {(T & {wildcard: string | null}) | null}
 */
export function matchPackageKey(entries, specifier) {
  if (!entries) return null;
  const exact = entries.find(entry => entry.key === specifier && !entry.key.includes('*'));
  if (exact) return { ...exact, wildcard: null };
  let best = null;
  let bestPrefix = -1;
  for (const entry of entries) {
    const key = entry.key;
    const star = key.indexOf('*');
    if (star < 0 || star !== key.lastIndexOf('*') || specifier.length < key.length) continue;
    const prefix = key.slice(0, star), suffix = key.slice(star + 1);
    if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
    if (star < bestPrefix || (star === bestPrefix && best && key.length <= best.key.length)) continue;
    best = { ...entry, wildcard: specifier.slice(star, specifier.length - suffix.length) };
    bestPrefix = star;
  }
  return best;
}
