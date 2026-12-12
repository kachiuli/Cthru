// The viewer needs every statement identity to aggregate and filter locally.
// Send the source and import string once, then reuse each distinct set of
// resolution facts. Exact contracts and declaration bodies load on selection.
/** @typedef {import('./server/browser-state.types.js').StructuralEdgeRecord} Edge */
/** @typedef {{id:string}[]} Files */

/** @param {string} sourceId @param {string} specifier @param {Partial<Edge>} facts */
function prefix(sourceId, specifier, facts) {
  const kind = facts.kind === 're-export' ? 'reexport' : facts.kind === 'dynamic-import' ? 'dynamic' : facts.kind;
  return ['edge', sourceId.slice(5), kind, encodeURIComponent(specifier), facts.typeOnly ? 'type' : 'value', ''].join(':');
}

/** @param {Files} files @param {Edge[]} edges */
export function packEdges(files, edges) {
  const ids = new Map(files.map((file, index) => [file.id, index]));
  /** @type {Partial<Edge>[]} */
  const classifications = [];
  const indexes = new Map();
  const rows = edges.map(({id, sourceId, targetId, specifier = '', line, bindings, bindingNames, detailState, ...facts}) => {
    const key = JSON.stringify(facts);
    if (!indexes.has(key)) indexes.set(key, classifications.push(facts) - 1);
    const start = prefix(sourceId, specifier, facts);
    const occurrence = id.startsWith(start) ? id.slice(start.length) : null;
    return [ids.get(sourceId) ?? sourceId, targetId ? ids.get(targetId) ?? targetId : targetId,
      indexes.get(key), specifier, line, bindings ?? bindingNames?.[0],
      occurrence !== null && /^(0|[1-9]\d*)$/.test(occurrence) ? Number(occurrence) : id];
  });
  return {classifications, rows};
}

/** @param {Files} files @param {ReturnType<typeof packEdges>} table */
export function unpackEdges(files, {rows, classifications}) {
  /** @param {number|string|null|undefined} value */
  const file = value => typeof value === 'number' ? files[value].id : value;
  return rows.map(([source, target, index, specifier, line, bindings, key]) => {
    const facts = classifications[index];
    const sourceId = file(source);
    return {
      ...facts, sourceId, targetId:file(target), specifier, line, detailState:'summary',
      id: typeof key === 'string' ? key : prefix(String(sourceId), specifier, facts) + key,
      ...(Array.isArray(bindings) ? {bindings} : bindings ? {bindingNames:[bindings]} : {}),
    };
  });
}
