/** Selection links apply only to the checkout that supplied the IDs. */
export function selectionFragment(repositoryId, selectionId, options = {}) {
  const fields = new URLSearchParams({ repository: repositoryId, selection: selectionId });
  for (const key of ['focus', 'mode', 'external', 'neighborhood', 'limit', 'rule']) {
    if (options[key]) fields.set(key, String(options[key]));
  }
  return '#' + fields.toString();
}
