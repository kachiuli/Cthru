import { esc, icon, words } from './items.js';
import { dependencyTypeLabel } from '../dependency-description.js';

const gridPosition = index => ({ x: 24 + (index % 4) * 216, y: 58 + Math.floor(index / 4) * 148 });
// Reserve moved modules first so a new file after a rescan cannot occupy
// the same slot as an existing service.
export function defaultDesignPositions(nodes, saved = {}) {
  const positions = Object.fromEntries(nodes.filter(node => saved[node.id]).map(node => [node.id, saved[node.id]]));
  const occupied = Object.values(positions);
  let index = 0;
  for (const node of nodes) {
    if (positions[node.id]) continue;
    let next;
    do { next = gridPosition(index++); }
    while (occupied.some(p => Math.abs(p.x - next.x) < 194 && Math.abs(p.y - next.y) < 90));
    positions[node.id] = next;
    occupied.push(next);
  }
  return positions;
}

export function nextDesignPosition(nodes, saved) {
  const occupied = Object.values(defaultDesignPositions(nodes, saved));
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
          : node.implementedPath ? 'Implemented in ' + node.implementedPath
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

function ports(source, target) {
  return { start: { x: source.x + 178, y: source.y + 37 }, end: { x: target.x, y: target.y + 37 } };
}

// Each label sits on its own horizontal segment. Reserve space for both
// the line and its text, including when two routes join different nodes.
function labeledRoute(source, target, positions, lanes, pieces) {
  const { start, end } = ports(source, target);
  const x = (start.x + end.x) / 2;
  const half = 14 + Math.max(...pieces.map(piece => piece.length)) * 3.6;
  const height = pieces.length * 14 + 5;
  const left = Math.min(x - half, start.x, end.x);
  const right = Math.max(x + half, start.x, end.x);
  const obstacles = lanes.get('occupied') ?? Object.values(positions)
    .map(p => ({ left: p.x - 5, right: p.x + 183, top: p.y - 5, bottom: p.y + 79 }));
  const gap = end.x - start.x;
  const adjacent = gap > 0 && gap <= 205 && Math.abs(start.y - end.y) < 85;
  let y = adjacent ? Math.max(source.y, target.y) + 96
    : Math.abs(start.y - end.y) > 90 ? (start.y + end.y) / 2
    : Math.max(18, Math.min(source.y, target.y) - 19);
  const occupied = obstacles.filter(rect => rect.right >= left && rect.left <= right)
    .sort((a, b) => a.top - b.top);
  for (const rect of occupied) {
    if (y + height - 10 < rect.top) break;
    if (y - 10 <= rect.bottom) y = rect.bottom + 12;
  }
  obstacles.push({ left, right, top: y - 10, bottom: y + height - 10 });
  lanes.set('occupied', obstacles);
  lanes.set('bottom', Math.max(lanes.get('bottom') ?? 0, y + height));
  const turn = gap > 0 ? Math.min(25, gap / 3) : 18;
  const a = start.x + turn, b = end.x - turn;
  return {
    labelX: x, labelY: y + 4,
    d: `M ${start.x} ${start.y} C ${a} ${start.y}, ${a} ${y}, ${a} ${y} L ${b} ${y} C ${b} ${y}, ${b} ${end.y}, ${end.x} ${end.y}`,
  };
}

export function renderDesignEdge(item, positions, selected, lanes, warning = '') {
  const source = positions[item.sourceId];
  const target = positions[item.targetId];
  if (!source || !target) return '';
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
  const path = labeledRoute(source, target, positions, lanes, pieces);
  const labelText = pieces.length === 1
    ? esc(pieces[0])
    : pieces.map((piece, index) => '<tspan x="' + path.labelX + '" dy="' + (index ? 13 : 0) + '">' +
      esc(piece) + '</tspan>').join('');
  return '<g class="design-edge design-' + esc(item.state) + ' ' + (selected ? 'selected' : '') +
    '" data-design-edge="' + esc(item.id) + '"><path d="' + path.d + '"></path>' +
    '<path class="design-edge-hit" d="' + path.d + '" data-design-select-edge="' + esc(item.id) + '"></path>' +
    '<title>' + esc([visibleLabel, warning].filter(Boolean).join(' · ')) + '</title><text x="' + path.labelX + '" y="' + path.labelY +
    '" data-design-select-edge="' + esc(item.id) + '">' + (warning || impact ? '⚠ ' : '') + labelText + '</text></g>';
}

export function renderEndpointHandles(item, positions, width, height, zoom = 1) {
  if (!item) return '';
  const source = positions[item.sourceId];
  const target = positions[item.targetId];
  if (!source || !target) return '';
  const path = ports(source, target);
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
