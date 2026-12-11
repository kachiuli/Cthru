import { esc, icon, words } from './items.js';
import { dependencyTypeLabel } from '../dependency-description.js';

const gridPosition = index => ({ x: 35 + (index % 4) * 258, y: 58 + Math.floor(index / 4) * 148 });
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
  const proposed = node.state === 'proposed';
  const internal = Number(node.internalReferenceCount) || 0;
  return '<article class="design-node ' + (proposed ? 'proposed ' : '') + (selected ? 'selected' : '') +
    '" data-design-node="' + esc(node.id) + '" style="left:' + position.x + 'px;top:' + position.y + 'px">' +
    '<button type="button" class="design-node-main" data-design-select-node="' + esc(node.id) + '">' +
    '<span class="design-node-icon">' + icon(proposed ? 'sparkles' : 'box', 17) + '</span><span><strong>' +
    esc(node.name ?? node.path ?? node.id) + '</strong><small>' +
    esc(proposed ? 'Proposed module' : words(node.kind)) +
    (internal ? ' · ' + internal + ' internal ' + (internal === 1 ? 'reference' : 'references') : '') +
    (warning ? ' · ⚠ ' + esc(warning) : '') + '</small></span></button>' +
    '<button type="button" class="design-port incoming" data-design-port="target" data-node-id="' +
    esc(node.id) + '" aria-pressed="false" aria-label="Connect into ' + esc(node.name ?? node.id) + '"></button>' +
    '<button type="button" class="design-port outgoing" data-design-port="source" data-node-id="' +
    esc(node.id) + '" aria-pressed="false" aria-label="Connect from ' + esc(node.name ?? node.id) + '"></button></article>';
}

export function designEdgeCurve(source, target, lane = 0) {
  const start = { x: source.x + 178, y: source.y + 37 };
  const end = { x: target.x, y: target.y + 37 };
  const bend = (start.x + end.x) / 2;
  if (end.x <= start.x || (start.y === end.y && end.x - start.x > 205)) {
    const rail = Math.max(12, Math.min(source.y, target.y) - 17 - (lane % 3) * 12);
    return { start, end, labelX:bend, labelY:rail - 4,
      d: `M ${start.x} ${start.y} C ${start.x+22} ${start.y}, ${start.x+22} ${rail}, ${start.x+10} ${rail} L ${end.x-10} ${rail} C ${end.x-22} ${rail}, ${end.x-22} ${end.y}, ${end.x} ${end.y}` };
  }
  const lift = (lane % 4) * 17;
  return {
    d: 'M' + start.x + ',' + start.y + ' C' + bend + ',' + (start.y-lift) + ' ' + bend + ',' + (end.y-lift) + ' ' + end.x + ',' + end.y,
    labelX:bend, labelY:(start.y+end.y)/2 - (lift * .75) - 6,
    start, end,
  };
}

export function renderDesignEdge(item, positions, selected, lanes, warning = '') {
  const source = positions[item.sourceId];
  const target = positions[item.targetId];
  if (!source || !target) return '';
  const pair = JSON.stringify([item.sourceId, item.targetId]);
  const lane = lanes.get(pair) || 0;
  lanes.set(pair, lane + 1);
  const path = designEdgeCurve(source, target, lane);
  const label = item.operation || dependencyTypeLabel(item);
  return '<g class="design-edge design-' + esc(item.state) + ' ' + (selected ? 'selected' : '') +
    '" data-design-edge="' + esc(item.id) + '"><path d="' + path.d + '"></path>' +
    '<path class="design-edge-hit" d="' + path.d + '" data-design-select-edge="' + esc(item.id) + '"></path>' +
    '<title>' + esc([label, warning].filter(Boolean).join(' · ')) + '</title><text x="' + path.labelX + '" y="' + path.labelY +
    '">' + (warning ? '⚠ ' : '') + esc(label.length > 13 ? label.slice(0, 12) + '…' : label) + '</text></g>';
}

export function renderEndpointHandles(item, positions, width, height) {
  if (!item) return '';
  const source = positions[item.sourceId];
  const target = positions[item.targetId];
  if (!source || !target) return '';
  const path = designEdgeCurve(source, target);
  return '<svg class="design-handle-layer" width="' + width + '" height="' + height +
    '" aria-label="Redirect selected connection"><circle class="design-endpoint-hit" cx="' + path.start.x +
    '" cy="' + path.start.y + '" r="14" data-design-endpoint="source" data-edge-id="' + esc(item.id) +
    '" aria-label="Redirect source endpoint"></circle><circle class="design-endpoint-handle" cx="' + path.start.x +
    '" cy="' + path.start.y + '" r="8" aria-hidden="true"></circle><circle class="design-endpoint-hit" cx="' + path.end.x +
    '" cy="' + path.end.y + '" r="14" data-design-endpoint="target" data-edge-id="' + esc(item.id) +
    '" aria-label="Redirect target endpoint"></circle><circle class="design-endpoint-handle" cx="' + path.end.x +
    '" cy="' + path.end.y + '" r="8" aria-hidden="true"></circle></svg>';
}
