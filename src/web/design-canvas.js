import { esc, icon, words } from './items.js';
import { dependencyTypeLabel } from '../dependency-description.js';

const gridPosition = index => ({ x: 24 + (index % 4) * 216, y: 58 + Math.floor(index / 4) * 148 });
export function defaultDesignPositions(nodes) {
  return Object.fromEntries(nodes.map((node, index) => [node.id, gridPosition(index)]));
}

export function nextDesignPosition(nodes, saved) {
  const occupied = nodes.map((node, index) => saved[node.id] ?? gridPosition(index));
  for (let index = 0; ; index++) {
    const candidate = gridPosition(index);
    if (occupied.every(position => Math.abs(position.x - candidate.x) >= 196 ||
        Math.abs(position.y - candidate.y) >= 94)) return candidate;
  }
}

export function renderDesignNode(node, position, selected, warning = '') {
  const proposed = node.state === 'proposed' || node.kind === 'proposed-module';
  const connectable = !['retired', 'absorbed', 'retirement-impact'].includes(node.state);
  const stateLabel = node.state === 'retired' ? 'Retired boundary'
    : node.state === 'absorbed' ? `Absorbed into ${node.combinedInto ?? 'combined module'}`
      : node.state === 'combine-target' ? 'Combined destination'
        : node.state === 'retirement-impact' ? 'Connections need a new boundary'
          : proposed ? 'Proposed module' : words(node.kind);
  const internal = Number(node.internalReferenceCount) || 0;
  const stateClass = ['retired', 'absorbed', 'combine-target', 'retirement-impact'].includes(node.state)
    ? ' ' + node.state : '';
  return '<article class="design-node ' + (proposed ? 'proposed ' : '') + stateClass + (selected ? ' selected' : '') +
    '" data-design-node="' + esc(node.id) + '" style="left:' + position.x + 'px;top:' + position.y + 'px">' +
    '<button type="button" class="design-node-main" data-design-select-node="' + esc(node.id) + '">' +
    '<span class="design-node-icon">' + icon(proposed ? 'sparkles' : 'box', 17) + '</span><span><strong>' +
    esc(node.name ?? node.path ?? node.id) + '</strong><small>' +
    esc(stateLabel) + (node.displayPath ? ' · ' + esc(node.displayPath) : '') +
    (internal ? ' · ' + internal + ' internal ' + (internal === 1 ? 'reference' : 'references') : '') +
    (warning ? ' · ⚠ ' + esc(warning) : '') + '</small></span></button>' +
    (connectable ? '<button type="button" class="design-port incoming" data-design-port="target" data-node-id="' +
      esc(node.id) + '" aria-pressed="false" aria-label="Connect into ' + esc(node.name ?? node.id) + '"></button>' +
      '<button type="button" class="design-port outgoing" data-design-port="source" data-node-id="' +
      esc(node.id) + '" aria-pressed="false" aria-label="Connect from ' + esc(node.name ?? node.id) + '"></button>' : '') + '</article>';
}

export function designEdgeCurve(source, target, lane = 0) {
  const start = { x: source.x + 178, y: source.y + 37 };
  const end = { x: target.x, y: target.y + 37 };
  const bend = (start.x + end.x) / 2;
  if (end.x <= start.x || (start.y === end.y && end.x - start.x > 205)) {
    const rail = lane < 3
      ? Math.max(8, Math.min(source.y, target.y) - 17 - lane * 14)
      : Math.max(source.y, target.y) + 102 + (lane - 3) * 14;
    return { start, end, labelX:bend, labelY:rail - 4,
      d: `M ${start.x} ${start.y} C ${start.x+22} ${start.y}, ${start.x+22} ${rail}, ${start.x+10} ${rail} L ${end.x-10} ${rail} C ${end.x-22} ${rail}, ${end.x-22} ${end.y}, ${end.x} ${end.y}` };
  }
  const lift = (lane % 4) * 17;
  // The space between adjacent ports cannot contain an operation label.
  const tight = Math.abs(start.y - end.y) < 85 && end.x - start.x < 200;
  return {
    d: 'M' + start.x + ',' + start.y + ' C' + bend + ',' + (start.y-lift) + ' ' + bend + ',' + (end.y-lift) + ' ' + end.x + ',' + end.y,
    labelX: bend,
    labelY: tight ? Math.max(source.y, target.y) + 96 + lane * 15 : (start.y + end.y) / 2 - lift * .75 - 6,
    start, end,
  };
}

export function renderDesignEdge(item, positions, selected, lanes, warning = '') {
  const source = positions[item.sourceId];
  const target = positions[item.targetId];
  if (!source || !target) return '';
  // Allocate lanes by overlapping route spans rather than endpoint pair. Three
  // different pairs can cross the same horizontal rail in an overview.
  const routes = lanes.get('__routes__') ?? [];
  if (!lanes.has('__routes__')) lanes.set('__routes__', routes);
  const span = {
    left: Math.min(source.x + 178, target.x), right: Math.max(source.x + 178, target.x),
    top: Math.min(source.y, target.y), bottom: Math.max(source.y, target.y),
  };
  const overlaps = prior => span.left <= prior.right + 18 && span.right + 18 >= prior.left &&
    span.top <= prior.bottom + 90 && span.bottom + 90 >= prior.top;
  let lane = 0;
  while (routes.some(route => route.lane === lane && overlaps(route))) lane++;
  routes.push({ ...span, lane });
  const path = designEdgeCurve(source, target, lane);
  const label = item.operation || dependencyTypeLabel(item);
  const impact = item.state === 'affected' || item.boundaryState === 'affected';
  const visibleLabel = impact ? `Needs route · ${label}` : label;
  const labelLimit = selected ? 72 : 32;
  const clipped = visibleLabel.length > labelLimit ? visibleLabel.slice(0, labelLimit - 1) + '…' : visibleLabel;
  const pieces = selected && clipped.length > 34
    ? (() => {
        const dot = clipped.lastIndexOf(' · ', 38);
        const comma = clipped.lastIndexOf(', ', 38);
        const split = Math.max(dot, comma);
        const separator = split === dot ? 3 : 2;
        return split > 12 ? [clipped.slice(0, split), clipped.slice(split + separator)] : [clipped];
      })()
    : [clipped];
  const labelText = pieces.length === 1
    ? esc(pieces[0])
    : pieces.map((piece, index) => '<tspan x="' + path.labelX + '" dy="' + (index ? 13 : 0) + '">' +
      esc(piece) + '</tspan>').join('');
  return '<g class="design-edge design-' + esc(item.state) + ' ' + (selected ? 'selected' : '') +
    '" data-design-edge="' + esc(item.id) + '"><path d="' + path.d + '"></path>' +
    '<path class="design-edge-hit" d="' + path.d + '" data-design-select-edge="' + esc(item.id) + '"></path>' +
    '<title>' + esc([visibleLabel, warning].filter(Boolean).join(' · ')) + '</title><text x="' + path.labelX + '" y="' + path.labelY +
    '">' + (warning || impact ? '⚠ ' : '') + labelText + '</text></g>';
}

export function renderEndpointHandles(item, positions, width, height, zoom = 1) {
  if (!item) return '';
  const source = positions[item.sourceId];
  const target = positions[item.targetId];
  if (!source || !target) return '';
  const path = designEdgeCurve(source, target);
  const hitRadius = 14 / Math.max(.1, zoom);
  const handleRadius = 8 / Math.max(.1, zoom);
  return '<svg class="design-handle-layer" width="' + width + '" height="' + height +
    '" aria-label="Redirect selected connection"><circle class="design-endpoint-hit" cx="' + path.start.x +
    '" cy="' + path.start.y + '" r="' + hitRadius + '" data-design-endpoint="source" data-edge-id="' + esc(item.id) +
    '" aria-label="Redirect source endpoint"></circle><circle class="design-endpoint-handle" cx="' + path.start.x +
    '" cy="' + path.start.y + '" r="' + handleRadius + '" aria-hidden="true"></circle><circle class="design-endpoint-hit" cx="' + path.end.x +
    '" cy="' + path.end.y + '" r="' + hitRadius + '" data-design-endpoint="target" data-edge-id="' + esc(item.id) +
    '" aria-label="Redirect target endpoint"></circle><circle class="design-endpoint-handle" cx="' + path.end.x +
    '" cy="' + path.end.y + '" r="' + handleRadius + '" aria-hidden="true"></circle></svg>';
}
