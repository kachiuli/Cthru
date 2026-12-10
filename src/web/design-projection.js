import { reconcileDesign } from '../design/document.js';
import { words } from './items.js';

const unique = values => [...new Set(values.filter(Boolean))];
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const catalogIndexes = new WeakMap();

export function catalogIndex(catalog) {
  let index = catalogIndexes.get(catalog);
  if (index) return index;
  index = {
    hasGroups: (catalog.nodes ?? []).some(node => node.kind === 'group'),
    nodeById: new Map((catalog.nodes ?? []).map(node => [node.id, node])),
    refById: new Map((catalog.refs ?? []).map(ref => [ref.id, ref])),
    nodeAtPath: new Map(),
    existingNodes: (catalog.nodes ?? []).map(node => ({ ...node, state: 'existing' })),
    currentEdges: (catalog.refs ?? []).map(ref => projectedEdge(ref, 'unchanged')),
    searchableNodes: (catalog.nodes ?? []).map(node => ({
      node,
      text: [node.name, node.path, node.id].map(value => String(value ?? '').toLowerCase()).join('\n'),
    })),
  };
  for (const node of catalog.nodes ?? []) {
    if (node.kind === 'symbol' || !node.path) continue;
    index.nodeAtPath.set(node.path, index.nodeAtPath.has(node.path) ? null : node.id);
  }
  catalogIndexes.set(catalog, index);
  return index;
}

export function originalRef(catalog, design, id) {
  const bound = design.bindings?.[id] ?? id;
  return design.baseline?.refs?.[id] ?? catalogIndex(catalog).refById.get(bound) ?? null;
}

const reconciliationCache = new WeakMap();
export function projectionReconciliation(design, catalog) {
  let entries = reconciliationCache.get(catalog);
  if (!entries) reconciliationCache.set(catalog, entries = new Map());
  const key = JSON.stringify([
    design.baseline?.snapshotRevision,
    catalog.snapshotRevision,
    design.bindings,
    design.baseline?.nodes,
    design.baseline?.refs,
  ]);
  if (!entries.has(key)) {
    if (entries.size > 12) entries.delete(entries.keys().next().value);
    entries.set(key, reconcileDesign(design, catalog));
  }
  return entries.get(key);
}

export function projectedEdge(ref, state, change, id = ref.id) {
  return {
    id,
    sourceId: ref.sourceId ?? null,
    targetId: ref.targetId ?? null,
    type: ref.type ?? 'unknown',
    operation: ref.operation ?? ref.specifier ?? '',
    state,
    refIds: change?.refIds?.length ? [...change.refIds] : [ref.id],
    change,
    original: ref,
  };
}

export function designProjection(design, catalog, mode = 'proposed') {
  const changes = design.changes ?? [];
  const reconciliation = projectionReconciliation(design, catalog);
  const paths = catalogIndex(catalog).nodeAtPath;
  const proposedMatches = new Map((design.modules ?? []).map(node => [node.id, paths.get(node.path)]));
  const mappedNode = id => design.bindings?.[id] ?? reconciliation.nodes?.[id]?.id ?? proposedMatches.get(id) ?? id;
  const matchedRef = id => reconciliation.refs?.[id]?.status === 'matched'
    ? reconciliation.refs[id].id
    : null;
  const hidden = new Set(changes.filter(change => ['remove', 'redirect'].includes(change.kind))
    .flatMap(change => change.refIds ?? []).map(matchedRef).filter(Boolean));
  const current = catalogIndex(catalog).currentEdges;
  const removed = [];
  const added = [];
  const alreadyObserved = candidate => current.some(item =>
    item.sourceId === mappedNode(candidate.sourceId) &&
    item.targetId === mappedNode(candidate.targetId) &&
    item.type === candidate.type &&
    !item.original?.stale &&
    (!candidate.change?.operation || item.original?.operation === candidate.change.operation ||
      (['import','runtime-import','type-import'].includes(item.type) && item.original?.bindings?.includes(candidate.change.operation))) &&
    (!candidate.original?.operation || item.original?.operation === candidate.original.operation) &&
    (candidate.original?.bindings ?? []).every(binding => item.original?.bindings?.includes(binding))
  );
  for (const change of changes) {
    if (change.kind === 'add') {
      const candidate = {
        id: change.id, sourceId: change.sourceId ?? null, targetId: change.targetId ?? null,
        type: change.type ?? 'unknown', operation: change.operation ?? '', state: 'added',
        refIds: [], change,
      };
      if (!alreadyObserved(candidate)) added.push(candidate);
    }
    if (!['remove', 'redirect'].includes(change.kind)) continue;
    for (const refId of change.refIds ?? []) {
      const ref = originalRef(catalog, design, refId);
      if (!ref) continue;
      const prior = projectedEdge(ref, 'removed', change, change.id + ':old:' + refId);
      prior.sourceId = mappedNode(prior.sourceId);
      prior.targetId = mappedNode(prior.targetId);
      removed.push(prior);
      if (change.kind === 'redirect') {
        const next = projectedEdge(ref, 'redirected', change, change.id + ':new:' + refId);
        next.sourceId = hasOwn(change, 'sourceId') ? change.sourceId : mappedNode(next.sourceId);
        next.targetId = hasOwn(change, 'targetId') ? change.targetId : mappedNode(next.targetId);
        if (change.operation) next.operation = change.operation;
        next.refIds = [refId];
        if (!alreadyObserved(next)) added.push(next);
      }
    }
  }
  const projectedEdges = mode === 'current'
    ? current
    : mode === 'changes'
      ? [...removed, ...added]
      : [...current.filter(item => !hidden.has(item.id)), ...added];
  return {
    nodes: [
      ...catalogIndex(catalog).existingNodes,
      ...(mode === 'current' ? [] : (design.modules ?? []).map(node => ({ ...node, kind: 'proposed-module', state: 'proposed' }))),
    ],
    edges: projectedEdges,
    changes,
  };
}

export function bundleDesignEdges(edges) {
  const bundles = new Map();
  for (const item of edges) {
    const key = [item.sourceId, item.targetId, item.type, item.state].join('|');
    const value = bundles.get(key) ?? {
      ...item, id: 'design-edge:' + encodeURIComponent(key), refIds: [], changes: [], operations: [],
    };
    value.refIds.push(...(item.refIds ?? []));
    if (item.change && !value.changes.some(change => change.id === item.change.id)) value.changes.push(item.change);
    if (item.operation && !value.operations.includes(item.operation)) value.operations.push(item.operation);
    bundles.set(key, value);
  }
  return [...bundles.values()].map(value => ({
    ...value,
    refIds: unique(value.refIds),
    operation: value.operations.length === 1
      ? value.operations[0]
      : value.operations.length > 1
        ? value.operations.length + ' operations'
        : words(value.type),
  }));
}

export function designEditorModel(catalog, design, mode, base, filter = '', preferredEdgeId = '') {
  const result = designProjection(design, catalog, mode);
  const baseNodes = base?.nodes ?? [];
  const baseIds = new Set(baseNodes.map(node => node.id));
  const catalogById = catalogIndex(catalog).nodeById;
  const ownerByFile = new Map();
  for (const node of baseNodes)
    for (const fileId of node.fileIds ?? []) if (!ownerByFile.has(fileId)) ownerByFile.set(fileId, node.id);
  const anchor = id => {
    if (!id || id.startsWith('proposed:') || baseIds.has(id)) return id;
    const item = catalogById.get(id);
    return ownerByFile.get(item?.fileId ?? id) ?? id;
  };
  const changedIds = unique([
    ...(design.modules ?? []).map(node => node.id),
    ...(design.changes ?? []).flatMap(change => [change.sourceId, change.targetId]).filter(Boolean),
  ]);
  const query = filter.trim().toLowerCase();
  let nodes = [
    ...baseNodes.map(node => ({
      ...(catalogById.get(node.id) ?? {}),
      ...node,
      name: catalogById.get(node.id)?.name ?? node.title ?? node.id,
      state: 'existing',
    })),
    ...result.nodes.filter(node => changedIds.includes(node.id) && !baseIds.has(node.id)),
  ];
  if (query) nodes = result.nodes.filter(node =>
    [node.name, node.path, node.id, node.responsibility].some(value =>
      String(value ?? '').toLowerCase().includes(query)
    )
  ).slice(0, 30);
  nodes = [...new Map(nodes.map(node => [node.id, node])).values()].slice(0, 80);
  const ids = new Set(nodes.map(node => node.id));
  const projectedEdges = [];
  for (const item of result.edges) {
    const sourceId = anchor(item.sourceId);
    const targetId = anchor(item.targetId);
    if (!ids.has(sourceId) || !ids.has(targetId)) continue;
    projectedEdges.push({
      ...item,
      actualSourceId: item.sourceId,
      actualTargetId: item.targetId,
      sourceId,
      targetId,
    });
  }
  const allEdges = bundleDesignEdges(projectedEdges);
  const rankedEdges = [
    ...allEdges.filter(item => item.id === preferredEdgeId),
    ...allEdges.filter(item => item.id !== preferredEdgeId && item.state !== 'unchanged'),
    ...allEdges.filter(item => item.id !== preferredEdgeId && item.state === 'unchanged'),
  ];
  const visibleEdges = [...new Map(rankedEdges.map(item => [item.id, item])).values()].slice(0, 45);
  return {
    ...result,
    nodes,
    edges: visibleEdges,
    allEdges,
    hiddenNodes: Math.max(0, result.nodes.length - nodes.length),
    hiddenEdges: Math.max(0, allEdges.length - visibleEdges.length),
  };
}

export function nodeTitle(catalog, id, design) {
  const proposed = design?.modules?.find(item => item.id === id);
  if (proposed) return proposed.name;
  const node = catalogIndex(catalog).nodeById.get(id);
  return node?.name ?? node?.path ?? id ?? 'Undecided';
}
