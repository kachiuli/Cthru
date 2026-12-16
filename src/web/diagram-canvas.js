import { esc } from './text.js';

const NODE_WIDTH = 220;

function hash(value) {
  let result = 2166136261;
  for (const character of String(value)) result = Math.imul(result ^ character.charCodeAt(0), 16777619);
  return (result >>> 0).toString(36);
}

function slug(value) {
  return String(value ?? 'item').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
}

function shortToken(value, width) {
  if (value.length <= width) return value;
  if (/[\\/.:]/.test(value) && width >= 12) {
    const left = Math.floor((width - 1) * .4);
    return value.slice(0, left) + '…' + value.slice(-(width - left - 1));
  }
  return value.slice(0, width - 1) + '…';
}

function wrap(value, width = 28) {
  const result = [];
  for (const raw of String(value ?? '').trim().split(/\s+/).filter(Boolean)) {
    const word = shortToken(raw, width);
    const current = result.at(-1);
    if (current && current.length + word.length < width) result[result.length - 1] += ' ' + word;
    else result.push(word);
  }
  if (result.length > 3) return [result[0],result[1],result[2].slice(0,width-1) + '…'];
  return result.length ? result : ['Unnamed'];
}

function texts(values, x, y, className, lineHeight = 18, anchor = 'middle') {
  return values.map((value, index) => '<text x="' + x + '" y="' + (y + index * lineHeight) +
    '" text-anchor="' + anchor + '" class="' + className + '">' + esc(value) + '</text>').join('');
}

function interactive(item, selected, body, label = item.label) {
  const classes = 'diagram-item' + (item.edge ? ' diagram-edge' : '') + ' diagram-' +
    slug(item.kind) + (selected === item.id ? ' selected' : '');
  return '<g class="' + classes + '" data-diagram-item="' + esc(item.id) +
    '" tabindex="0" role="button" aria-label="' + esc(label) + '">' + body + '</g>';
}

function nodeHeight(node) {
  if (node.members?.length)
    return Math.max(94, 48 + wrap(node.label).length * 18 + Math.min(node.members?.length ?? 0, 8) * 18);
  return Math.max(72, 42 + wrap(node.label).length * 18);
}

function nodeDimensions(node) {
  if (node.kind === 'start') return {width:34,height:34};
  if (node.kind === 'end') return {width:42,height:42};
  if (node.kind === 'actor') return {width:74,height:94};
  if (!node.members?.length && ['component','service','file','package','module','system'].includes(node.kind))
    return {width:Math.min(NODE_WIDTH,Math.max(124,40 + node.label.length * 9)),height:nodeHeight(node)};
  return {width:node.kind === 'use-case' ? 210 : NODE_WIDTH,height:nodeHeight(node)};
}

function normalNode(node, position, selected) {
  const {width, height} = nodeDimensions(node);
  const x = position.x - width / 2, y = position.y - height / 2;
  const label = wrap(node.label);
  let shape = '<rect x="' + x + '" y="' + y + '" width="' + width + '" height="' + height + '" rx="14"/>';
  if (node.kind === 'decision')
    shape = '<path d="M' + position.x + ',' + y + ' L' + (x + width) + ',' + position.y +
      ' L' + position.x + ',' + (y + height) + ' L' + x + ',' + position.y + ' Z"/>';
  else if (node.kind === 'start')
    shape = '<circle cx="' + position.x + '" cy="' + position.y + '" r="15"/>';
  else if (node.kind === 'end')
    shape = '<circle cx="' + position.x + '" cy="' + position.y + '" r="19"/>' +
      '<circle cx="' + position.x + '" cy="' + position.y + '" r="13"/>';
  else if (node.kind === 'state')
    shape = '<rect x="' + x + '" y="' + y + '" width="' + width + '" height="' + height + '" rx="30"/>';
  else if (node.kind === 'use-case')
    shape = '<ellipse cx="' + position.x + '" cy="' + position.y + '" rx="' + width / 2 + '" ry="' + height / 2 + '"/>';
  else if (node.kind === 'actor')
    shape = '<circle cx="' + position.x + '" cy="' + (y + 13) + '" r="12"/>' +
      '<path d="M' + position.x + ',' + (y + 25) + ' V' + (y + 51) + ' M' + (position.x - 22) + ',' + (y + 34) +
      ' H' + (position.x + 22) + ' M' + position.x + ',' + (y + 51) + ' L' + (position.x - 18) + ',' + (y + 71) +
      ' M' + position.x + ',' + (y + 51) + ' L' + (position.x + 18) + ',' + (y + 71) + '"/>';
  else if (['database', 'data-store', 'store'].includes(node.kind))
    shape = '<path d="M' + x + ',' + (y + 10) + ' C' + x + ',' + (y - 4) + ' ' + (x + width) + ',' + (y - 4) +
      ' ' + (x + width) + ',' + (y + 10) + ' V' + (y + height - 10) + ' C' + (x + width) + ',' + (y + height + 4) +
      ' ' + x + ',' + (y + height + 4) + ' ' + x + ',' + (y + height - 10) + ' Z"/>' +
      '<ellipse cx="' + position.x + '" cy="' + (y + 10) + '" rx="' + width / 2 + '" ry="12"/>';
  else if (node.kind === 'deployment-node')
    shape = '<path d="M' + x + ',' + (y + 12) + ' L' + (x + 18) + ',' + y + ' H' + (x + width) +
      ' V' + (y + height - 12) + ' L' + (x + width - 18) + ',' + (y + height) + ' H' + x + ' Z M' +
      x + ',' + (y + 12) + ' H' + (x + width - 18) + ' L' + (x + width) + ',' + y + ' M' +
      (x + width - 18) + ',' + (y + 12) + ' V' + (y + height) + '"/>';
  const titleY = node.kind === 'actor' ? y + height + 22 : node.kind === 'interface' ? y + 34 :
    position.y - ((node.members?.length ?? 0) ? height / 2 - 25 : (label.length - 1) * 9);
  const stereotype = node.kind === 'interface' ? '«interface»' : '';
  const title = ['start', 'end'].includes(node.kind) ? '' : stereotype
    ? '<text x="' + position.x + '" y="' + (titleY - 18) + '" text-anchor="middle" class="diagram-stereotype">' +
      stereotype + '</text>' + texts(label, position.x, titleY, 'diagram-node-title')
    : texts(label, position.x, titleY, 'diagram-node-title');
  const allMembers = node.members ?? [];
  const members = allMembers.length > 8
    ? [...allMembers.slice(0, 7), '… ' + (allMembers.length - 7) + ' more']
    : allMembers;
  const headerHeight = 38 + label.length * 18;
  const separator = members.length
    ? '<line stroke="#b4b7c7" x1="' + x + '" y1="' + (y + headerHeight) + '" x2="' + (x + width) + '" y2="' + (y + headerHeight) + '"/>' +
      texts(members.map(member => member.length > 31 ? member.slice(0, 30) + '…' : member),
        x + 12, y + headerHeight + 22, 'diagram-member', 18, 'start')
    : '';
  return interactive(node, selected, shape + title + separator);
}

function layerValues(nodes, edges) {
  const ids = new Set(nodes.map(node => node.id));
  const incoming = new Map(nodes.map(node => [node.id, 0]));
  const outgoing = new Map(nodes.map(node => [node.id, []]));
  for (const edge of edges) {
    if (!ids.has(edge.source) || !ids.has(edge.target) || edge.source === edge.target) continue;
    incoming.set(edge.target, incoming.get(edge.target) + 1);
    outgoing.get(edge.source).push(edge.target);
  }
  const level = new Map();
  const queue = nodes.filter(node => incoming.get(node.id) === 0).map(node => node.id);
  const placed = new Set();
  for (const id of queue) level.set(id, 0);
  while (placed.size < nodes.length) {
    // A cycle has no unblocked starting point. Anchor one member and ignore back edges.
    const source = queue.shift() ?? nodes.find(node => !placed.has(node.id)).id;
    placed.add(source);
    if (!level.has(source)) level.set(source, 0);
    for (const target of outgoing.get(source)) {
      if (placed.has(target)) continue;
      level.set(target, Math.max(level.get(target) ?? 0, level.get(source) + 1));
      incoming.set(target, incoming.get(target) - 1);
      if (incoming.get(target) === 0) queue.push(target);
    }
  }
  return level;
}

function genericLayout(diagram) {
  const vertical = ['activity', 'state'].includes(diagram.kind);
  const level = layerValues(diagram.nodes, diagram.edges);
  const groups = new Map();
  for (const node of diagram.nodes) {
    const value = level.get(node.id) ?? 0;
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(node);
  }
  const positions = new Map();
  const ordered = [...groups.entries()].sort(([left], [right]) => left - right);
  const maxRows = Math.max(1, ...ordered.map(([, nodes]) => nodes.length));
  const rowHeights = Array.from({length:maxRows}, (_, row) =>
    Math.max(42, ...ordered.map(([, nodes]) => nodes[row] ? nodeDimensions(nodes[row]).height : 0)));
  const rowCenters = [];
  let rowY = 50;
  for (const height of rowHeights) {
    rowCenters.push(rowY + height / 2);
    rowY += height + 100;
  }
  const levelCenters = new Map();
  const columnCenters = new Map();
  // Small component diagrams should fit beside the inspector at readable size.
  const compact = ['component','system'].includes(diagram.kind) &&
    diagram.edges.every(edge => (edge.label || edge.kind || '').length <= 12);
  const padding = compact ? 20 : 40;
  const gap = compact ? 152 : 210;
  let columnX = padding;
  let levelY = 50;
  for (const [column, nodes] of ordered) {
    const width = Math.max(...nodes.map(node => nodeDimensions(node).width));
    columnCenters.set(column,columnX + width/2);
    columnX += width + gap;
    const height = Math.max(42, ...nodes.map(node => nodeDimensions(node).height));
    levelCenters.set(column, levelY + height / 2);
    levelY += height + 105;
  }
  for (const [column, nodes] of ordered) {
    nodes.forEach((node, row) => {
      const {width, height} = nodeDimensions(node);
      positions.set(node.id, vertical
        ? {x:160 + row * 330, y:levelCenters.get(column), width, height}
        : {x:columnCenters.get(column), y:rowCenters[row], width, height});
    });
  }
  const selfCounts = new Map();
  for (const edge of diagram.edges)
    if (edge.source === edge.target) selfCounts.set(edge.source, (selfCounts.get(edge.source) ?? 0) + 1);
  const loopPadding = selfCounts.size ? Math.min(300, Math.max(...selfCounts.values()) * 10 + 70) : 0;
  if (loopPadding) for (const position of positions.values()) position.y += loopPadding;
  if (!diagram.nodes.length) return {positions,width:380,height:240};
  return {
    positions,
    width:(vertical ? Math.max(340, maxRows * 330) : Math.max(340, columnX - gap + padding)) +
      (loopPadding || diagram.edges.some(e => level.get(e.source) === level.get(e.target)) ? 210 : 0),
    height:(vertical ? Math.max(220, levelY) : Math.max(220, rowY)) + loopPadding * 2,
  };
}

// A direct shortcut through a chain would put its label behind the middle node.
// Reuse an outside lane when the two spans don't overlap.
function bypass(source, target, positions, vertical, lanes) {
  const axis = vertical ? 'y' : 'x';
  const cross = vertical ? 'x' : 'y';
  if (source[cross] !== target[cross]) return;
  const start = Math.min(source[axis], target[axis]), end = Math.max(source[axis], target[axis]);
  const points = [...positions.values()];
  if (!points.some(p => p[cross] === source[cross] && p[axis] > start && p[axis] < end)) return;
  let lane = 0;
  while (lanes[lane]?.some(span => start <= span.end && end >= span.start)) lane++;
  (lanes[lane] ??= []).push({start, end});
  if (vertical) {
    const x = Math.max(...points.map(p => p.x + p.width / 2)) + 96 + lane * 162;
    const shift = (lane % 3 - 1) * Math.min(source.height, target.height) / 5;
    const sy = source.y + shift, ty = target.y + shift;
    return {path:`M${source.x + source.width / 2},${sy} H${x} V${ty} H${target.x + target.width / 2}`,
      label:{x,y:(sy + ty)/2}};
  }
  const y = Math.min(...points.map(p => p.y - p.height / 2)) - 72 - lane * 58;
  const shift = (lane % 7 - 3) * Math.min(source.width, target.width) / 8;
  const sx = source.x + shift, tx = target.x + shift;
  // Center each label in a column gap away from the vertical arrow shafts.
  const middle = (start + end) / 2;
  const left = Math.max(...points.filter(p => p.x <= middle).map(p => p.x));
  const right = Math.min(...points.filter(p => p.x > middle).map(p => p.x));
  return {path:`M${sx},${source.y - source.height / 2} V${y} H${tx} V${target.y - target.height / 2}`,
    label:{x:(left + right) / 2,y:y + 4}};
}

function geometry(edge, positions, parallelIndex, parallelCount, reciprocal, vertical, lanes) {
  const source = positions.get(edge.source), target = positions.get(edge.target);
  if (!source || !target) return null;
  const offset = reciprocal ? (edge.source < edge.target ? -1 : 1) * (32 + parallelIndex * 64)
    : (parallelIndex - (parallelCount - 1) / 2) * 64;
  if (edge.source === edge.target) {
    const x = source.x + source.width / 2, y = source.y + offset, size = 70 + Math.min(parallelIndex, 4) * 18;
    return {path:'M' + x + ',' + (y - 12) + ' C' + (x + size) + ',' + (y - 70) + ' ' +
      (x + size) + ',' + (y + 70) + ' ' + x + ',' + (y + 12), label:{x:x + size - 8,y}};
  }
  const shortcut = bypass(source, target, positions, vertical, lanes);
  if (shortcut) return shortcut;
  if (vertical) {
    if (source.y === target.y) {
      const sy = source.y + source.height / 2, ty = target.y + target.height / 2;
      const outside = Math.max(sy, ty) + 72 + Math.abs(offset);
      return {path:'M' + source.x + ',' + sy + ' C' + source.x + ',' + outside + ' ' +
        target.x + ',' + outside + ' ' + target.x + ',' + ty,
      label:{x:(source.x + target.x) / 2,y:outside - 7}};
    }
    const direction = target.y >= source.y ? 1 : -1;
    const sy = source.y + direction * source.height / 2;
    const ty = target.y - direction * target.height / 2, middle = (sy + ty) / 2;
    return {path:'M' + source.x + ',' + sy + ' C' + (source.x + offset) + ',' + middle + ' ' +
      (target.x + offset) + ',' + middle + ' ' + target.x + ',' + ty,
    label:{x:(source.x + target.x) / 2 + offset,y:middle - 6}};
  }
  if (source.x === target.x) {
    const side = source.x + Math.max(source.width, target.width) / 2 + 75 + Math.abs(offset);
    const sy = source.y + Math.sign(target.y - source.y || 1) * source.height / 2;
    const ty = target.y - Math.sign(target.y - source.y || 1) * target.height / 2;
    return {path:'M' + source.x + ',' + sy + ' C' + side + ',' + sy + ' ' + side + ',' + ty +
      ' ' + target.x + ',' + ty, label:{x:side - 6,y:(sy + ty) / 2 - 7}};
  }
  const direction = target.x >= source.x ? 1 : -1;
  const sx = source.x + direction * source.width / 2, tx = target.x - direction * target.width / 2;
  const middle = (sx + tx) / 2;
  const slope = Math.sign(target.y - source.y);
  const sy = source.y + slope * Math.min(21,source.height / 4);
  const ty = target.y - slope * Math.min(21,target.height / 4);
  return {path:'M' + sx + ',' + sy + ' C' + middle + ',' + (sy + offset) + ' ' +
    middle + ',' + (ty + offset) + ' ' + tx + ',' + ty,
    label:{x:middle,y:(source.y + target.y) / 2 + offset * .75 + 4}};
}

function diagramEdge(edge, shape, selected, marker, names) {
  const label = wrap(edge.label || edge.kind || 'relates to', 21);
  const width = Math.min(148,Math.max(64,16 + Math.max(...label.map(line => line.length)) * 8));
  const inheritance = ['extends', 'implements'].includes(edge.kind);
  const body = '<path class="diagram-edge-path' + (edge.kind === 'implements' ? ' diagram-realization' : edge.kind === 'return' ? ' diagram-return' : '') +
    '" d="' + shape.path + '" marker-end="url(#' + marker + (inheritance ? '-inherit' : '') + ')"/>' +
    (edge.kind === 'flow' && !edge.label ? '' : '<g class="diagram-edge-label"><rect x="' + (shape.label.x - width / 2) + '" y="' + (shape.label.y - 16) +
    '" width="' + width + '" height="' + (label.length * 16 + 9) + '" rx="8"/>' +
    texts(label, shape.label.x, shape.label.y, 'diagram-edge-text', 16) + '</g>');
  return interactive({...edge,edge:true}, selected, body,
    (edge.label || edge.kind || 'Relationship') + ' from ' + names.get(edge.source) + ' to ' + names.get(edge.target));
}

function renderGeneric(diagram, selected, marker) {
  const layout = genericLayout(diagram);
  const names = new Map(diagram.nodes.map(node => [node.id,node.label]));
  const totals = new Map(), counts = new Map(), edges = [], lanes = [];
  let left = 0, top = 0, right = layout.width, bottom = layout.height;
  for (const edge of diagram.edges) {
    const pair = edge.source + '\\0' + edge.target;
    totals.set(pair, (totals.get(pair) ?? 0) + 1);
  }
  for (const edge of diagram.edges) {
    const pair = edge.source + '\\0' + edge.target;
    const index = counts.get(pair) ?? 0;
    counts.set(pair, index + 1);
    const reciprocal = edge.source !== edge.target && totals.has(edge.target + '\\0' + edge.source);
    const shape = geometry(edge, layout.positions, index, totals.get(pair), reciprocal,
      ['activity', 'state'].includes(diagram.kind), lanes);
    if (!shape) continue;
    const {x,y} = shape.label;
    left = Math.min(left, Math.floor(x - 90));
    top = Math.min(top, Math.floor(y - 32));
    right = Math.max(right, Math.ceil(x + 90));
    bottom = Math.max(bottom, Math.ceil(y + 54));
    edges.push(diagramEdge(edge, shape, selected, marker, names));
  }
  return {
    width:right - left,
    height:bottom - top,
    body:'<g transform="translate(' + -left + ' ' + -top + ')">' + edges.join('') +
      diagram.nodes.map(node => normalNode(node, layout.positions.get(node.id), selected)).join('') + '</g>',
  };
}

function renderSequence(diagram, selected, marker) {
  const positions = new Map(diagram.nodes.map((node, index) => [node.id, {x:130 + index * 240,y:54,label:node.label}]));
  const height = Math.max(260, 145 + diagram.edges.length * 70);
  const heads = diagram.nodes.map(node => {
    const point = positions.get(node.id);
    return interactive(node, selected,
      '<rect x="' + (point.x - 90) + '" y="24" width="180" height="58" rx="12"/>' +
      texts(wrap(node.label, 23), point.x, 50, 'diagram-node-title', 17)) +
      '<line class="diagram-lifeline" x1="' + point.x + '" y1="82" x2="' + point.x + '" y2="' + (height - 24) + '"/>';
  }).join('');
  const first = Number.isInteger(diagram.first) && diagram.first >= 0 ? diagram.first : 0;
  const edges = diagram.edges.map((edge, index) => {
    const source = positions.get(edge.source), target = positions.get(edge.target);
    if (!source || !target) return '';
    const y = 130 + index * 70;
    const returning = ['return', 'response'].includes(edge.kind);
    const path = edge.source === edge.target
      ? 'M' + source.x + ',' + y + ' H' + (source.x + 65) + ' V' + (y + 32) + ' H' + source.x
      : 'M' + source.x + ',' + y + ' H' + target.x;
    const labelX = edge.source === edge.target ? source.x + 32 : (source.x + target.x) / 2;
    const message = (first + index + 1) + '. ' + (edge.label || edge.kind || 'message');
    const lines = wrap(message, 28);
    return interactive({...edge,edge:true}, selected,
      '<path class="diagram-edge-path' + (returning ? ' diagram-return' : '') + '" d="' + path +
      '" marker-end="url(#' + marker + ')"/>' +
      texts(lines, labelX, y - 9 - 15 * (lines.length - 1), 'diagram-edge-text', 15),
      (edge.label || 'Message') + ' from ' + source.label + ' to ' + target.label);
  }).join('');
  return {width:Math.max(360, diagram.nodes.length * 240 + 20),height,body:heads + edges};
}

/**
 * Render an evidence-backed diagram. Interaction, paging, zoom and the detail
 * inspector remain owned by the caller.
 * @param {{id:string,title?:string,kind:string,nodes:any[],edges:any[]}} diagram
 * @param {string} [selectedId]
 */
export function renderDiagramCanvas(diagram, selectedId = '') {
  const safe = {
    ...diagram,
    nodes:Array.isArray(diagram?.nodes) ? diagram.nodes : [],
    edges:Array.isArray(diagram?.edges) ? diagram.edges : [],
  };
  const marker = 'diagram-arrow-' + hash(safe.id || safe.kind || 'diagram');
  const rendered = safe.kind === 'sequence'
    ? renderSequence(safe, selectedId, marker)
    : renderGeneric(safe, selectedId, marker);
  const label = esc(safe.title || safe.kind || 'Software diagram');
  // The minimal embedded rules keep a copied or downloaded SVG legible. The
  // full browser presentation remains in diagram-canvas.css.
  const standalone = '<style>.diagram-svg .diagram-item>rect,.diagram-svg .diagram-item>ellipse,.diagram-svg .diagram-item>circle,.diagram-svg .diagram-item>path:not(.diagram-edge-path){fill:#fff;stroke:#73788a;stroke-width:1.5}.diagram-svg .diagram-edge-path{fill:none;stroke:#73788a;stroke-width:1.65}.diagram-svg .diagram-node-title{font:700 13px system-ui;fill:#252733}.diagram-svg .diagram-member{font:11px monospace;fill:#4d5262}.diagram-svg .diagram-edge-text{font:600 11px system-ui;fill:#454958}.diagram-svg .diagram-edge-label rect{fill:#fff;stroke:#e1e3eb}.diagram-svg .diagram-lifeline{stroke:#969aaa;stroke-dasharray:6 5}.diagram-svg .diagram-return,.diagram-svg .diagram-realization{stroke-dasharray:7 5}</style>';
  return '<div class="diagram-scroll" tabindex="0" aria-label="' + label + '">' +
    '<svg class="diagram-svg diagram-' + slug(safe.kind || 'generic') + '" width="' + rendered.width +
    '" height="' + rendered.height + '" viewBox="0 0 ' + rendered.width + ' ' + rendered.height +
    '" xmlns="http://www.w3.org/2000/svg" role="group" aria-label="' + label + '"><defs>' + standalone +
    '<marker id="' + marker +
    '" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="strokeWidth">' +
    '<path d="M0,0 L8,4 L0,8 Z"/></marker><marker id="' + marker +
    '-inherit" markerWidth="11" markerHeight="11" refX="10" refY="5.5" orient="auto" markerUnits="strokeWidth">' +
    '<path d="M0,0 L10,5.5 L0,11 Z" fill="white" stroke="#73788a"/></marker></defs>' +
    rendered.body + '</svg></div>';
}
