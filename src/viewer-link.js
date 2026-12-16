// @ts-check
/**
 * @typedef {{focus?: string, mode?: 'semantic' | 'structural', external?: '1' | false,
 *   areas?: 'main'|'all', neighborhood?: string, limit?: number | false, rule?: string, view?: 'investigations'|'design'|'review'|'lens'|'diagrams', diagram?:string,
 *   lens?: string, resolution?: string, purpose?:string, scope?: string, lensRule?: string, pages?: string, request?:string}} MapLinkOptions
 */
/** @type {ReadonlyArray<keyof MapLinkOptions>} */
const linkOptions = ['focus', 'mode', 'areas', 'external', 'neighborhood', 'limit', 'rule', 'view', 'request',
  'lens', 'resolution', 'scope', 'lensRule', 'pages', 'purpose', 'diagram'];

/**
 * Selection links apply only to the checkout that supplied the IDs.
 * @param {string} repositoryId
 * @param {string} selectionId
 * @param {MapLinkOptions} options
 */
export function selectionFragment(repositoryId, selectionId, options = {}) {
  const fields = new URLSearchParams({ repository: repositoryId, selection: selectionId });
  for (const key of linkOptions) {
    if (options[key]) fields.set(key, String(options[key]));
  }
  return '#' + fields.toString();
}
