import { edgePath } from './map.ts';
import { action, esc, icon, words } from './items.js';

function fileIdsFor(item, snapshot) {
  if (!item) return [];
  if (item.kind === 'repository') return snapshot.files.map((file) => file.id);
  if (['group', 'component', 'package'].includes(item.kind)) return item.record.fileIds ?? [];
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
    ...extra,
  };
}

function visibleLevel(snapshot, analysis, idx, focus, mode) {
  const groups = new Map((analysis.groups ?? []).map((group) => [group.id, group]));
  const knownFiles = new Set(snapshot.files.map((file) => file.id));
  const groupNode = (group, extra = {}) => {
    const valid = group.fileIds.filter((id) => knownFiles.has(id));
    const missing = group.fileIds.length - valid.length;
    const item = idx.get('group', group.id);
    return containerNode(
      missing ? { ...item, subtitle: `${item.subtitle} · ${missing} missing` } : item,
      { fileIds: valid, missingCount: missing, ...extra }
    );
  };
  const nodes = [];
  if (focus.kind === 'repository') {
    if (mode === 'semantic' && groups.size) {
      const top = [...groups.values()].filter((group) => group.parentId === 'repository');
      const claimed = new Set(top.flatMap((group) => group.fileIds));
      nodes.push(...top.map((group) => groupNode(group)));
      for (const component of snapshot.components) {
        const remaining = component.fileIds.filter((id) => !claimed.has(id));
        if (!remaining.length) continue;
        nodes.push(
          containerNode(idx.get('component', component.id), {
            fileIds: remaining,
            partial: remaining.length < component.fileIds.length,
          })
        );
      }
      return nodes;
    }
    const packages = snapshot.packages.filter((pkg) => pkg.path !== '.');
    const covered = new Set(packages.flatMap((pkg) => pkg.fileIds));
    if (packages.length > 1) {
      nodes.push(...packages.map((pkg) => containerNode(idx.get('package', pkg.id))));
      for (const component of snapshot.components) {
        const remaining = component.fileIds.filter((id) => !covered.has(id));
        if (remaining.length)
          nodes.push(containerNode(idx.get('component', component.id), { fileIds: remaining }));
      }
    } else {
      nodes.push(...snapshot.components.map((component) => containerNode(idx.get('component', component.id))));
    }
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

  if (focus.kind === 'component' || focus.kind === 'package') {
    const ids = new Set(focus.record.fileIds);
    if (mode === 'semantic') {
      const relevant = [...groups.values()].filter((group) => group.fileIds.some((id) => ids.has(id)));
      const claimed = new Set();
      for (const group of relevant) {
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
      nodes.push(
        ...[...ids].filter((id) => !claimed.has(id)).map((id) => containerNode(idx.get('file', id)))
      );
    } else {
      nodes.push(...[...ids].map((id) => containerNode(idx.get('file', id))));
    }
    return nodes;
  }

  if (focus.kind === 'file') {
    nodes.push(containerNode(focus, { module: true }));
    nodes.push(
      ...focus.record.symbols.map((symbol) =>
        containerNode(idx.get('symbol', symbol.id), { declaration: true })
      )
    );
    return nodes;
  }
  return [containerNode(focus)];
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
  for (const fileId of node.fileIds ?? [])
    for (const state of overlay.get(fileId) ?? []) totals[state] = (totals[state] ?? 0) + 1;
  const priority = [
    'violation',
    'unresolved',
    'new',
    'removed',
    'excluded',
    'unevaluated',
    'included',
    'context',
  ];
  node.overlay = {
    counts: totals,
    state: priority.find((state) => totals[state]),
    coverage: totals.included ? `${totals.included}/${node.fileIds.length}` : '',
  };
}

function endpointFile(endpoint, idx) {
  const item = idx.getAny(endpoint);
  if (!item) return null;
  return item.kind === 'file' ? item.id : item.file?.id ?? null;
}

function externalNode(edge, idx) {
  if (edge.targetId && idx.get('file', edge.targetId))
    return containerNode(idx.get('file', edge.targetId), { contextOnly: true });
  const unresolved = edge.resolution === 'unresolved';
  const id = `${unresolved ? 'unresolved' : 'external'}:${edge.specifier}`;
  return {
    id,
    kind: unresolved ? 'unresolved' : 'external',
    title: edge.specifier,
    subtitle: unresolved ? 'Unresolved reference' : 'External dependency',
    icon: unresolved ? 'circle-help' : 'package-open',
    color: unresolved ? 'amber' : 'slate',
    fileIds: [],
    contextOnly: true,
    item: {
      id,
      kind: unresolved ? 'unresolved' : 'external',
      title: edge.specifier,
      subtitle: unresolved ? 'Unresolved reference' : 'External dependency',
      icon: unresolved ? 'circle-help' : 'package-open',
      color: unresolved ? 'amber' : 'slate',
      record: edge,
    },
  };
}

function aggregateEdges(records) {
  const groups = new Map();
  for (const record of records) {
    if (!record.source || !record.target || record.source === record.target) continue;
    const key = [record.source, record.target, record.type, record.origin].join('|');
    const value = groups.get(key) ?? {
      ...record,
      id: `connection:${encodeURIComponent(key)}`,
      members: [],
      count: 0,
    };
    value.members.push(...(record.members ?? []));
    value.count += record.count ?? 1;
    if (!value.operation && record.operation) value.operation = record.operation;
    groups.set(key, value);
  }
  return [...groups.values()];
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
  maxNodes = 34,
}) {
  const base = visibleLevel(snapshot, analysis, idx, focus, mode).filter(Boolean);
  const nodes = new Map(base.map((node) => [node.id, node]));
  const levelIds = new Set(nodes.keys());
  const fileToNode = new Map();
  for (const node of base)
    for (const fileId of node.fileIds ?? []) if (!fileToNode.has(fileId)) fileToNode.set(fileId, node.id);
  const records = [];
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
    for (const edge of snapshot.edges) {
      let source = fileToNode.get(edge.sourceId);
      let target = fileToNode.get(edge.targetId);
      if (!source && !target) continue;
      if (!source) source = contextForFile(edge.sourceId);
      if (!target && edge.targetId) target = contextForFile(edge.targetId);
      if (!target) {
        if (!includeExternal && edge.resolution !== 'unresolved') {
          hiddenExternal += 1;
          continue;
        }
        const external = externalNode(edge, idx);
        if (!nodes.has(external.id)) nodes.set(external.id, external);
        target = external.id;
      }
      records.push({
        source,
        target,
        type: edge.typeOnly ? 'type import' : 'import',
        origin: 'extracted',
        members: [edge.id],
        count: 1,
        basis: 'extracted',
      });
    }
  }

  function visibleEndpoint(id) {
    if (levelIds.has(id)) return id;
    if (focus.kind === 'symbol') return null;
    const item = idx.getAny(id);
    if (!item) return null;
    if (!item.record.fileIds) return fileToNode.get(endpointFile(id, idx));
    const owners = new Set(item.record.fileIds.map((fileId) => fileToNode.get(fileId)));
    return owners.size === 1 ? [...owners][0] : null;
  }
  function endpointContext(id) {
    const item = idx.getAny(id);
    if (item?.record.fileIds) {
      if (!nodes.has(id)) nodes.set(id, containerNode(item, { contextOnly: true }));
      return id;
    }
    return contextForFile(endpointFile(id, idx));
  }
  for (const relationship of analysis.relationships ?? []) {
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
      stale: relationship.stale,
    });
  }

  let edges = aggregateEdges(records);
  const hiddenInternal = records
    .filter((record) => record.source && record.source === record.target)
    .reduce((sum, record) => sum + (record.count ?? 1), 0);
  if (neighborhoodId) {
    const keep = new Set([neighborhoodId]);
    for (const edge of edges)
      if (edge.source === neighborhoodId || edge.target === neighborhoodId) {
        keep.add(edge.source);
        keep.add(edge.target);
      }
    for (const id of [...nodes.keys()]) if (!keep.has(id)) nodes.delete(id);
    edges = edges.filter((edge) => nodes.has(edge.source) && nodes.has(edge.target));
  }

  const degree = new Map();
  for (const edge of edges) {
    degree.set(edge.source, (degree.get(edge.source) ?? 0) + edge.count);
    degree.set(edge.target, (degree.get(edge.target) ?? 0) + edge.count);
  }
  let hiddenNodes = 0;
  if (nodes.size > maxNodes) {
    const required = new Set([focus.id, neighborhoodId].filter(Boolean));
    const ordered = [...nodes.values()].sort(
      (a, b) =>
        Number(required.has(b.id)) - Number(required.has(a.id)) ||
        (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) ||
        a.title.localeCompare(b.title)
    );
    const kept = new Set(ordered.slice(0, maxNodes).map((node) => node.id));
    hiddenNodes = nodes.size - kept.size;
    for (const id of [...nodes.keys()]) if (!kept.has(id)) nodes.delete(id);
    edges = edges.filter((edge) => kept.has(edge.source) && kept.has(edge.target));
  }

  const overlay = makeOverlay(evaluation);
  for (const node of nodes.values()) applyOverlay(node, overlay);
  const itemMap = new Map([...nodes.values()].map((node) => [node.id, node.item]));
  for (const edge of edges) {
    const relationship =
      edge.origin === 'agent' && edge.members.length === 1
        ? idx.get('relationship', edge.members[0])
        : null;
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
    hiddenNodes,
    hiddenExternal,
    hiddenInternal,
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
  const cardWidth = 180;
  const cardHeight = 86;
  const colGap = 80;
  const rowGap = 30;
  const margin = 38;
  const maxRows = Math.max(1, ...[...layers.values()].map((list) => list.length));
  const positions = new Map();
  for (const [layer, list] of [...layers].sort((a, b) => a[0] - b[0])) {
    list.sort((a, b) => a.title.localeCompare(b.title));
    const offset = ((maxRows - list.length) * (cardHeight + rowGap)) / 2;
    list.forEach((node, i) =>
      positions.set(node.id, {
        x: margin + layer * (cardWidth + colGap),
        y: margin + offset + i * (cardHeight + rowGap),
        width: cardWidth,
        height: cardHeight,
      })
    );
  }
  const maxRank = Math.max(0, ...rank);
  return {
    positions,
    width: Math.max(620, margin * 2 + (maxRank + 1) * cardWidth + maxRank * colGap + 70),
    height: Math.max(360, margin * 2 + maxRows * cardHeight + (maxRows - 1) * rowGap),
    cardWidth,
    cardHeight,
  };
}

function nodeClass(node, selectedId) {
  const states = Object.keys(node.overlay?.counts ?? {});
  return [
    'arch-node',
    node.contextOnly ? 'context-only' : '',
    node.partial ? 'partial-membership' : '',
    node.id === selectedId ? 'selected' : '',
    node.overlay?.state ? `rule-primary-${node.overlay.state}` : '',
    ...states.map((state) => `rule-${state}`),
  ]
    .filter(Boolean)
    .join(' ');
}

export function mountArchitectureGraph(
  host,
  model,
  { selectedId = '', transform = null, onTransform = () => {}, interactive = true } = {}
) {
  const layout = layoutDirectedGraph(model);
  const edges = model.edges
    .map((edge, edgeIndex) => {
      const source = layout.positions.get(edge.source);
      const target = layout.positions.get(edge.target);
      if (!source || !target) return '';
      let start = { x: source.x + source.width, y: source.y + source.height / 2 };
      let end = { x: target.x, y: target.y + target.height / 2 };
      const classes = [
        'arch-edge',
        `edge-${edge.origin}`,
        edge.id === selectedId || edge.members?.includes(selectedId) ? 'selected' : '',
        edge.stale ? 'stale' : '',
        edge.type.replaceAll(' ', '-'),
      ]
        .filter(Boolean)
        .join(' ');
      const label = edge.operation || (edge.count > 1 ? `${edge.count} ${edge.type}s` : edge.type);
      let mx = (start.x + end.x) / 2;
      let my = (start.y + end.y) / 2;
      let textAnchor = 'middle';
      let path;
      if (source.x === target.x) {
        const gutter = source.x + source.width + 34 + (edgeIndex % 3) * 11;
        path = `M${start.x},${start.y} C${gutter},${start.y} ${gutter},${end.y} ${start.x},${end.y}`;
        mx = gutter + 4;
        my = (start.y + end.y) / 2 - 4;
        textAnchor = 'start';
      } else if (target.x < source.x) {
        start = { x: source.x + source.width / 2, y: source.y };
        end = { x: target.x + target.width / 2, y: target.y };
        const gutter = Math.max(15, Math.min(source.y, target.y) - 24 - (edgeIndex % 3) * 10);
        path = `M${start.x},${start.y} C${start.x},${gutter} ${end.x},${gutter} ${end.x},${end.y}`;
        mx = (start.x + end.x) / 2;
        my = gutter - 5;
      } else {
        path = edgePath(start, end);
      }
      return `<g class="${classes}"><path class="edge-line" d="${path}" marker-end="url(#arrow-${edge.origin})"></path>${interactive ? `<path class="edge-hit" d="${path}" ${action('select-graph', edge.id, 'connection')}><title>${esc(label)}</title></path>` : ''}<text x="${mx}" y="${my - 7}" style="text-anchor:${textAnchor}">${esc(label)}</text></g>`;
    })
    .join('');
  const nodes = model.nodes
    .map((node) => {
      const pos = layout.positions.get(node.id);
      const expand = interactive && ['group', 'component', 'package', 'file'].includes(node.kind);
      const role = node.item?.role;
      const coverage = node.overlay?.coverage
        ? `<span class="coverage">${esc(node.overlay.coverage)} governed</span>`
        : '';
      const markerNames = {
        violation: ['violations', 'viol'],
        unresolved: ['unresolved', '?'],
        new: ['newly included', '+'],
        removed: ['removed', '−'],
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
      const aria = [role?.title || node.title, node.subtitle, breakdown].filter(Boolean).join('. ');
      return `<article class="${nodeClass(node, selectedId)}" style="left:${pos.x}px;top:${pos.y}px;width:${pos.width}px;height:${pos.height}px" data-node-id="${esc(node.id)}"${breakdown ? ` title="${esc(breakdown)}"` : ''}><button class="node-select" aria-label="${esc(aria)}" title="${esc(role?.title || node.title)}" ${interactive ? action('select-graph', node.id, node.kind) : 'disabled'}><span class="tile ${node.color}">${icon(node.icon, 18)}</span><span class="node-copy"><strong>${esc(role?.title || node.title)}</strong><small>${esc(node.contextOnly ? `${node.subtitle} · dependency context` : node.subtitle)}</small></span></button>${markers ? `<span class="rule-markers" aria-hidden="true">${markers}</span>` : ''}${coverage}${expand ? `<button class="node-expand" aria-label="Expand ${esc(node.title)}" title="Expand" ${action('drill-graph', node.id, node.kind)}>${icon('maximize-2', 13)}</button>` : ''}</article>`;
    })
    .join('');
  host.innerHTML = `<div class="graph-viewport ${interactive ? '' : 'preview'}"><div class="graph-stage" style="width:${layout.width}px;height:${layout.height}px"><svg width="${layout.width}" height="${layout.height}" aria-label="Directed dependencies"><defs><marker id="arrow-extracted" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z"></path></marker><marker id="arrow-agent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z"></path></marker></defs>${edges}</svg>${nodes}</div></div>`;
  const viewport = host.querySelector('.graph-viewport');
  const stage = host.querySelector('.graph-stage');
  const state = transform ?? { x: 0, y: 0, scale: 1 };
  const apply = () => {
    stage.style.transform = `translate(${state.x}px,${state.y}px) scale(${state.scale})`;
    onTransform({ ...state });
  };
  const fit = () => {
    const box = viewport.getBoundingClientRect();
    state.scale = Math.min(
      1.15,
      Math.max(0.38, Math.min((box.width - 32) / layout.width, (box.height - 32) / layout.height))
    );
    state.x = (box.width - layout.width * state.scale) / 2;
    state.y = (box.height - layout.height * state.scale) / 2;
    apply();
  };
  const zoom = (delta) => {
    state.scale = Math.max(0.32, Math.min(2.2, state.scale * delta));
    apply();
  };
  if (!transform) fit();
  else apply();
  if (interactive) {
    viewport.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        zoom(event.deltaY < 0 ? 1.1 : 0.9);
      },
      { passive: false }
    );
    let drag = null;
    viewport.addEventListener('pointerdown', (event) => {
      if (event.target.closest('button,path.edge-hit')) return;
      drag = { x: event.clientX - state.x, y: event.clientY - state.y };
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.add('dragging');
    });
    viewport.addEventListener('pointermove', (event) => {
      if (!drag) return;
      state.x = event.clientX - drag.x;
      state.y = event.clientY - drag.y;
      apply();
    });
    viewport.addEventListener('pointerup', () => {
      drag = null;
      viewport.classList.remove('dragging');
    });
  }
  return { fit, zoom, state, model, layout };
}

export function renderRulePreviewGraph(host, snapshot, evaluation, idx) {
  if (!host || !snapshot || !evaluation || !idx) return null;
  const model = projectGraph({
    snapshot,
    analysis: { groups: [], relationships: [] },
    idx,
    focus: idx.get('repository', 'repository'),
    mode: 'structural',
    overlay: evaluation,
    maxNodes: 20,
  });
  const affected = new Set([
    ...(evaluation.included ?? []),
    ...(evaluation.excluded ?? []),
    ...(evaluation.removed ?? []),
    ...(evaluation.dependencyContext ?? []).map((item) => item.targetFileId).filter(Boolean),
  ]);
  model.nodes = model.nodes.filter((node) => node.fileIds.some((id) => affected.has(id)));
  const ids = new Set(model.nodes.map((node) => node.id));
  model.edges = model.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target));
  return mountArchitectureGraph(host, model, { interactive: false });
}

export { fileIdsFor };
