import { edgeLabelPoint, edgePath } from './map.ts';
import { sourcePurpose, purposeSummary } from '../source-purpose.js';
import { action, esc, icon, words } from './items.js';
import { contractEvidenceLabel } from '../contract.js';
import {
  dependencyBundleLabel,
  dependencyTypeLabel,
  dependencyVerb,
  isNodeEntry,
  packageSpecifier,
} from '../dependency-description.js';

function fileIdsFor(item, snapshot) {
  if (!item) return [];
  if (item.kind === 'repository') return snapshot.files.map((file) => file.id);
  if (['group', 'component', 'package', 'directory'].includes(item.kind)) return item.record.fileIds ?? [];
  if (item.kind === 'file') return [item.id];
  return item.file ? [item.file.id] : [];
}

function containerNode(item, extra = {}) {
  if (!item) return null;
  return {
    id: item.id,
    kind: item.kind,
    title: item.title,
    subtitle: item.subtitle,
    icon: item.icon,
    color: item.color,
    item,
    fileIds: item.record?.fileIds ?? (item.file ? [item.file.id] : []),
    displayPriority: item.displayPriority ?? item.record?.displayPriority ?? 0,
    ...extra,
  };
}

function projectionContext(snapshot, analysis) {
  return {
    groups: new Map((analysis.groups ?? []).map((group) => [group.id, group])),
    knownFiles: new Set(snapshot.files.map((file) => file.id)),
  };
}

function outermostGroups(groups, candidates) {
  const candidateIds = new Set(candidates.map((group) => group.id));
  return candidates.filter((group) => {
    const visited = new Set([group.id]);
    let parentId = group.parentId;
    while (parentId && parentId !== 'repository' && !visited.has(parentId)) {
      if (candidateIds.has(parentId)) return false;
      visited.add(parentId);
      parentId = groups.get(parentId)?.parentId;
    }
    return true;
  });
}

function visibleLevel(snapshot, analysis, idx, focus, mode, context = projectionContext(snapshot, analysis)) {
  const { groups, knownFiles } = context;
  const groupNode = (group, extra = {}) => {
    const valid = group.fileIds.filter((id) => knownFiles.has(id));
    const missing = group.fileIds.length - valid.length;
    const item = idx.get('group', group.id);
    return containerNode(missing ? { ...item, subtitle: `${item.subtitle} · ${missing} missing` } : item, {
      fileIds: valid,
      missingCount: missing,
      displayPriority: 120,
      ...extra,
    });
  };
  const physicalNodes = (parent, allowed = null) =>
    idx
      .physicalChildren(parent)
      .map((item) => {
        const allMembers = fileIdsFor(item, snapshot).filter((id) => knownFiles.has(id));
        const members = allowed ? allMembers.filter((id) => allowed.has(id)) : allMembers;
        if (!members.length) return null;
        return containerNode(item, {
          fileIds: members,
          partial: members.length < allMembers.length,
        });
      })
      .filter(Boolean);
  const nodes = [];
  if (focus.kind === 'repository') {
    if (mode === 'semantic' && groups.size) {
      const top = [...groups.values()].filter((group) => group.parentId === 'repository');
      const claimed = new Set(top.flatMap((group) => group.fileIds));
      nodes.push(...top.map((group) => groupNode(group)));
      const remaining = new Set(snapshot.files.map((file) => file.id).filter((id) => !claimed.has(id)));
      nodes.push(...physicalNodes(focus, remaining));
      return nodes;
    }
    nodes.push(...physicalNodes(focus));
    return nodes;
  }

  if (focus.kind === 'group') {
    const children = [...groups.values()].filter((group) => group.parentId === focus.id);
    const nested = new Set(children.flatMap((group) => group.fileIds));
    nodes.push(...children.map((group) => groupNode(group)));
    nodes.push(
      ...focus.record.fileIds
        .filter((id) => knownFiles.has(id) && !nested.has(id))
        .map((id) => containerNode(idx.get('file', id)))
    );
    return nodes;
  }

  if (['component', 'package', 'directory'].includes(focus.kind)) {
    const physicalParent = focus.kind === 'component' ? idx.physicalForPath(focus.record.path) : focus;
    const ids = new Set(focus.record.fileIds);
    if (mode === 'semantic') {
      const relevant = [...groups.values()].filter((group) => group.fileIds.some((id) => ids.has(id)));
      const visibleGroups = outermostGroups(groups, relevant);
      const claimed = new Set();
      for (const group of visibleGroups) {
        const members = group.fileIds.filter((id) => ids.has(id) && !claimed.has(id));
        if (!members.length) continue;
        members.forEach((id) => claimed.add(id));
        nodes.push(
          groupNode(group, {
            fileIds: members,
            partial: members.length < group.fileIds.length,
          })
        );
      }
      const remaining = new Set([...ids].filter((id) => !claimed.has(id)));
      if (physicalParent) nodes.push(...physicalNodes(physicalParent, remaining));
      else nodes.push(...[...remaining].map((id) => containerNode(idx.get('file', id))).filter(Boolean));
    } else {
      if (physicalParent) nodes.push(...physicalNodes(physicalParent, ids));
      else nodes.push(...[...ids].map((id) => containerNode(idx.get('file', id))).filter(Boolean));
    }
    return nodes;
  }

  if (focus.kind === 'file') {
    nodes.push(containerNode(focus, { module: true }));
    nodes.push(
      ...focus.record.symbols.filter((symbol) => !symbol.parentId).map((symbol) =>
        containerNode(idx.get('symbol', symbol.id), { declaration: true })
      )
    );
    return nodes;
  }
  if (focus.kind === 'symbol')
    return [containerNode(focus), ...idx.declarationChildren(focus.id).map((child) => containerNode(child, { declaration: true }))];
  return [containerNode(focus)];
}

const childKindLabels = {
  group: ['feature', 'features'],
  component: ['module', 'modules'],
  package: ['package', 'packages'],
  directory: ['folder', 'folders'],
  file: ['file', 'files'],
  symbol: ['declaration', 'declarations'],
};

/**
 * Describe the nodes revealed by drilling into an item at the current map level.
 * The calculation deliberately uses the same projection as the focused graph so
 * the affordance never promises children that the next view cannot display.
 */
export function graphChildSummary(
  item,
  snapshot,
  analysis,
  idx,
  mode = 'structural',
  context = projectionContext(snapshot, analysis)
) {
  if (!item || !childKindLabels[item.kind]) return { count: 0, label: '', breakdown: '' };
  if (item.kind === 'symbol' || item.kind === 'file') {
    const count = item.kind === 'symbol'
      ? idx.declarationChildren(item.id).length
      : item.record.detailState === 'summary'
        ? Number(item.record.symbolCount) || 0
        : Array.isArray(item.record.symbols)
        ? item.record.symbols.filter((symbol) => !symbol.parentId).length
        : Number(item.record.symbolCount) || 0;
    const label = count ? `${count} ${count === 1 ? 'declaration' : 'declarations'}` : '';
    return {
      count,
      label,
      breakdown: label,
    };
  }
  const children = visibleLevel(snapshot, analysis, idx, item, mode, context).filter(
    (node) => node && node.id !== item.id && !node.boundaryAnchor
  );
  const counts = new Map();
  for (const child of children) counts.set(child.kind, (counts.get(child.kind) ?? 0) + 1);
  const breakdown = Object.keys(childKindLabels)
    .filter((kind) => counts.has(kind))
    .map((kind) => {
      const count = counts.get(kind);
      const names = childKindLabels[kind];
      return `${count} ${names[count === 1 ? 0 : 1]}`;
    })
    .join(' · ');
  const label = counts.size > 1 ? `${children.length} items` : breakdown;
  return { count: children.length, label, breakdown };
}

function makeOverlay(evaluation) {
  if (!evaluation) return null;
  const states = new Map();
  const add = (ids, state) => {
    for (const id of ids ?? []) {
      const set = states.get(id) ?? new Set();
      set.add(state);
      states.set(id, set);
    }
  };
  add(evaluation.included, 'included');
  add(evaluation.excluded, 'excluded');
  add(evaluation.added, 'new');
  add(evaluation.removed, 'removed');
  for (const finding of evaluation.findings ?? [])
    add([finding.fileId], finding.status === 'violation-found' ? 'violation' : 'unresolved');
  for (const change of evaluation.findingChanges?.removed ?? [])
    add([change.fileId], 'finding-removed');
  for (const change of evaluation.findingChanges?.added ?? [])
    add([change.fileId], 'finding-added');
  for (const change of evaluation.findingChanges?.changed ?? [])
    add([change.fileId], 'finding-changed');
  for (const item of evaluation.evaluations ?? []) {
    if (item.status === 'not-evaluated') add([item.fileId], 'unevaluated');
    if (item.status === 'unresolved') add([item.fileId], 'unresolved');
  }
  for (const dependency of evaluation.dependencyContext ?? []) {
    if (dependency.targetFileId && !(evaluation.included ?? []).includes(dependency.targetFileId))
      add([dependency.targetFileId], 'context');
  }
  return states;
}

function applyOverlay(node, overlay) {
  if (!overlay) return;
  const totals = {};
  const scopeFileIds = [];
  for (const fileId of node.fileIds ?? []) {
    const states = overlay.get(fileId) ?? [];
    for (const state of states) totals[state] = (totals[state] ?? 0) + 1;
    if ([...states].some((state) => state !== 'context')) scopeFileIds.push(fileId);
  }
  const priority = [
    'violation',
    'unresolved',
    'new',
    'removed',
    'excluded',
    'finding-changed',
    'finding-removed',
    'finding-added',
    'unevaluated',
    'included',
    'context',
  ];
  node.overlay = {
    counts: totals,
    state: priority.find((state) => totals[state]),
    coverage: totals.included ? `${totals.included}/${node.fileIds.length}` : '',
    scopeFileIds,
  };
}

function endpointFile(endpoint, idx) {
  const item = idx.getAny(endpoint);
  if (!item) return null;
  return item.kind === 'file' ? item.id : (item.file?.id ?? null);
}

function externalNode(edge, idx) {
  if (edge.targetId && idx.get('file', edge.targetId))
    return containerNode(idx.get('file', edge.targetId), { contextOnly: true });
  const unresolved = edge.resolution === 'unresolved';
  // A shared package name denotes one external context. An unresolved reference
  // does not establish a shared target, so keep the importing file and resolver
  // result in its identity instead of conflating unrelated `./missing.js` paths.
  const identity = unresolved
    ? [edge.sourceId, edge.resolutionKind ?? edge.reason ?? 'unresolved', edge.specifier].join('|')
    : packageSpecifier(edge.specifier);
  const id = `${unresolved ? 'unresolved' : 'external'}:${unresolved ? encodeURIComponent(identity) : identity}`;
  const title = unresolved ? edge.specifier : identity;
  const sourcePath = idx.files.get(edge.sourceId)?.path ?? edge.sourceId;
  const record = {
    ...edge,
    references: [edge],
    importerFileIds: edge.sourceId ? [edge.sourceId] : [],
  };
  return {
    id,
    kind: unresolved ? 'unresolved' : 'external',
    title,
    subtitle: unresolved ? `Unresolved from ${sourcePath}` : 'External dependency',
    icon: unresolved ? 'circle-help' : 'package-open',
    color: unresolved ? 'amber' : 'slate',
    fileIds: [],
    contextOnly: true,
    item: {
      id,
      kind: unresolved ? 'unresolved' : 'external',
      title,
      subtitle: unresolved ? `Unresolved from ${sourcePath}` : 'External dependency',
      icon: unresolved ? 'circle-help' : 'package-open',
      color: unresolved ? 'amber' : 'slate',
      record,
    },
  };
}

function mergeExternalNode(existing, edge) {
  // Each source reference is visited once by the projection loop.
  existing.item.record.references.push(edge);
}

function aggregateEdges(records) {
  const groups = new Map();
  for (const record of records) {
    if (!record.source || !record.target || record.source === record.target) continue;
    const key = [record.source, record.target, record.type, record.origin].join('|');
    const value = groups.get(key) ?? {
      source: record.source,
      target: record.target,
      type: record.type,
      origin: record.origin,
      id: `connection:${encodeURIComponent(key)}`,
      members: [],
      count: 0,
      operationVariants: new Set(),
      basisVariants: new Set(),
      evidenceLabels: new Set(),
      staleCount: 0,
      currentCount: 0,
      unlabelledOperationCount: 0,
      purposeCounts: {},
    };
    const count = record.count ?? 1;
    value.members.push(...(record.members ?? []));
    value.count += count;
    if (record.purpose)
      value.purposeCounts[record.purpose] = (value.purposeCounts[record.purpose] ?? 0) + count;
    value.operationVariants.add(record.operation || null);
    value.basisVariants.add(record.basis || null);
    value.evidenceLabels.add(record.evidenceLabel || '');
    value.staleCount += record.stale ? count : 0;
    value.currentCount += record.stale ? 0 : count;
    value.unlabelledOperationCount += record.operation ? 0 : count;
    groups.set(key, value);
  }
  return [...groups.values()].map((value) => {
    const operations = [...value.operationVariants].filter(Boolean);
    const bases = [...value.basisVariants].filter(Boolean);
    const mixedOperation = value.operationVariants.size > 1;
    const mixedBasis = value.basisVariants.size > 1;
    const mixedStale = value.staleCount > 0 && value.currentCount > 0;
    return {
      source: value.source,
      target: value.target,
      type: value.type,
      origin: value.origin,
      id: value.id,
      members: value.members,
      count: value.count,
      purposeCounts:value.purposeCounts,
      purposeLabel:purposeSummary(value.purposeCounts),
      operations,
      bases,
      staleCount: value.staleCount,
      currentCount: value.currentCount,
      unlabelledOperationCount: value.unlabelledOperationCount,
      mixedOperation,
      mixedBasis,
      mixedStale,
      evidenceLabel: value.evidenceLabels.size > 1 ? 'Mixed contract evidence' : [...value.evidenceLabels][0],
      operation: !mixedOperation && operations.length === 1 ? operations[0] : undefined,
      basis: !mixedBasis && bases.length === 1 ? bases[0] : undefined,
      stale: value.staleCount > 0,
    };
  });
}

function omittedNode(node, degree = 0) {
  return {
    id: node.id,
    kind: node.kind,
    title: node.title,
    fileIds: [...(node.fileIds ?? [])],
    scopeFileIds: [...(node.overlay?.scopeFileIds ?? [])],
    overlay: node.overlay ?? null,
    degree,
    childCount: node.childCount ?? 0,
    childLabel: node.childLabel ?? '',
    item: node.item ?? null,
  };
}

export function graphNodeAction(node, interactive = true) {
  return interactive &&
    !node?.boundaryAnchor &&
    !node?.opened &&
    Number(node?.childCount) > 0
    ? 'drill-graph'
    : 'inspect-graph';
}

export function graphSelectionId(model, selection, idx) {
  if (!selection) return '';
  if (model?.nodes?.some((node) => node.id === selection.id)) return selection.id;
  if (selection.kind === 'component') {
    const physical = idx?.physicalForPath(selection.record?.path);
    if (physical && model?.nodes?.some((node) => node.id === physical.id)) return physical.id;
  }
  return selection.id;
}

export function graphConnectionsForSelection(model, selection, idx, focus) {
  const edges = model?.edges ?? [];
  if (!selection || selection.kind === 'repository' || selection.id === focus?.id) return edges;
  const selectedId = graphSelectionId(model, selection, idx);
  return edges.filter(
    (edge) =>
      edge.source === selectedId ||
      edge.target === selectedId ||
      edge.id === selection.id ||
      edge.members?.includes(selection.id)
  );
}

function endpointLabel(visible, endpoint) {
  if (endpoint?.kind !== 'symbol') return visible?.title;
  const symbol = endpoint.record.qualifiedName || endpoint.title;
  if (endpoint.id === visible?.id) return symbol;
  const location = visible?.kind === 'file' ? visible.title : endpoint.file?.path;
  return location ? `${symbol} in ${location}` : symbol;
}

function extractedEdgeType(edge) {
  if (edge.moduleLoad === 'asset' || edge.resolutionKind === 'stylesheet') return 'stylesheet import';
  if (isNodeEntry(edge.kind)) return dependencyTypeLabel(edge).toLowerCase();
  const syntax = ({
    're-export': 're-export',
    'dynamic-import': 'dynamic import',
    require: 'require',
    import: 'import',
  })[edge.kind] ?? 'dependency';
  if (edge.moduleLoad === 'runtime') return `runtime ${syntax}`;
  if (edge.moduleLoad === 'erased') return edge.typeOnly ? `erased type ${syntax}` : `erased ${syntax}`;
  if (edge.moduleLoad === 'uncertain') return `uncertain ${syntax}`;
  return edge.typeOnly ? `type ${syntax}` : syntax;
}

// Only the opening map uses this filter. Scoped rule checks and neighborhood
// views keep their full set of subjects and surrounding references.
function mainAreaIds(base) {
  const source = base.filter(node => {
    if (node.kind === 'group') return true;
    const path = node.item?.record?.path || '';
    if (/^(?:examples?|docs?|tests?|fixtures?|scripts?|tools?|coverage|\.github|\.claude)(?:\/|$)/i.test(path))
      return false;
    if (node.kind !== 'file') return true;
    return node.item?.file?.supported !== false && !/(?:^|\/)(?:__tests__|__fixtures__)\/|\.(?:test|spec)\.[^/]+$/i.test(path);
  });
  const areas = source.filter(node => node.kind !== 'file');
  const chosen = areas.length && source.length > 8
    ? source.filter(node => node.kind !== 'file' || /^(?:app|main|index|cli|server|client)\.[cm]?[jt]sx?$/i.test(node.title))
    : source;
  return new Set((chosen.length ? chosen : base).map(node => node.id));
}

// Only the presentation limit uses pinId. Selecting an already visible item
// on an unpinned overview cannot change which nodes win the remaining slots.
export function projectViewport(options, previous) {
  if (previous && Object.keys(previous.options).length === Object.keys(options).length &&
      Object.keys(options).every(key => key === 'pinId' || options[key] === previous.options[key])) {
    const { graph, options: prior } = previous;
    const id = options.pinId;
    if (id === prior.pinId || !graph.hiddenNodes) return previous;
    if (!prior.pinId || prior.pinId === 'repository') {
      if (graph.nodes.some(node => node.id === id) ||
          graph.edges.some(edge => edge.id === id || edge.members.includes(id))) return previous;
    }
  }
  return { options, graph: projectGraph(options) };
}

export function projectGraph({
  snapshot,
  analysis = { groups: [], relationships: [] },
  idx,
  focus,
  mode = 'structural',
  includeExternal = false,
  neighborhoodId = '',
  overlay: evaluation = null,
  scopeOnly = false,
  overview = null,
  purpose = 'all',
  pinId = '',
  maxNodes = 34,
}) {
  const navigationContext = projectionContext(snapshot, analysis);
  const base = visibleLevel(snapshot, analysis, idx, focus, mode, navigationContext).filter(Boolean);
  const nodes = new Map(base.map((node) => [node.id, node]));
  const levelIds = new Set(nodes.keys());
  const fileToNode = new Map();
  for (const node of base)
    for (const fileId of node.fileIds ?? []) if (!fileToNode.has(fileId)) fileToNode.set(fileId, node.id);
  const boundaryKinds = new Set(['group', 'component', 'package', 'directory']);
  const physicalBoundaryKinds = new Set(['component', 'package', 'directory']);
  const focusFiles = new Set(fileIdsFor(focus, snapshot));
  const isFocusBoundaryEndpoint = (id) => {
    if (!boundaryKinds.has(focus.kind)) return false;
    if (id === focus.id) return true;
    if (!physicalBoundaryKinds.has(focus.kind) || !focusFiles.size) return false;
    const item = idx.getAny(id);
    if (
      !item ||
      !physicalBoundaryKinds.has(item.kind) ||
      item.record?.path !== focus.record?.path
    )
      return false;
    const candidateFiles = new Set(fileIdsFor(item, snapshot));
    return (
      candidateFiles.size === focusFiles.size &&
      [...candidateFiles].every((fileId) => focusFiles.has(fileId))
    );
  };
  const boundaryAliases = new Set(
    (analysis.relationships ?? [])
      .flatMap((relationship) => [relationship.sourceId, relationship.targetId])
      .filter(isFocusBoundaryEndpoint)
  );
  const boundaryAnchorId = boundaryAliases.size ? focus.id : null;
  if (boundaryAnchorId) {
    nodes.set(
      boundaryAnchorId,
      containerNode(focus, {
        boundaryAnchor: true,
        fileIds: [],
        subtitle: focus.kind === 'group' ? 'Whole semantic-group boundary' : 'Whole module boundary',
        displayPriority: 200,
      })
    );
    levelIds.add(boundaryAnchorId);
  }
  const records = [];
  const purposeCounts = {all:0};
  let hiddenExternal = 0;

  function contextForFile(fileId) {
    if (fileToNode.has(fileId)) return fileToNode.get(fileId);
    const file = idx.files.get(fileId);
    if (!file) return null;
    if (focus.kind === 'file') {
      const item = idx.get('file', fileId);
      if (!nodes.has(item.id)) nodes.set(item.id, containerNode(item, { contextOnly: true }));
      return item.id;
    }
    const component = idx.get('component', file.componentId);
    if (component && !nodes.has(component.id))
      nodes.set(component.id, containerNode(component, { contextOnly: true }));
    return component?.id ?? null;
  }

  if (focus.kind !== 'symbol') {
    for (const edge of snapshot.openingRoutes ?? snapshot.edges) {
      let source = edge.source ?? fileToNode.get(edge.sourceId);
      let target = edge.target ?? fileToNode.get(edge.targetId);
      if (!source && !target) continue;
      const count = edge.count ?? 1;
      const origin = edge.purpose ?? sourcePurpose(idx.files.get(edge.sourceId)?.path);
      purposeCounts.all += count;
      purposeCounts[origin] = (purposeCounts[origin] ?? 0) + count;
      if (!evaluation && purpose !== 'all' && origin !== purpose) continue;
      if (!source) source = contextForFile(edge.sourceId);
      if (!target && edge.targetId) target = contextForFile(edge.targetId);
      if (!target) {
        if (!includeExternal && edge.resolution !== 'unresolved') {
          hiddenExternal += count;
          continue;
        }
        const external = externalNode(edge, idx);
        if (!nodes.has(external.id)) nodes.set(external.id, external);
        else if (external.kind === 'external' || external.kind === 'unresolved') mergeExternalNode(nodes.get(external.id), edge);
        target = external.id;
      }
      records.push({
        source,
        target,
        type: extractedEdgeType(edge),
        purpose:origin,
        origin: 'extracted',
        members: edge.id ? [edge.id] : [],
        count,
        basis: 'extracted',
      });
    }
  }

  function visibleEndpoint(id) {
    if (boundaryAliases.has(id)) return boundaryAnchorId;
    if (levelIds.has(id)) return id;
    const item = idx.getAny(id);
    if (!item) return null;
    if (item.kind === 'symbol') {
      const visited = new Set([item.id]);
      let parentId = item.record.parentId;
      while (parentId && !visited.has(parentId)) {
        if (levelIds.has(parentId)) return parentId;
        visited.add(parentId);
        parentId = idx.get('symbol', parentId)?.record.parentId;
      }
    }
    if (focus.kind === 'symbol') return null;
    if (!item.record.fileIds) return fileToNode.get(endpointFile(id, idx));
    const owners = new Set(item.record.fileIds.map((fileId) => fileToNode.get(fileId)));
    return owners.size === 1 ? [...owners][0] : null;
  }
  let externalEndpoints;
  function endpointContext(id) {
    if (boundaryAliases.has(id)) return boundaryAnchorId;
    if (id.startsWith('external:')) {
      if (!includeExternal) {
        hiddenExternal++;
        return null;
      }
      // The aggregate represents the package. Keep the precise public
      // subpath on the individual investigated relationship.
      if (!externalEndpoints) {
        externalEndpoints = new Map();
        for (const edge of snapshot.edges) if (edge.resolution === 'external') {
          externalEndpoints.set('external:' + edge.specifier, edge);
          externalEndpoints.set('external:' + packageSpecifier(edge.specifier), edge);
        }
      }
      const reference = externalEndpoints.get(id);
      if (!reference) return null;
      const node = externalNode(reference, idx);
      if (!nodes.has(node.id)) nodes.set(node.id, node);
      return node.id;
    }
    const item = idx.getAny(id);
    if (focus.kind === 'symbol' && ['file', 'symbol'].includes(item?.kind)) {
      if (!nodes.has(id)) nodes.set(id, containerNode(item, { contextOnly: true }));
      return id;
    }
    if (item?.record.fileIds) {
      if (!nodes.has(id)) nodes.set(id, containerNode(item, { contextOnly: true }));
      return id;
    }
    return contextForFile(endpointFile(id, idx));
  }
  for (const relationship of analysis.relationships ?? []) {
    // A client-only expectation remains inspectable at its source. It cannot draw a provider edge.
    if (!relationship.targetId) continue;
    let source = visibleEndpoint(relationship.sourceId);
    let target = visibleEndpoint(relationship.targetId);
    if (!source && !target) continue;
    if (!source) source = endpointContext(relationship.sourceId);
    if (!target) target = endpointContext(relationship.targetId);
    if (!source || !target) continue;
    records.push({
      source,
      target,
      type: relationship.type,
      origin: 'agent',
      members: [relationship.id],
      count: 1,
      operation: relationship.operation,
      basis: relationship.basis,
      evidenceLabel: contractEvidenceLabel(relationship),
      stale: relationship.stale,
    });
  }

  let visibleRecords = records;
  for (const node of nodes.values()) {
    if (node.kind !== 'external' && node.kind !== 'unresolved') continue;
    const record = node.item.record;
    record.importerFileIds = [...new Set(record.references.map(edge => edge.sourceId).filter(Boolean))];
    if (node.kind === 'external' && record.references.length > 1)
      node.subtitle = node.item.subtitle = `External dependency · ${record.references.length} references`;
  }
  let otherAreaCount = 0;
  let otherAreaIds = [];
  if (overview && focus.kind === 'repository' && !evaluation && !neighborhoodId) {
    const main = mainAreaIds(base);
    otherAreaIds = base.filter(node => !main.has(node.id)).map(node => node.id);
    otherAreaCount = otherAreaIds.length;
    if (overview === 'main' && otherAreaCount) {
      const keep = new Set(main);
      visibleRecords = records.filter(({ source, target }) => {
        if (levelIds.has(source) && !main.has(source) || levelIds.has(target) && !main.has(target)) return false;
        if (!main.has(source) && !main.has(target)) return false;
        keep.add(source);
        keep.add(target);
        return true;
      });
      for (const id of nodes.keys()) if (!keep.has(id)) nodes.delete(id);
    }
  }
  let edges = aggregateEdges(visibleRecords);
  let hiddenInternal = 0;
  for (const record of visibleRecords) {
    if (!record.source || record.source !== record.target) continue;
    hiddenInternal += record.count;
    const node = nodes.get(record.source);
    if (!node) continue;
    node.internalReferenceCount = (node.internalReferenceCount ?? 0) + record.count;
    // Each structural edge or agent relationship contributes one unique member here.
    (node.internalReferenceIds ??= []).push(...record.members);
  }
  const overlay = makeOverlay(evaluation);
  for (const node of nodes.values()) applyOverlay(node, overlay);
  for (const node of nodes.values()) {
    const childSummary = node.boundaryAnchor
      ? { count: 0, label: '', breakdown: '' }
      : graphChildSummary(node.item, snapshot, analysis, idx, mode, navigationContext);
    node.childCount = childSummary.count;
    node.childLabel = childSummary.label;
    node.childBreakdown = childSummary.breakdown;
    node.opened = node.id === focus.id;
  }

  let scopeFilteredNodes = [];
  let scopeFilteredEdges = [];
  if (scopeOnly) {
    const keep = new Set(
      [...nodes.values()]
        .filter((node) => Object.keys(node.overlay?.counts ?? {}).length)
        .map((node) => node.id)
    );
    scopeFilteredNodes = [...nodes.values()]
      .filter((node) => !keep.has(node.id))
      .map((node) => omittedNode(node));
    for (const id of [...nodes.keys()]) if (!keep.has(id)) nodes.delete(id);
    scopeFilteredEdges = edges.filter((edge) => !keep.has(edge.source) || !keep.has(edge.target));
    edges = edges.filter((edge) => keep.has(edge.source) && keep.has(edge.target));
  }

  let neighborhood = null;
  let filteredNodes = [];
  let filteredEdges = [];
  if (neighborhoodId) {
    const selectedEdges = edges.filter(
      (edge) => edge.id === neighborhoodId || edge.members.includes(neighborhoodId)
    );
    let kind = 'edge';
    let seedIds = [...new Set(selectedEdges.flatMap((edge) => [edge.source, edge.target]))];
    if (!seedIds.length) {
      kind = 'node';
      let resolvedId = nodes.has(neighborhoodId) ? neighborhoodId : null;
      const item = idx.getAny(neighborhoodId);
      if (!resolvedId && item && !['edge', 'relationship'].includes(item.kind)) {
        const memberFiles = item.record?.fileIds ?? [endpointFile(item.id, idx)].filter(Boolean);
        const owners = new Set(memberFiles.map((fileId) => fileToNode.get(fileId)).filter(Boolean));
        if (owners.size === 1 && nodes.has([...owners][0])) resolvedId = [...owners][0];
      }
      seedIds = resolvedId ? [resolvedId] : [];
    }
    neighborhood = {
      requestedId: neighborhoodId,
      kind,
      seedIds,
      visibleNodeIds: [],
      unresolved: seedIds.length === 0,
    };
    if (seedIds.length) {
      const keep = new Set(seedIds);
      for (const edge of edges)
        if (seedIds.includes(edge.source) || seedIds.includes(edge.target)) {
          keep.add(edge.source);
          keep.add(edge.target);
        }
      neighborhood.visibleNodeIds = [...keep];
      filteredNodes = [...nodes.values()]
        .filter((node) => !keep.has(node.id))
        .map((node) => omittedNode(node));
      for (const id of [...nodes.keys()]) if (!keep.has(id)) nodes.delete(id);
      filteredEdges = edges.filter((edge) => !nodes.has(edge.source) || !nodes.has(edge.target));
      edges = edges.filter((edge) => nodes.has(edge.source) && nodes.has(edge.target));
    }
  }
  const filteredScopeNodes = filteredNodes.filter((node) => node.scopeFileIds.length);
  const filteredScopeFileIds = [...new Set(filteredScopeNodes.flatMap((node) => node.scopeFileIds))];

  const degree = new Map();
  for (const edge of edges) {
    degree.set(edge.source, (degree.get(edge.source) ?? 0) + edge.count);
    degree.set(edge.target, (degree.get(edge.target) ?? 0) + edge.count);
  }
  let omittedNodes = [];
  let omittedEdges = [];
  if (nodes.size > maxNodes) {
    const pinned = new Set([pinId]);
    if (pinId && !nodes.has(pinId)) {
      for (const edge of edges) {
        if (edge.id !== pinId && !edge.members.includes(pinId)) continue;
        pinned.add(edge.source);
        pinned.add(edge.target);
      }
    }
    const required = new Set([focus.id, ...(neighborhood?.seedIds ?? [])].filter(Boolean));
    const reservedBoundaryNodes = new Set();
    if (boundaryAnchorId) {
      reservedBoundaryNodes.add(boundaryAnchorId);
      for (const edge of edges)
        if (edge.source === boundaryAnchorId || edge.target === boundaryAnchorId) {
          required.add(edge.source);
          required.add(edge.target);
        }
      if (!scopeOnly && !neighborhoodId && maxNodes >= 3) {
        const child = base
          .filter((node) => nodes.has(node.id))
          .sort(
            (a, b) =>
              Number(Boolean(b.overlay?.scopeFileIds.length)) -
                Number(Boolean(a.overlay?.scopeFileIds.length)) ||
              (b.displayPriority ?? 0) - (a.displayPriority ?? 0) ||
              (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) ||
              a.title.localeCompare(b.title)
          )[0];
        if (child) {
          required.add(child.id);
          reservedBoundaryNodes.add(child.id);
        }
      }
    }
    const statePriority = [
      'violation',
      'unresolved',
      'new',
      'removed',
      'excluded',
      'finding-changed',
      'finding-removed',
      'finding-added',
      'included',
      'unevaluated',
      'context',
    ];
    const overlayRank = (node) => {
      if (!node.overlay?.scopeFileIds.length) return statePriority.length;
      const rank = statePriority.indexOf(node.overlay?.state);
      return rank === -1 ? statePriority.length : rank;
    };
    const ordered = [...nodes.values()].sort(
      (a, b) =>
        Number(pinned.has(b.id)) - Number(pinned.has(a.id)) ||
        Number(required.has(b.id)) - Number(required.has(a.id)) ||
        Number(reservedBoundaryNodes.has(b.id)) - Number(reservedBoundaryNodes.has(a.id)) ||
        Number(Boolean(b.overlay?.scopeFileIds.length)) - Number(Boolean(a.overlay?.scopeFileIds.length)) ||
        overlayRank(a) - overlayRank(b) ||
        Number(Boolean(a.contextOnly)) - Number(Boolean(b.contextOnly)) ||
        (b.displayPriority ?? 0) - (a.displayPriority ?? 0) ||
        (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) ||
        a.title.localeCompare(b.title)
    );
    const kept = new Set(ordered.slice(0, maxNodes).map((node) => node.id));
    omittedNodes = ordered.slice(maxNodes).map((node) => omittedNode(node, degree.get(node.id) ?? 0));
    for (const id of [...nodes.keys()]) if (!kept.has(id)) nodes.delete(id);
    omittedEdges = edges.filter((edge) => !kept.has(edge.source) || !kept.has(edge.target));
    edges = edges.filter((edge) => kept.has(edge.source) && kept.has(edge.target));
  }
  const omittedScopeNodes = omittedNodes.filter((node) => node.scopeFileIds.length);
  const omittedScopeFileIds = [...new Set(omittedScopeNodes.flatMap((node) => node.scopeFileIds))];
  const omittedBoundaryEdges = boundaryAnchorId
    ? omittedEdges.filter(
        (edge) => edge.source === boundaryAnchorId || edge.target === boundaryAnchorId
      )
    : [];
  const itemMap = new Map([...nodes.values()].map((node) => [node.id, node.item]));
  for (const node of [
    ...omittedNodes,
    ...filteredNodes,
    ...scopeFilteredNodes,
  ])
    if (node.item) itemMap.set(node.id, node.item);
  for (const edge of [...edges, ...omittedBoundaryEdges]) {
    const members = edge.members.map(id => idx.getAny(id)?.record).filter(Boolean);
    edge.verb = dependencyVerb(members[0] ?? edge);
    if (members.length) edge.bindingLabel = dependencyBundleLabel(members, edge);
    const relationship =
      edge.origin === 'agent' && edge.members.length === 1 ? idx.get('relationship', edge.members[0]) : null;
    const exactSource = relationship && idx.getAny(relationship.record.sourceId);
    const exactTarget = relationship && idx.getAny(relationship.record.targetId);
    edge.sourceLabel = endpointLabel(itemMap.get(edge.source), exactSource);
    edge.targetLabel = endpointLabel(itemMap.get(edge.target), exactTarget);
    if (relationship?.record.type === 'call' && exactTarget?.kind === 'symbol')
      edge.callName = exactTarget.record.qualifiedName || exactTarget.title;
    itemMap.set(
      edge.id,
      relationship ?? {
        id: edge.id,
        kind: 'connection',
        title: edge.operation || words(edge.type),
        subtitle: `${edge.count} ${edge.count === 1 ? 'reference' : 'references'}`,
        icon: 'arrow-right-left',
        color: edge.origin === 'agent' ? 'teal' : 'violet',
        record: edge,
      }
    );
  }
  return {
    nodes: [...nodes.values()],
    edges,
    items: itemMap,
    hiddenNodes: omittedNodes.length,
    hiddenEdges: omittedEdges.length,
    hiddenExternal,
    purposeCounts,
    hiddenInternal,
    omittedNodes,
    omittedEdges,
    otherAreaCount,
    otherAreaIds,
    omittedBoundaryEdges,
    omittedScopeNodes,
    omittedScopeFileIds,
    filteredNodes,
    filteredEdges,
    filteredScopeNodes,
    filteredScopeFileIds,
    scopeFilteredNodes,
    scopeFilteredEdges,
    neighborhood,
    boundaryAnchorId,
    scopeOnly,
    maxNodes,
  };
}

function stronglyConnected(nodes, edges) {
  const adjacency = new Map(nodes.map((node) => [node.id, []]));
  edges.forEach((edge) => adjacency.get(edge.source)?.push(edge.target));
  let cursor = 0;
  const stack = [];
  const onStack = new Set();
  const index = new Map();
  const low = new Map();
  const components = [];
  function visit(id) {
    index.set(id, cursor);
    low.set(id, cursor);
    cursor += 1;
    stack.push(id);
    onStack.add(id);
    for (const target of adjacency.get(id) ?? []) {
      if (!index.has(target)) {
        visit(target);
        low.set(id, Math.min(low.get(id), low.get(target)));
      } else if (onStack.has(target)) low.set(id, Math.min(low.get(id), index.get(target)));
    }
    if (low.get(id) === index.get(id)) {
      const component = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        component.push(member);
      } while (member !== id);
      components.push(component);
    }
  }
  nodes.forEach((node) => {
    if (!index.has(node.id)) visit(node.id);
  });
  return components;
}

export function layoutDirectedGraph(model) {
  const components = stronglyConnected(model.nodes, model.edges);
  const componentByNode = new Map();
  components.forEach((members, i) => members.forEach((id) => componentByNode.set(id, i)));
  const incoming = components.map(() => new Set());
  const outgoing = components.map(() => new Set());
  for (const edge of model.edges) {
    const a = componentByNode.get(edge.source);
    const b = componentByNode.get(edge.target);
    if (a !== b) {
      outgoing[a].add(b);
      incoming[b].add(a);
    }
  }
  const rank = components.map(() => 0);
  const pending = incoming.map((set) => set.size);
  const queue = [];
  pending.forEach((count, i) => {
    if (!count) queue.push(i);
  });
  while (queue.length) {
    const current = queue.shift();
    for (const next of outgoing[current]) {
      rank[next] = Math.max(rank[next], rank[current] + 1);
      pending[next] -= 1;
      if (!pending[next]) queue.push(next);
    }
  }
  const rankByNode = new Map();
  components.forEach((members, i) => members.forEach((id) => rankByNode.set(id, rank[i])));
  const layers = new Map();
  for (const node of model.nodes) {
    const layer = rankByNode.get(node.id) ?? 0;
    const list = layers.get(layer) ?? [];
    list.push(node);
    layers.set(layer, list);
  }
  const cardWidth = 196;
  const cardHeight = 98;
  const colGap = 80;
  const laneGap = 26;
  const rowGap = 30;
  const margin = 38;
  const maxRowsPerLane = 8;
  const targetLayerAspect = 1.85;
  const orderedLayers = [...layers].sort((a, b) => a[0] - b[0]);
  const metrics = new Map();
  let maxRows = 1;
  for (const [layer, list] of orderedLayers) {
    list.sort((a, b) => a.title.localeCompare(b.title));
    const rows = Math.max(
      1,
      Math.min(maxRowsPerLane, Math.ceil(Math.sqrt(list.length / targetLayerAspect)))
    );
    const laneCount = Math.max(1, Math.ceil(list.length / rows));
    maxRows = Math.max(maxRows, rows);
    metrics.set(layer, {
      laneCount,
      rows,
      width: laneCount * cardWidth + (laneCount - 1) * laneGap,
    });
  }
  const positions = new Map();
  let cursorX = margin;
  for (const [layer, list] of orderedLayers) {
    const metric = metrics.get(layer);
    list.forEach((node, i) => {
      const lane = Math.floor(i / metric.rows);
      const row = i % metric.rows;
      const laneLength = Math.min(metric.rows, list.length - lane * metric.rows);
      const offset = ((maxRows - laneLength) * (cardHeight + rowGap)) / 2;
      positions.set(node.id, {
        x: cursorX + lane * (cardWidth + laneGap),
        y: margin + offset + row * (cardHeight + rowGap),
        width: cardWidth,
        height: cardHeight,
      });
    });
    cursorX += metric.width + colGap;
  }
  return {
    positions,
    width: Math.max(620, cursorX - colGap + margin),
    height: Math.max(360, margin * 2 + maxRows * cardHeight + (maxRows - 1) * rowGap),
    cardWidth,
    cardHeight,
  };
}

export function fitGraphTransform(layout, viewport, { padding = 32, maxScale = 1.15 } = {}) {
  const width = Math.max(1, Number(viewport?.width) || 1);
  const height = Math.max(1, Number(viewport?.height) || 1);
  const availableWidth = Math.max(1, width - padding);
  const availableHeight = Math.max(1, height - padding);
  const bounds = layout.bounds ?? {
    minX: 0,
    minY: 0,
    maxX: layout.width,
    maxY: layout.height,
    width: layout.width,
    height: layout.height,
  };
  const scale = Math.max(
    0.001,
    Math.min(maxScale, availableWidth / bounds.width, availableHeight / bounds.height)
  );
  return {
    x: (width - bounds.width * scale) / 2 - bounds.minX * scale,
    y: (height - bounds.height * scale) / 2 - bounds.minY * scale,
    scale,
    fitted: true,
  };
}

export function initialGraphTransform(
  layout,
  viewport,
  { padding = 32, maxScale = 1.15, readableScale = 0.9 } = {}
) {
  const fitted = fitGraphTransform(layout, viewport, { padding, maxScale });
  if (fitted.scale >= readableScale) return { ...fitted, clipped: false };
  const width = Math.max(1, Number(viewport?.width) || 1);
  const height = Math.max(1, Number(viewport?.height) || 1);
  const bounds = layout.bounds ?? {
    minX: 0,
    minY: 0,
    width: layout.width,
    height: layout.height,
  };
  const inset = padding / 2;
  const renderedHeight = bounds.height * readableScale;
  return {
    x: inset - bounds.minX * readableScale,
    y: (renderedHeight <= height - padding ? (height - renderedHeight) / 2 : inset) -
      bounds.minY * readableScale,
    scale: readableScale,
    fitted: false,
    clipped: true,
  };
}

function parallelLanes(edges) {
  const groups = new Map();
  for (const edge of edges) {
    const key = `${edge.source}\u0000${edge.target}`;
    const list = groups.get(key) ?? [];
    list.push(edge);
    groups.set(key, list);
  }
  const lanes = new Map();
  for (const list of groups.values()) {
    list.sort(
      (a, b) =>
        String(a.origin).localeCompare(String(b.origin)) ||
        String(a.operation ?? a.type).localeCompare(String(b.operation ?? b.type)) ||
        String(a.id).localeCompare(String(b.id))
    );
    list.forEach((edge, index) =>
      lanes.set(edge.id, {
        count: list.length,
        index,
        slot: index - (list.length - 1) / 2,
      })
    );
  }
  return lanes;
}

export function edgeDisplayLabel(edge) {
  const type = words(edge.type);
  const qualifiers = [edge.purposeLabel, edge.evidenceLabel, edge.mixedBasis ? 'mixed basis' : '', edge.mixedStale ? 'mixed freshness' : ''].filter(
    Boolean
  );
  let label;
  if (edge.origin === 'agent') {
    if (edge.mixedOperation) label = `${edge.operations?.length ?? edge.count} operations · ${type}`;
    else if (edge.operation) label = `${edge.operation} · ${type}`;
    else label = edge.count > 1 ? `${edge.count} ${type} relationships` : type;
  } else {
    label = edge.bindingLabel && edge.bindingLabel.toLowerCase() !== type.toLowerCase()
      ? `${edge.bindingLabel} · ${type}`
      : edge.count > 1 ? `${edge.count} ${type.toLowerCase()} references` : type;
  }
  return qualifiers.length ? `${label} · ${qualifiers.join(' · ')}` : label;
}

function edgeAccessibleLabel(edge, model, displayLabel) {
  const source = edge.sourceLabel ?? model.items.get(edge.source)?.title ?? edge.source;
  const target = edge.targetLabel ?? model.items.get(edge.target)?.title ?? edge.target;
  const origin = edge.origin === 'agent' ? 'Agent relationship' : 'Extracted dependency';
  const details = [
    `${origin}: ${source} to ${target}`,
    displayLabel,
    edge.mixedBasis ? `Mixed basis: ${(edge.bases ?? []).join(', ')}` : '',
    edge.mixedStale
      ? `${edge.staleCount ?? 0} stale and ${edge.currentCount ?? 0} current records`
      : edge.stale
        ? 'Needs refresh'
        : '',
  ].filter(Boolean);
  return details.join('. ');
}

/** Keep the canvas scannable. The connection list and inspector retain the full operation names. */
export function edgeCanvasLabel(edge) {
  const type = String(edge.type ?? '').toLowerCase();
  if (edge.callName && edge.callName.length <= 24) return 'calls ' + edge.callName;
  let verb;
  if (type === 'api' || type === 'api request') verb = 'requests';
  else if (type === 'call' || type === 'function call') verb = 'calls';
  else if (type === 'event') verb = 'emits';
  else if (type === 'data-access') verb = 'accesses';
  else if (type === 'child process entry') verb = 'launches child process';
  else if (type === 'worker entry') verb = 'launches worker';
  else if (type.includes('dynamic import')) verb = 'loads dynamically';
  else if (type.includes('type') || type.includes('erased')) verb = 'uses types';
  else if (type.includes('re-export')) verb = 're-exports';
  else if (type.includes('require')) verb = 'requires';
  else if (type.includes('import')) verb = 'imports';
  else verb = 'depends on';
  return `${verb} · ${Number(edge.count) || 1}${edge.purposeLabel ? ' · ' + (edge.purposeCounts.application ? 'mixed' : edge.purposeLabel) : ''}`;
}

function overlaps(left, right, padding = 3) {
  return left.left < right.right + padding && left.right + padding > right.left &&
    left.top < right.bottom + padding && left.bottom + padding > right.top;
}

function graphFocus(model, selectedId) {
  if (!selectedId) return { active: false, edgeIds: new Set(), nodeIds: new Set() };
  const selectedEdge = model.edges.find(
    (edge) => edge.id === selectedId || edge.members?.includes(selectedId)
  );
  if (selectedEdge) {
    return {
      active: true,
      edgeIds: new Set([selectedEdge.id]),
      nodeIds: new Set([selectedEdge.source, selectedEdge.target]),
    };
  }
  if (!model.nodes.some((node) => node.id === selectedId))
    return { active: false, edgeIds: new Set(), nodeIds: new Set() };
  const edges = model.edges.filter(
    (edge) => edge.source === selectedId || edge.target === selectedId
  );
  return {
    active: true,
    edgeIds: new Set(edges.map((edge) => edge.id)),
    nodeIds: new Set([selectedId, ...edges.flatMap((edge) => [edge.source, edge.target])]),
  };
}

function selectionNodeIds(model, selectionId) {
  if (!selectionId) return [];
  const selectedEdge = model.edges.find(
    (edge) => edge.id === selectionId || edge.members?.includes(selectionId)
  );
  if (selectedEdge) return [selectedEdge.source, selectedEdge.target];
  return model.nodes.some((node) => node.id === selectionId) ? [selectionId] : [];
}

/** Build deterministic SVG routes separately from DOM mounting so renderer behavior is testable. */
export function edgeRenderRecords(model, layout) {
  const lanes = parallelLanes(model.edges);
  const records = model.edges.flatMap((edge) => {
    const source = layout.positions.get(edge.source);
    const target = layout.positions.get(edge.target);
    if (!source || !target) return [];
    const lane = lanes.get(edge.id) ?? { count: 1, index: 0, slot: 0 };
    const parallelOffset = lane.slot * 24;
    let start = { x: source.x + source.width, y: source.y + source.height / 2 };
    let end = { x: target.x, y: target.y + target.height / 2 };
    let labelPoint;
    let textAnchor = 'middle';
    let path;
    let routePoints;
    if (source.x === target.x) {
      const gutter = source.x + source.width + 34 + lane.index * 14;
      path = `M${start.x},${start.y} C${gutter},${start.y} ${gutter},${end.y} ${start.x},${end.y}`;
      labelPoint = { x: gutter + 4, y: (start.y + end.y) / 2 - 4 };
      textAnchor = 'start';
      routePoints = [start, end, { x: gutter, y: start.y }, { x: gutter, y: end.y }];
    } else if (target.x < source.x) {
      start = { x: source.x + source.width / 2, y: source.y };
      end = { x: target.x + target.width / 2, y: target.y };
      const gutter = Math.min(source.y, target.y) - 24 - lane.index * 14;
      path = `M${start.x},${start.y} C${start.x},${gutter} ${end.x},${gutter} ${end.x},${end.y}`;
      labelPoint = { x: (start.x + end.x) / 2, y: gutter - 5 };
      routePoints = [start, end, { x: start.x, y: gutter }, { x: end.x, y: gutter }];
    } else {
      path = edgePath(start, end, { offset: parallelOffset });
      labelPoint = edgeLabelPoint(start, end, parallelOffset);
      const middle = (start.x + end.x) / 2;
      routePoints = [
        start,
        end,
        { x: middle, y: start.y + parallelOffset },
        { x: middle, y: end.y + parallelOffset },
      ];
    }
    const label = edgeDisplayLabel(edge);
    const visualLabel = edgeCanvasLabel(edge);
    const labelWidth = Math.max(24, visualLabel.length * 7);
    const labelMinX = textAnchor === 'start' ? labelPoint.x : labelPoint.x - labelWidth / 2;
    const labelMaxX = textAnchor === 'start' ? labelPoint.x + labelWidth : labelPoint.x + labelWidth / 2;
    const xs = routePoints.map((point) => point.x);
    const ys = routePoints.map((point) => point.y);
    const bounds = {
      minX: Math.min(...xs, labelMinX),
      minY: Math.min(...ys, labelPoint.y - 18),
      maxX: Math.max(...xs, labelMaxX),
      maxY: Math.max(...ys, labelPoint.y + 6),
    };
    return [
      {
        edge,
        path,
        label,
        visualLabel,
        ariaLabel: edgeAccessibleLabel(edge, model, label),
        labelX: labelPoint.x,
        labelY: labelPoint.y - 7,
        textAnchor,
        parallelCount: lane.count,
        parallelSlot: lane.slot,
        bounds,
      },
    ];
  });
  const nodes = [...layout.positions.values()].map(position => ({
    left: position.x,
    top: position.y,
    right: position.x + position.width,
    bottom: position.y + position.height,
  }));
  const shown = [];
  for (const record of records) {
    const width = Math.max(24, record.visualLabel.length * 7);
    const box = {
      left: record.textAnchor === 'start' ? record.labelX : record.labelX - width / 2,
      right: record.textAnchor === 'start' ? record.labelX + width : record.labelX + width / 2,
      top: record.labelY - 13,
      bottom: record.labelY + 3,
    };
    record.labelCollision = nodes.some(node => overlaps(box, node)) || shown.some(other => overlaps(box, other));
    if (!record.labelCollision) shown.push(box);
  }
  return records;
}

export function graphRenderBounds(layout, edgeRecords, padding = 10) {
  const minX = Math.min(0, ...edgeRecords.map((record) => record.bounds.minX)) - padding;
  const minY = Math.min(0, ...edgeRecords.map((record) => record.bounds.minY)) - padding;
  const maxX = Math.max(layout.width, ...edgeRecords.map((record) => record.bounds.maxX)) + padding;
  const maxY = Math.max(layout.height, ...edgeRecords.map((record) => record.bounds.maxY)) + padding;
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

export function graphTextSummary(model) {
  const presentations = nodePresentations(model);
  return {
    nodes: model.nodes.map((node) => ({
      id: node.id,
      title: presentations.get(node.id).title,
      subtitle: node.contextOnly
        ? [presentations.get(node.id).subtitle, 'dependency context'].filter(Boolean).join(' · ')
        : presentations.get(node.id).subtitle,
    })),
    connections: model.edges.map((edge) => ({
      id: edge.id,
      source: edge.sourceLabel ?? model.items.get(edge.source)?.title ?? edge.source,
      target: edge.targetLabel ?? model.items.get(edge.target)?.title ?? edge.target,
      label: edgeDisplayLabel(edge),
      origin: edge.origin,
    })),
  };
}

function nodeClass(node, selectedId, focus) {
  const states = Object.keys(node.overlay?.counts ?? {});
  return [
    'arch-node',
    node.contextOnly ? 'context-only' : '',
    node.boundaryAnchor ? 'boundary-anchor' : '',
    node.partial ? 'partial-membership' : '',
    node.id === selectedId ? 'selected' : '',
    focus.active && focus.nodeIds.has(node.id) ? 'focus-related' : '',
    focus.active && !focus.nodeIds.has(node.id) ? 'focus-muted' : '',
    node.overlay?.state ? `rule-primary-${node.overlay.state}` : '',
    ...states.map((state) => `rule-${state}`),
  ]
    .filter(Boolean)
    .join(' ');
}

function nodePresentations(model) {
  const packageBasenames = new Map();
  for (const node of model.nodes) {
    if (node.kind !== 'package') continue;
    const basename = node.title.split('/').at(-1);
    packageBasenames.set(basename, (packageBasenames.get(basename) ?? 0) + 1);
  }
  return new Map(
    model.nodes.map((node) => {
      const roleTitle = node.item?.role?.title?.trim();
      const basename = node.kind === 'package' ? node.title.split('/').at(-1) : '';
      const shortPackage = basename && packageBasenames.get(basename) === 1 ? basename : node.title;
      const symbolRole = node.kind === 'symbol' && roleTitle;
      const title = symbolRole ? roleTitle : node.kind === 'package' ? shortPackage : node.title;
      const subtitle = symbolRole
        ? node.title
        : roleTitle && roleTitle !== node.title
          ? roleTitle
          : node.subtitle;
      return [node.id, { title, subtitle, fullTitle: node.title, roleTitle }];
    })
  );
}

export function mountArchitectureGraph(host, model, options = {}) {
  const {
    selectedId = '',
    transform = null,
    onTransform = () => {},
    interactive = true,
    navigable = interactive,
    showTextSummary = !interactive,
  } = options;
  const layout = layoutDirectedGraph(model);
  const focus = graphFocus(model, selectedId);
  const presentations = nodePresentations(model);
  const edgeRecords = edgeRenderRecords(model, layout);
  const renderLayout = {
    ...layout,
    bounds: graphRenderBounds(layout, edgeRecords),
  };
  const edges = edgeRecords
    .map(({ edge, path, label, visualLabel, ariaLabel, labelX, labelY, textAnchor, parallelCount, labelCollision }) => {
      const classes = [
        'arch-edge',
        `edge-${edge.origin}`,
        edge.id === selectedId || edge.members?.includes(selectedId) ? 'selected' : '',
        focus.active && focus.edgeIds.has(edge.id) ? 'focus-related' : '',
        focus.active && !focus.edgeIds.has(edge.id) ? 'focus-muted' : '',
        edge.stale ? 'stale' : '',
        edge.mixedSemantics || edge.mixedOperation || edge.mixedBasis || edge.mixedStale ? 'mixed' : '',
        parallelCount > 1 ? 'parallel' : '',
        edge.type.replaceAll(' ', '-'),
      ]
        .filter(Boolean)
        .join(' ');
      return `<g class="${classes}" role="img" aria-label="${esc(ariaLabel)}"><title>${esc(ariaLabel)}</title><path class="edge-line" d="${path}" marker-end="url(#arrow-${edge.origin})"></path>${interactive ? `<path class="edge-hit" d="${path}" ${action('select-graph', edge.id, 'connection')}></path>` : ''}<text class="edge-label${labelCollision ? ' collision-hidden' : ''}" x="${labelX}" y="${labelY}" style="text-anchor:${textAnchor}"><title>${esc(label)}</title>${esc(visualLabel)}</text></g>`;
    })
    .join('');
  const nodes = model.nodes
    .map((node) => {
      const pos = layout.positions.get(node.id);
      const presentation = presentations.get(node.id);
      const primaryAction = graphNodeAction(node, interactive);
      const canOpen = primaryAction === 'drill-graph';
      const coverage = node.overlay?.coverage
        ? `<span class="coverage">${esc(node.overlay.coverage)} governed</span>`
        : '';
      const markerNames = {
        violation: ['violations', 'viol'],
        unresolved: ['unresolved', '?'],
        new: ['newly included', '+'],
        removed: ['removed', '−'],
        'finding-removed': ['draft-cleared findings', 'cleared'],
        'finding-added': ['new draft findings', 'new finding'],
        'finding-changed': ['changed findings', 'changed'],
        excluded: ['excluded', 'excl'],
        unevaluated: ['unevaluated', 'eval?'],
        included: ['included', 'in'],
        context: ['dependency context', 'ctx'],
      };
      const markers = Object.entries(node.overlay?.counts ?? {})
        .filter(([, count]) => count)
        .map(
          ([state, count]) =>
            `<span class="rule-marker ${state}" title="${esc(`${count} ${markerNames[state][0]}`)}"><b>${count}</b> ${markerNames[state][1]}</span>`
        )
        .join('');
      const breakdown = Object.entries(node.overlay?.counts ?? {})
        .filter(([, count]) => count)
        .map(([state, count]) => `${count} ${markerNames[state][0]}`)
        .join(', ');
      const displayedSubtitle = node.contextOnly
        ? [presentation.subtitle, 'dependency context'].filter(Boolean).join(' · ')
        : presentation.subtitle;
      const childDescription = node.childBreakdown || node.childLabel;
      const description = [
        presentation.roleTitle !== presentation.fullTitle ? presentation.roleTitle : '',
        displayedSubtitle !== childDescription ? displayedSubtitle : '',
        breakdown,
      ]
        .filter(Boolean)
        .filter((value, index, values) => values.indexOf(value) === index)
        .join('. ');
      const title = [presentation.fullTitle, presentation.roleTitle]
        .filter(Boolean)
        .filter((value, index, values) => values.indexOf(value) === index)
        .join(' · ');
      const membership = node.partial
        ? '<span class="membership-note" title="Some files are grouped elsewhere at this level">Some files elsewhere</span>'
        : '';
      const childText = node.childLabel && node.childLabel !== displayedSubtitle
        ? `<small class="node-child-count" title="${esc(node.childBreakdown || node.childLabel)}">${esc(node.childLabel)}</small>`
        : '';
      const primaryLabel = canOpen
        ? [`Open ${presentation.fullTitle}`, childDescription, description].filter(Boolean).join('. ')
        : [`Inspect ${presentation.fullTitle}`, description].filter(Boolean).join('. ');
      const primaryTitle = canOpen
        ? [`Open ${title}`, node.childBreakdown].filter(Boolean).join(' · ')
        : title;
      const details = canOpen
        ? `<button type="button" class="node-details" aria-label="Inspect details for ${esc(presentation.fullTitle)}" title="Inspect details" ${action('inspect-graph', node.id, node.kind)}>Details</button>`
        : '';
      const footer = [childText, membership, markers ? `<span class="rule-markers" aria-hidden="true">${markers}</span>` : '', details]
        .filter(Boolean)
        .join('');
      return `<article class="${nodeClass(node, selectedId, focus)}${canOpen ? ' can-open' : ''}${footer ? ' has-footer' : ''}" style="left:${pos.x}px;top:${pos.y}px;width:${pos.width}px;height:${pos.height}px" data-node-id="${esc(node.id)}"${breakdown ? ` title="${esc(breakdown)}"` : ''}><button type="button" class="node-select" aria-label="${esc(primaryLabel)}" title="${esc(primaryTitle)}" ${interactive ? action(primaryAction, node.id, node.kind) : 'disabled'}><span class="tile ${node.color}">${icon(node.icon, 18)}</span><span class="node-copy"><strong>${esc(presentation.title)}</strong><small>${esc(displayedSubtitle)}</small></span></button>${footer ? `<div class="node-footer">${footer}</div>` : ''}${coverage}</article>`;
    })
    .join('');
  const summary = graphTextSummary(model);
  const omittedScopeCount = Array.isArray(model.omittedScopeNodes)
    ? model.omittedScopeNodes.length
    : Number(model.omittedScopeNodes) || 0;
  const omittedNodeCount = Array.isArray(model.omittedNodes)
    ? model.omittedNodes.length
    : Number(model.omittedNodes) || 0;
  const omitted = [
    omittedScopeCount ? `${omittedScopeCount} scoped areas omitted` : '',
    omittedNodeCount ? `${omittedNodeCount} total areas omitted` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const localTools =
    navigable && !interactive
      ? `<div class="graph-local-tools"><span>${esc(omitted || 'Drag to pan · scroll to zoom')}</span><button type="button" data-graph-control="zoom-out" aria-label="Zoom out">${icon('minus', 14)}</button><button type="button" data-graph-control="fit">Fit</button><button type="button" data-graph-control="zoom-in" aria-label="Zoom in">${icon('plus', 14)}</button><button type="button" data-graph-control="expand" aria-label="Expand graph preview">${icon('maximize-2', 14)}<span>Expand</span></button></div>`
      : '';
  const textSummary = showTextSummary
    ? `<details class="graph-text-summary"><summary>Text view · ${summary.nodes.length} nodes · ${summary.connections.length} connections</summary><div>${omitted ? `<p>${esc(omitted)}</p>` : ''}<h5>Nodes</h5><ul>${summary.nodes.map((node) => `<li>${esc(node.title)}${node.subtitle ? ` · ${esc(node.subtitle)}` : ''}</li>`).join('') || '<li>None</li>'}</ul><h5>Directed connections</h5><ul>${summary.connections.map((connection) => `<li>${esc(connection.source)} → ${esc(connection.target)} · ${esc(connection.label)}</li>`).join('') || '<li>None</li>'}</ul></div></details>`
    : '';
  const omittedNodeTitle = new Map((model.omittedNodes ?? []).map((node) => [node.id, node.title]));
  const boundaryOverflow =
    interactive && model.omittedBoundaryEdges?.length
      ? `<details class="graph-text-summary graph-boundary-summary"><summary>${model.omittedBoundaryEdges.length} whole-module boundary ${model.omittedBoundaryEdges.length === 1 ? 'connection' : 'connections'} beyond the display limit</summary><div><h5>Boundary connections</h5><ul>${model.omittedBoundaryEdges
          .map((edge) => {
            const source = model.items.get(edge.source)?.title ?? omittedNodeTitle.get(edge.source) ?? edge.source;
            const target = model.items.get(edge.target)?.title ?? omittedNodeTitle.get(edge.target) ?? edge.target;
            return `<li><button type="button" ${action('select-graph', edge.id, 'connection')} aria-label="Inspect ${esc(`${source} to ${target}: ${edgeDisplayLabel(edge)}`)}">${esc(source)} → ${esc(target)} · ${esc(edgeDisplayLabel(edge))}</button></li>`;
          })
          .join('')}</ul></div></details>`
      : '';
  const densityClass = model.edges.length > 12 ? 'dense' : '';
  const focusStatus = focus.active
    ? `<span class="graph-focus-status">${icon('focus', 12)} ${focus.edgeIds.size} connected ${focus.edgeIds.size === 1 ? 'relationship' : 'relationships'}</span>`
    : '';
  const graphStatus = interactive
    ? `<div class="graph-canvas-status" aria-hidden="true"><span data-graph-count>${summary.nodes.length} nodes</span><span>${summary.connections.length} connections</span>${focusStatus}<span class="graph-readable-hint" hidden>Pan to explore · Fit shows all</span></div>`
    : '';
  host.innerHTML = `${localTools}<div class="graph-viewport ${interactive ? '' : 'preview'} ${navigable ? 'navigable' : ''} ${densityClass}" ${navigable ? 'tabindex="0"' : ''} aria-label="Directed architecture graph. ${summary.nodes.length} nodes and ${summary.connections.length} connections. Drag to pan, use the mouse wheel or plus and minus keys to zoom, and press Home to fit."><div class="graph-stage" style="width:${layout.width}px;height:${layout.height}px"><svg width="${layout.width}" height="${layout.height}" role="img" aria-label="Directed dependencies"><defs><marker id="arrow-extracted" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z"></path></marker><marker id="arrow-agent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z"></path></marker></defs>${edges}</svg>${nodes}</div>${graphStatus}${boundaryOverflow}${textSummary}</div>`;
  const viewport = host.querySelector('.graph-viewport');
  const stage = host.querySelector('.graph-stage');
  const readableHint = host.querySelector('.graph-readable-hint');
  const nodeCount = interactive && host.querySelector('[data-graph-count]');
  const state = {
    x: Number(transform?.x) || 0,
    y: Number(transform?.y) || 0,
    scale: Number(transform?.scale) || 1,
    fitted: transform?.fitted === true,
  };
  const apply = () => {
    stage.style.transform = `translate(${state.x}px,${state.y}px) scale(${state.scale})`;
    const box = viewportBox();
    const bounds = renderLayout.bounds;
    const clipped =
      state.x + bounds.minX * state.scale < -1 ||
      state.y + bounds.minY * state.scale < -1 ||
      state.x + bounds.maxX * state.scale > box.width + 1 ||
      state.y + bounds.maxY * state.scale > box.height + 1;
    if (nodeCount) {
      const total = renderLayout.positions.size;
      let visible = 0;
      for (const p of renderLayout.positions.values()) {
        if (state.x + p.x * state.scale >= 0 && state.y + p.y * state.scale >= 0 &&
            state.x + (p.x + p.width) * state.scale <= box.width &&
            state.y + (p.y + p.height) * state.scale <= box.height) visible++;
      }
      const count = visible === total ? total + ' nodes' : visible + ' of ' + total + ' in view';
      if (nodeCount.textContent !== count) nodeCount.textContent = count;
    }
    if (clipped) readableHint?.removeAttribute?.('hidden');
    else readableHint?.setAttribute?.('hidden', '');
    onTransform({ ...state });
  };
  const viewportBox = () => {
    const box = viewport.getBoundingClientRect();
    return {
      width: box.width || viewport.clientWidth || renderLayout.width,
      height: box.height || viewport.clientHeight || renderLayout.height,
      left: box.left || 0,
      top: box.top || 0,
    };
  };
  const fit = () => {
    Object.assign(state, fitGraphTransform(renderLayout, viewportBox()));
    apply();
  };
  const readableStart = () => {
    const next = initialGraphTransform(renderLayout, viewportBox(), model.nodes.length <= 3
      ? { padding: 16 } : {});
    Object.assign(state, next);
    apply();
  };
  const zoom = (delta, origin = null) => {
    const box = viewportBox();
    const point = origin ?? { x: box.width / 2, y: box.height / 2 };
    const nextScale = Math.max(0.001, Math.min(2.5, state.scale * delta));
    const ratio = nextScale / state.scale;
    state.x = point.x - (point.x - state.x) * ratio;
    state.y = point.y - (point.y - state.y) * ratio;
    state.scale = nextScale;
    state.fitted = false;
    apply();
  };
  const pan = (dx, dy) => {
    state.x += dx;
    state.y += dy;
    state.fitted = false;
    apply();
  };
  const revealSelection = (
    selectionId = selectedId,
    { padding = 28, readableScale = 0.9, force = false } = {}
  ) => {
    const positions = selectionNodeIds(model, selectionId)
      .map((id) => ({ id, position: renderLayout.positions.get(id) }))
      .filter(({ position }) => position);
    if (!positions.length) return false;
    const box = viewportBox();
    // Notices and navigation may put the lower part of the map below the fold.
    // Center on the visible portion when there is room for a legible node.
    const onScreen = globalThis.innerHeight - Math.max(0, box.top);
    if (box.top >= 0 && onScreen >= 160 && onScreen < box.height) box.height = onScreen;
    const inset = Math.max(0, padding / 2);
    const transformed = ({ position }) => ({
      left: state.x + position.x * state.scale,
      top: state.y + position.y * state.scale,
      right: state.x + (position.x + position.width) * state.scale,
      bottom: state.y + (position.y + position.height) * state.scale,
    });
    const visible = positions.every((entry) => {
      const rect = transformed(entry);
      return (
        rect.left >= inset &&
        rect.top >= inset &&
        rect.right <= box.width - inset &&
        rect.bottom <= box.height - inset
      );
    });
    if (visible && !force) return false;

    let scale = Math.max(state.scale, readableScale);
    const targetBounds = (entries) => ({
      minX: Math.min(...entries.map(({ position }) => position.x)),
      minY: Math.min(...entries.map(({ position }) => position.y)),
      maxX: Math.max(...entries.map(({ position }) => position.x + position.width)),
      maxY: Math.max(...entries.map(({ position }) => position.y + position.height)),
    });
    let targets = positions;
    let bounds = targetBounds(targets);
    const availableWidth = Math.max(1, box.width - padding);
    const availableHeight = Math.max(1, box.height - padding);
    // Fit this route first. For very distant endpoints retain a legible node
    // and the existing pan, Fit and Neighbors controls.
    const fitScale = Math.min(
      availableWidth / (bounds.maxX - bounds.minX),
      availableHeight / (bounds.maxY - bounds.minY)
    );
    if (fitScale >= 0.55) scale = Math.min(scale, fitScale);
    else if (targets.length > 1) {
      const graphCenter = {
        x: (box.width / 2 - state.x) / state.scale,
        y: (box.height / 2 - state.y) / state.scale,
      };
      targets = [
        [...targets].sort((a, b) => {
          const center = ({ position }) => ({
            x: position.x + position.width / 2,
            y: position.y + position.height / 2,
          });
          const ac = center(a);
          const bc = center(b);
          return (
            Math.hypot(ac.x - graphCenter.x, ac.y - graphCenter.y) -
            Math.hypot(bc.x - graphCenter.x, bc.y - graphCenter.y)
          );
        })[0],
      ];
      bounds = targetBounds(targets);
    }
    state.scale = scale;
    state.x = box.width / 2 - ((bounds.minX + bounds.maxX) / 2) * scale;
    state.y = box.height / 2 - ((bounds.minY + bounds.maxY) / 2) * scale;
    state.fitted = false;
    apply();
    return true;
  };
  if (!transform || transform.fitted) {
    if (interactive) {
      readableStart();
      revealSelection(options.startId || selectedId);
    } else fit();
  } else apply();
  if (navigable) {
    viewport.addEventListener(
      'wheel',
      (event) => {
        if (event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        const box = viewportBox();
        zoom(event.deltaY < 0 ? 1.1 : 0.9, {
          x: event.clientX - box.left,
          y: event.clientY - box.top,
        });
      },
      { passive: false }
    );
    let drag = null;
    viewport.addEventListener('pointerdown', (event) => {
      if (event.target.closest('button,path.edge-hit,details')) return;
      drag = { x: event.clientX - state.x, y: event.clientY - state.y };
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.add('dragging');
    });
    viewport.addEventListener('pointermove', (event) => {
      if (!drag) return;
      state.x = event.clientX - drag.x;
      state.y = event.clientY - drag.y;
      state.fitted = false;
      apply();
    });
    const endDrag = () => {
      drag = null;
      viewport.classList.remove('dragging');
    };
    viewport.addEventListener('pointerup', endDrag);
    viewport.addEventListener('pointercancel', endDrag);
    viewport.addEventListener('focusin', event => {
      const node = event.target.closest?.('[data-node-id]');
      if (node && event.target.matches(':focus-visible')) revealSelection(node.dataset.nodeId);
    });
    viewport.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.target.closest?.('details')) return;
      const actions = {
        ArrowLeft: () => pan(36, 0),
        ArrowRight: () => pan(-36, 0),
        ArrowUp: () => pan(0, 36),
        ArrowDown: () => pan(0, -36),
        '+': () => zoom(1.15),
        '=': () => zoom(1.15),
        '-': () => zoom(0.87),
        0: fit,
        Home: fit,
      };
      if (!actions[event.key]) return;
      event.preventDefault();
      actions[event.key]();
    });
  }
  for (const control of host.querySelectorAll('[data-graph-control]')) {
    control.addEventListener('click', () => {
      if (control.dataset.graphControl === 'fit') fit();
      if (control.dataset.graphControl === 'zoom-in') zoom(1.15);
      if (control.dataset.graphControl === 'zoom-out') zoom(0.87);
      if (control.dataset.graphControl === 'expand') {
        const expanded = host.classList.toggle('graph-expanded');
        control.querySelector('span').textContent = expanded ? 'Collapse' : 'Expand';
        control.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} graph preview`);
        setTimeout(fit, 0);
      }
    });
  }
  return { fit, zoom, pan, revealSelection, state, model, layout: renderLayout };
}

export function renderRulePreviewGraph(host, snapshot, evaluation, idx, options = {}) {
  if (!host || !snapshot || !evaluation || !idx) return null;
  const model = projectGraph({
    snapshot,
    analysis: options.analysis ?? { groups: [], relationships: [] },
    idx,
    focus: idx.get('repository', 'repository'),
    mode: options.mode === 'semantic' ? 'semantic' : 'structural',
    overlay: evaluation,
    scopeOnly: true,
    maxNodes: 20,
  });
  return mountArchitectureGraph(host, model, {
    interactive: false,
    navigable: true,
    showTextSummary: true,
  });
}

export { fileIdsFor };
