import { splitDependencyReferenceBindings } from '../dependency-description.js';

/** @typedef {import('../dependency.types.js').Binding} Binding */
/** @typedef {import('../dependency.types.js').DependencyReference & {bindings: Array<string | Binding>}} CatalogReference */

/**
 * Expand the same compact statements in Design and during server-side verification.
 * @template {{statements?: boolean, refs: CatalogReference[]}} Catalog
 * @param {Catalog} catalog
 * @returns {Catalog | (Omit<Catalog, 'statements' | 'refs'> & {refs: CatalogReference[]})}
 */
export function expandCatalogBindings(catalog) {
  if (!catalog.statements) return catalog;
  const { statements, refs, ...rest } = catalog;
  return {
    ...rest,
    refs: refs.flatMap(ref => {
      if (ref.basis !== 'extracted' || ref.bindings.length < 2) return ref;
      // Older designs can still refer to the entire import statement.
      return [{ ...ref, aggregateOnly: true }, ...splitDependencyReferenceBindings(ref)];
    }),
  };
}
