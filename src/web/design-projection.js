import { reconcileDesign } from '../design/document.js';
import { isSemanticReference, referenceIdentityStatus } from '../design/reference-identity.js';
import { words } from './items.js';
import { dependencyBindingNames, dependencyBundleLabel, dependencyOperation, packageSpecifier } from '../dependency-description.js';

const unique = values => [...new Set(values.filter(Boolean))];
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const catalogIndexes = new WeakMap();

const contractValues = value => (Array.isArray(value) ? value : value == null ? [] : [value])
  .map(item => String(item).trim()).filter(Boolean).sort();
const sameContractValues = (left, right) =>
  JSON.stringify(contractValues(left)) === JSON.stringify(contractValues(right));
function requestedContractMatches(desired, observed) {
  for (const field of ['description', 'inputs', 'outputs', 'effects', 'errors']) {
    if (contractValues(desired[field]).length && !sameContractValues(desired[field], observed[field])) return false;
  }
  return true;
}

function moduleBoundaryProjection(design, catalog, changes, mappedNode) {
  const proposedIds = new Set((design.modules ?? []).map(node => node.id));
  const nodeId = id => proposedIds.has(id) ? id : mappedNode(id);
  const nodeById = new Map([
    ...(catalog.nodes ?? []).map(node => [node.id, node]),
    ...(design.modules ?? []).map(node => [node.id, node]),
  ]);
  const retired = new Map();
  const absorbed = new Map();
  const combinations = [];
  for (const change of changes) {
    if (change.kind === 'retire-module' && change.nodeId) retired.set(nodeId(change.nodeId), change);
    if (change.kind !== 'combine-modules' || !change.targetId) continue;
    const targetId = nodeId(change.targetId);
    const moduleIds = unique((change.moduleIds ?? []).map(nodeId));
    combinations.push({ change, targetId, moduleIds });
    for (const id of moduleIds) if (id !== targetId) absorbed.set(id, { targetId, change });
  }
  const combinedTarget = id => absorbed.get(id)?.targetId ?? id;
  // Resolve a changed architectural boundary once, rather than scanning every
  // module for every reference. File/symbol endpoints keep their identity in
  // originalSourceId/originalTargetId while the boundary-level projection is
  // explicitly labelled affected.
  const boundariesByFile = new Map();
  for (const id of new Set([...retired.keys(), ...absorbed.keys()])) {
    const node = nodeById.get(id);
    const fileIds = unique([
      ...(node?.fileIds ?? []),
      node?.kind === 'file' ? node.id : null,
      node?.fileId,
    ]);
    for (const fileId of fileIds) {
      const owners = boundariesByFile.get(fileId) ?? [];
      owners.push(id);
      boundariesByFile.set(fileId, owners);
    }
  }
  const effectBoundary = id => {
    const direct = nodeId(id);
    if (retired.has(direct) || absorbed.has(direct)) return direct;
    const node = nodeById.get(direct);
    const fileId = node?.kind === 'file' ? node.id : node?.fileId ?? (direct?.startsWith('file:') ? direct : null);
    const owners = unique(boundariesByFile.get(fileId) ?? []);
    if (owners.length === 1) return owners[0];
    // Preserve older saved drafts when overlapping inputs all resolve to the
    // same combined destination. New drafts reject overlapping inputs.
    const destinations = unique(owners.map(combinedTarget));
    return destinations.length === 1 ? owners[0] : null;
  };
  const anchorId = id => `design-impact:${encodeURIComponent(retired.get(id).id)}:${encodeURIComponent(id)}`;
  const endpoint = id => {
    if (!id) return { id, changes: [] };
    const original = nodeId(id);
    const boundary = effectBoundary(original);
    if (!boundary) return { id: original, changes: [] };
    if (retired.has(boundary)) return { id: anchorId(boundary), changes: [retired.get(boundary)], retiredId: boundary };
    const target = combinedTarget(boundary);
    if (retired.has(target)) return {
      id: anchorId(target),
      changes: unique([absorbed.get(boundary)?.change, retired.get(target)]),
      retiredId: target,
    };
    return { id: target, changes: [absorbed.get(boundary)?.change].filter(Boolean), absorbedId: boundary };
  };
  const affects = edge => {
    const source = endpoint(edge.sourceId), target = endpoint(edge.targetId);
    return Boolean(source.changes.length || target.changes.length);
  };
  const anchors = new Map();
  const transform = edge => {
    const source = endpoint(edge.sourceId), target = endpoint(edge.targetId);
    for (const value of [source, target]) {
      if (!value.retiredId || anchors.has(value.id)) continue;
      const retiredNode = nodeById.get(value.retiredId);
      anchors.set(value.id, {
        id: value.id,
        name: `${retiredNode?.name ?? retiredNode?.path ?? value.retiredId} retirement impact`,
        kind: 'change-anchor',
        state: 'retirement-impact',
        retiredNodeId: value.retiredId,
        changeId: retired.get(value.retiredId)?.id,
      });
    }
    const boundaryChanges = unique([...source.changes, ...target.changes]);
    return {
      ...edge,
      sourceId: source.id,
      targetId: target.id,
      originalSourceId: edge.originalSourceId ?? edge.sourceId,
      originalTargetId: edge.originalTargetId ?? edge.targetId,
      boundaryChanges,
      boundaryState: boundaryChanges.length ? 'affected' : null,
      ...(edge.state === 'unchanged' && boundaryChanges.length ? { state: 'affected' } : {}),
    };
  };
  return { retired, absorbed, combinations, combinedTarget, endpoint, affects, transform, anchors };
}

export function catalogIndex(catalog) {
  let index = catalogIndexes.get(catalog);
  if (index) return index;
  index = {
    hasGroups: (catalog.nodes ?? []).some(node => node.kind === 'group'),
    nodeById: new Map((catalog.nodes ?? []).map(node => [node.id, node])),
    refById: new Map((catalog.refs ?? []).map(ref => [ref.id, ref])),
    nodeAtPath: new Map(),
    existingNodes: (catalog.nodes ?? []).map(node => ({ ...node, state: 'existing' })),
    currentEdges: (catalog.refs ?? []).filter(ref => !ref.aggregateOnly)
      .map(ref => projectedEdge(ref, 'unchanged')),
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
  return design.referenceApprovals?.[id] ?? design.baseline?.refs?.[id] ??
    catalogIndex(catalog).refById.get(bound) ?? null;
}

const reconciliationCache = new WeakMap();
export function projectionReconciliation(design, catalog) {
  let entries = reconciliationCache.get(catalog);
  if (!entries) reconciliationCache.set(catalog, entries = new Map());
  const key = JSON.stringify([
    design.baseline?.snapshotRevision,
    catalog.snapshotRevision,
    design.bindings,
    design.referenceApprovals,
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
    operation: dependencyOperation(ref),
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
  const moduleProjection = moduleBoundaryProjection(design, catalog, changes, mappedNode);
  const matchedRef = id => reconciliation.refs?.[id]?.status === 'matched'
    ? reconciliation.refs[id].id
    : null;
  const hidden = new Set(changes.filter(change => ['remove', 'redirect'].includes(change.kind))
    .flatMap(change => change.refIds ?? []).map(matchedRef).filter(Boolean));
  for (const id of [...hidden]) {
    const matched = catalogIndex(catalog).refById.get(id);
    if (!matched?.aggregateOnly) continue;
    for (const ref of catalog.refs ?? []) if (!ref.aggregateOnly && ref.id.startsWith(id + ':binding:')) hidden.add(ref.id);
  }
  const current = catalogIndex(catalog).currentEdges;
  const removed = [];
  const added = [];
  const alreadyObserved = candidate => {
    const desired = candidate.original
      ? {
          ...candidate.original,
          ...(candidate.change ?? {}),
          // `change.kind` is add/redirect, not the scanner's import syntax.
          // Preserve the captured dependency kind instead of conflating them.
          kind: candidate.original.kind,
          type: candidate.type,
          // Do not use the display fallback from projectedEdge here. A generic
          // label such as "API request" is not an operation identity.
          operation: candidate.change?.operation || candidate.original.operation || undefined,
        }
      : { ...(candidate.change ?? {}), kind: undefined,
          type: candidate.type, operation: candidate.operation || undefined };
    const redirectsRoute = candidate.change?.kind === 'redirect' &&
      (hasOwn(candidate.change, 'sourceId') || hasOwn(candidate.change, 'targetId'));
    if (redirectsRoute) {
      // The selected old import's specifier describes the route being replaced,
      // not the route that must exist after the redirect.
      delete desired.specifier;
      if (desired.operation === candidate.original?.specifier) desired.operation = undefined;
    }
    const pendingObserved = [];
    for (const item of current) {
      if (item.original?.stale || item.original?.basis === 'unresolved') continue;
      const observed = item.original ?? item;
      const comparable = { ...desired };
      const selectedBinding = !isSemanticReference(comparable) && comparable.operation &&
        dependencyBindingNames(observed).includes(comparable.operation);
      if (selectedBinding) comparable.operation = undefined;
      const identityMatches = referenceIdentityStatus(comparable, observed, {
        sourceId: mappedNode(candidate.sourceId),
        targetId: mappedNode(candidate.targetId),
      }) === 'matched';
      if (!identityMatches) continue;
      if (!['add', 'redirect'].includes(candidate.change?.kind) || requestedContractMatches(comparable, observed))
        return true;
      pendingObserved.push(item.id);
    }
    if (pendingObserved.length) {
      // The route exists but does not establish the proposed purpose/contract.
      // Replace its neutral rendering with the proposed edge rather than
      // drawing two identical routes on top of one another.
      for (const id of pendingObserved) hidden.add(id);
      candidate.observedRefIds = [...new Set([...(candidate.observedRefIds ?? []), ...pendingObserved])];
    }
    return false;
  };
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
  let projectedEdges = mode === 'current'
    ? current
    : mode === 'changes'
      ? [...removed, ...added]
      : [...current.filter(item => !hidden.has(item.id)), ...added];
  if (mode === 'proposed') {
    projectedEdges = projectedEdges.map(moduleProjection.transform);
  } else if (mode === 'changes' && (moduleProjection.retired.size || moduleProjection.absorbed.size)) {
    const represented = new Set(projectedEdges.flatMap(edge => edge.refIds ?? []));
    const boundaryEdges = current
      .filter(edge => moduleProjection.affects(edge) && !(edge.refIds ?? []).some(id => represented.has(id)))
      .map(edge => moduleProjection.transform({ ...edge, state: 'affected' }));
    projectedEdges = [...projectedEdges, ...boundaryEdges];
  }
  const proposedNodes = (design.modules ?? []).map(node => {
    const implementedId = proposedMatches.get(node.id);
    const implemented = implementedId && catalogIndex(catalog).nodeById.get(implementedId);
    return {
      ...node, kind: 'proposed-module', state: 'proposed',
      ...(implemented ? { implementedId, implementedPath: implemented.path ?? implemented.name ?? implementedId } : {}),
    };
  });
  let projectedNodes = [...catalogIndex(catalog).existingNodes, ...(mode === 'current' ? [] : proposedNodes)];
  if (mode === 'proposed') {
    projectedNodes = projectedNodes
      .filter(node => !moduleProjection.retired.has(node.id) && !moduleProjection.absorbed.has(node.id))
      .map(node => {
        const combinedFrom = moduleProjection.combinations
          .filter(item => moduleProjection.combinedTarget(item.targetId) === node.id)
          .flatMap(item => item.moduleIds.filter(id => id !== node.id));
        return combinedFrom.length ? { ...node, state: 'combine-target', combinedFrom: unique(combinedFrom) } : node;
      });
    projectedNodes.push(...moduleProjection.anchors.values());
  } else if (mode === 'changes') {
    projectedNodes = projectedNodes.map(node => {
      if (moduleProjection.retired.has(node.id)) return {
        ...node, state: 'retired', boundaryChange: moduleProjection.retired.get(node.id),
      };
      if (moduleProjection.absorbed.has(node.id)) {
        const entry = moduleProjection.absorbed.get(node.id);
        return { ...node, state: 'absorbed', combinedInto: moduleProjection.combinedTarget(entry.targetId), boundaryChange: entry.change };
      }
      const combinedFrom = moduleProjection.combinations
        .filter(item => moduleProjection.combinedTarget(item.targetId) === node.id)
        .flatMap(item => item.moduleIds.filter(id => id !== node.id));
      return combinedFrom.length ? { ...node, state: 'combine-target', combinedFrom: unique(combinedFrom) } : node;
    });
    projectedNodes.push(...moduleProjection.anchors.values());
  }
  return {
    nodes: projectedNodes,
    edges: projectedEdges,
    changes,
  };
}

export function bundleDesignEdges(edges) {
  const bundles = new Map();
  for (const item of edges) {
    // The runtime/type classification is intentionally broader than the source
    // syntax. Keep static imports, dynamic imports, re-exports, and require calls
    // in separate editable bundles so Design presents the same relationships as
    // Explore and a redirect cannot silently select a different load mechanism.
    const syntax = item.kind ?? item.original?.kind ?? '';
    const key = [item.sourceId, item.targetId, item.type, syntax, item.state].join('|');
    const value = bundles.get(key) ?? {
      ...item, id: 'design-edge:' + encodeURIComponent(key), refIds: [], observedRefIds: [],
      changes: [], operations: [], references: [],
    };
    value.refIds.push(...(item.refIds ?? []));
    value.observedRefIds.push(...(item.observedRefIds ?? []));
    for (const change of [item.change, ...(item.boundaryChanges ?? [])].filter(Boolean))
      if (!value.changes.some(saved => saved.id === change.id)) value.changes.push(change);
    if (item.operation && !value.operations.includes(item.operation)) value.operations.push(item.operation);
    if (item.original) value.references.push(item.original);
    bundles.set(key, value);
  }
  return [...bundles.values()].map(value => ({
    ...value,
    refIds: unique(value.refIds),
    observedRefIds: unique(value.observedRefIds),
    operation: dependencyBundleLabel(value.references, { count: value.refIds.length, type: value.type }),
  }));
}

export function designEditorModel(catalog, design, mode, base, filter = '', preferredEdgeId = '', searchLimit = 30) {
  const result = designProjection(design, catalog, mode);
  const catalogById = catalogIndex(catalog).nodeById;
  const projectedById = new Map(result.nodes.map(node => [node.id, node]));
  const baseNodes = (base?.nodes ?? []).filter(node => projectedById.has(node.id));
  const baseIds = new Set(baseNodes.map(node => node.id));
  const ownerByFile = new Map();
  for (const node of baseNodes)
    for (const fileId of node.fileIds ?? []) if (!ownerByFile.has(fileId)) ownerByFile.set(fileId, node.id);
  const anchor = id => {
    if (!id || id.startsWith('proposed:') || baseIds.has(id)) return id;
    const item = catalogById.get(id);
    if (item?.kind === 'external' && !filter.trim()) {
      const root = 'external:' + packageSpecifier(item.name);
      if (baseIds.has(root)) return root;
    }
    return ownerByFile.get(item?.fileId ?? id) ?? id;
  };
  const changedIds = unique([
    ...(design.modules ?? []).map(node => node.id),
    ...(design.changes ?? []).flatMap(change => [
      change.sourceId, change.targetId, change.nodeId, ...(change.moduleIds ?? []),
    ]).filter(Boolean),
    ...result.nodes.filter(node => ['retired', 'absorbed', 'combine-target', 'retirement-impact'].includes(node.state)).map(node => node.id),
    ...result.edges.filter(edge => edge.boundaryState === 'affected' || edge.state === 'affected')
      .flatMap(edge => [anchor(edge.sourceId), anchor(edge.targetId)]),
  ]);
  const query = filter.trim().toLowerCase();
  let nodes = [
    ...baseNodes.map(node => ({
      ...(catalogById.get(node.id) ?? {}),
      ...(projectedById.get(node.id) ?? {}),
      ...node,
      name: projectedById.get(node.id)?.name ?? catalogById.get(node.id)?.name ?? node.title ?? node.id,
      state: projectedById.get(node.id)?.state ?? 'existing',
    })),
    ...result.nodes.filter(node => changedIds.includes(node.id) && !baseIds.has(node.id)),
  ];
  let searchTotal = 0;
  let searchMatches = 0;
  let searchNeighbors = 0;
  let searchNeighborTotal = 0;
  let searchNeighborIds = new Set();
  if (query) {
    const allMatches = result.nodes.filter(node =>
      [node.name, node.path, node.id, node.responsibility].some(value =>
        String(value ?? '').toLowerCase().includes(query)
      )
    );
    searchTotal = allMatches.length;
    const matches = allMatches.slice(0, Math.max(1, searchLimit));
    searchMatches = matches.length;
    const matchIds = new Set(matches.map(node => node.id));
    const neighborIds = [];
    for (const edge of result.edges) {
      if (matchIds.has(edge.sourceId)) neighborIds.push(edge.targetId);
      if (matchIds.has(edge.targetId)) neighborIds.push(edge.sourceId);
    }
    const byId = new Map(result.nodes.map(node => [node.id, node]));
    const neighbors = unique(neighborIds).filter(id => !matchIds.has(id)).slice(0, 50)
      .map(id => byId.get(id)).filter(Boolean);
    searchNeighborIds = new Set(neighbors.map(node => node.id));
    searchNeighborTotal = neighbors.length;
    const changed = result.nodes.filter(node => changedIds.includes(node.id));
    nodes = [...matches, ...neighbors, ...changed];
  }
  nodes = [...new Map(nodes.map(node => [node.id, node])).values()]
    .slice(0, Math.max(80, searchLimit + changedIds.length, baseNodes.length + changedIds.length));
  searchNeighbors = nodes.filter(node => searchNeighborIds.has(node.id)).length;
  const names = new Map();
  for (const node of nodes) {
    const name = node.name ?? node.path ?? node.id;
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  nodes = nodes.map(node => ({
    ...node,
    displayPath: names.get(node.name ?? node.path ?? node.id) > 1 ? node.path ?? node.filePath ?? node.id : '',
  }));
  const ids = new Set(nodes.map(node => node.id));
  const projectedEdges = [];
  for (const item of result.edges) {
    // A filtered file or symbol is already a precise visible endpoint. Projecting
    // it back to a hidden parent can erase a real connection from the search view.
    const sourceId = ids.has(item.sourceId) ? item.sourceId : anchor(item.sourceId);
    const targetId = ids.has(item.targetId) ? item.targetId : anchor(item.targetId);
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
  const internalEdges = allEdges.filter(item => item.sourceId === item.targetId);
  const internalByOwner = new Map();
  for (const edge of internalEdges) {
    const summary = internalByOwner.get(edge.sourceId) ?? { count: 0, refIds: [], edgeIds: [] };
    summary.count += edge.refIds.length || 1;
    summary.refIds.push(...edge.refIds);
    summary.edgeIds.push(edge.id);
    internalByOwner.set(edge.sourceId, summary);
  }
  nodes = nodes.map(node => {
    const internal = internalByOwner.get(node.id);
    return internal ? {
      ...node,
      internalReferenceCount: internal.count,
      internalReferenceIds: unique(internal.refIds),
      internalEdgeIds: internal.edgeIds,
    } : node;
  });
  const boundaryEdges = allEdges.filter(item => item.sourceId !== item.targetId);
  const rankedEdges = [
    ...boundaryEdges.filter(item => item.id === preferredEdgeId),
    ...boundaryEdges.filter(item => item.id !== preferredEdgeId && item.state !== 'unchanged'),
    ...boundaryEdges.filter(item => item.id !== preferredEdgeId && item.state === 'unchanged'),
  ];
  const visibleEdges = [...new Map(rankedEdges.map(item => [item.id, item])).values()].slice(0, 45);
  return {
    ...result,
    nodes,
    edges: visibleEdges,
    allEdges,
    internalEdges,
    hiddenNodes: Math.max(0, result.nodes.length - nodes.length),
    hiddenEdges: Math.max(0, allEdges.length - visibleEdges.length),
    search: query ? {
      query: filter.trim(), total: searchTotal, matches: searchMatches, neighbors: searchNeighbors,
      neighborTotal: searchNeighborTotal,
      incomplete: searchTotal > searchMatches,
    } : null,
  };
}

/**
 * Locate the editable bundle behind an area's internal-reference summary.
 *
 * A progressively loaded catalog may know the summary before it has loaded the
 * underlying references. Callers can retain those reference IDs, drill into the
 * area, extend the catalog, and call this again against the child projection.
 */
export function findInternalReferenceEdge(model, nodeId, referenceIds = [], catalog = null) {
  const node = model?.nodes?.find(item => item.id === nodeId);
  const edges = model?.allEdges ?? model?.edges ?? [];
  const directIds = new Set(node?.internalEdgeIds ?? []);
  const direct = edges.find(edge => directIds.has(edge.id));
  if (direct) return direct;
  const refs = new Set([...(node?.internalReferenceIds ?? []), ...referenceIds]);
  if (!refs.size && catalog) {
    const index = catalogIndex(catalog);
    const owner = index.nodeById.get(nodeId);
    const members = new Set(owner?.fileIds ?? [owner?.fileId].filter(Boolean));
    const fileFor = id => {
      const endpoint = index.nodeById.get(id);
      return endpoint?.kind === 'file' ? endpoint.id : endpoint?.fileId ?? id;
    };
    for (const ref of catalog.refs ?? []) {
      if (!ref.aggregateOnly && members.has(fileFor(ref.sourceId)) && members.has(fileFor(ref.targetId))) refs.add(ref.id);
    }
  }
  if (!refs.size) return null;
  return edges.find(edge => (edge.refIds ?? []).some(id => refs.has(id))) ?? null;
}

export function nodeTitle(catalog, id, design) {
  const proposed = design?.modules?.find(item => item.id === id);
  if (proposed) return proposed.name;
  const node = catalogIndex(catalog).nodeById.get(id) ?? design?.baseline?.nodes?.[id];
  return node?.name ?? node?.path ?? id ?? 'Undecided';
}
