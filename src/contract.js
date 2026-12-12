export const communicationTypes = new Set(['call', 'api', 'event', 'data-access']);

/** @typedef {{source?: object, target?: object}} ContractSides */
/** @typedef {{
 * sourceId: string,
 * targetId?: string | null,
 * type?: string,
 * basis?: string,
 * evidence?: object[],
 * contractSides?: ContractSides,
 * members?: string[],
 * }} ContractRecord */
/** @typedef {{kind: string, record: ContractRecord}} ContractSelection */
/** @typedef {{
 * get: (kind: string, id: string) => ({record: ContractRecord} | undefined),
 * filesForNode: (id: string) => string[],
 * }} ContractIndex */

// Sides describe the direction of the saved hop, including for events.
// A citation on each side can support different observations about an operation.
/** @param {ContractRecord} record */
export function contractEvidenceLabel(record) {
  const sides = record.contractSides;
  if (!sides) return '';
  if (sides.source && sides.target) return 'Both sides cited';
  if (record.type === 'api') return sides.source ? 'Client expectation only' : 'Provider evidence only';
  return sides.source ? 'Source evidence only' : 'Target evidence only';
}

/** Investigated communication on an observed file-to-file route, independently of the import. */
/**
 * @param {ContractSelection} selection
 * @param {ContractRecord[]} records
 * @param {ContractIndex} idx
 */
export function operationsOnImportRoute(selection, records, idx) {
  const edges = selection.kind === 'edge' ? [selection.record] :
    (selection.record.members ?? []).map(id => idx.get('edge', id)?.record)
      .filter((edge) => edge !== undefined);
  const routes = new Map();
  for (const edge of edges) {
    if (!edge.targetId) continue;
    const targets = routes.get(edge.sourceId) ?? new Set();
    targets.add(edge.targetId);
    routes.set(edge.sourceId, targets);
  }
  if (!routes.size) return [];
  return records.filter(record => {
    if (!record.type || !communicationTypes.has(record.type) || !record.targetId || !record.evidence?.length || record.basis === 'unresolved')
      return false;
    const targetId = record.targetId;
    const targets = idx.filesForNode(targetId);
    return idx.filesForNode(record.sourceId).some(source => {
      const observed = routes.get(source);
      return observed && targets.some(target => observed.has(target));
    });
  });
}
