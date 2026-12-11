export const communicationTypes = new Set(['call', 'api', 'event', 'data-access']);

// Sides describe the direction of the saved hop, including for events.
// A citation on each side can support different observations about an operation.
export function contractEvidenceLabel(record) {
  const sides = record.contractSides;
  if (!sides) return '';
  if (sides.source && sides.target) return 'Both sides cited';
  if (record.type === 'api') return sides.source ? 'Client expectation only' : 'Provider evidence only';
  return sides.source ? 'Source evidence only' : 'Target evidence only';
}

/** Investigated communication on an observed file-to-file route, independently of the import. */
export function operationsOnImportRoute(selection, records, idx) {
  const edges = selection.kind === 'edge' ? [selection.record] :
    (selection.record.members ?? []).map(id => idx.get('edge', id)?.record).filter(Boolean);
  const routes = new Map();
  for (const edge of edges) {
    if (!edge.targetId) continue;
    const targets = routes.get(edge.sourceId) ?? new Set();
    targets.add(edge.targetId);
    routes.set(edge.sourceId, targets);
  }
  if (!routes.size) return [];
  return records.filter(record => {
    if (!communicationTypes.has(record.type) || !record.targetId || !record.evidence?.length || record.basis === 'unresolved')
      return false;
    const targets = idx.filesForNode(record.targetId);
    return idx.filesForNode(record.sourceId).some(source => {
      const observed = routes.get(source);
      return observed && targets.some(target => observed.has(target));
    });
  });
}
