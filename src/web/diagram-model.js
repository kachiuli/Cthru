import { communicationTypes } from '../contract.js';
import { isNodeEntry } from '../dependency-description.js';
import { sourcePurpose } from '../source-purpose.js';
import { words } from './text.js';

export const diagramTypes = {
  system: ['System architecture', 'Packages and top-level areas connected by internal dependencies.'],
  component: ['Component diagram', 'See which modules depend on one another. Select an area on the map to inspect its files.'],
  c4: ['C4 architecture', 'A C4-style component view inside a code boundary. Components are grouped by source location.'],
  deployment: ['Deployment diagram', 'Services and declared startup dependencies in Docker Compose. Live infrastructure requires separate evidence.'],
  'data-flow': ['Data flow diagram', 'Follow named inputs and returned data between investigated endpoints.'],
  entity: ['Entity relationship diagram', 'Prisma models, fields and explicit relations within a schema.'],
  class: ['UML class diagram', 'Inspect declarations, fields, methods and explicit inheritance in one source file.'],
  sequence: ['Sequence diagram', 'Read saved workflow steps in the chosen order or inspect a single investigated interaction.'],
  activity: ['Activity diagram / flowchart', 'Follow the branches and steps of one function.'],
  state: ['State machine diagram', 'Explore candidate transitions in a switch with literal cases.'],
  'use-case': ['Use case diagram', 'See who uses the system and which goals the evidence supports.'],
};

export function selectedFiles(item, idx) {
  if (!item || item.kind === 'repository') return null;
  const files = new Set();
  function collect(node) {
    if (!node) return;
    if (node.kind === 'connection') {
      for (const member of node.record.members ?? []) collect(idx.getAny(member));
    } else if (node.kind === 'edge' || node.kind === 'relationship') {
      for (const id of [node.record.sourceId, node.record.targetId])
        if (id) for (const file of idx.filesForNode(id)) files.add(file);
    } else for (const file of idx.filesForNode(node.id)) files.add(file);
  }
  collect(item);
  return files;
}

export function structuralDiagram(kind, view, idx, scope, includeSupport = false) {
  const {snapshot} = view;
  const nodes = new Map(), routes = new Map(), owners = new Map();
  const files = snapshot.files.filter(file => (file.supported || file.analysisStatus?.startsWith('css-imports-')) &&
    (includeSupport || (file.purpose ?? sourcePurpose(file.path)) === 'application'));
  const usePackages = kind === 'system' && snapshot.packages.some(pkg => pkg.path !== '.');
  const components = new Set(files.map(file => file.componentId));
  const drill = scope && new Set(files.filter(file => scope.has(file.id)).map(f => f.componentId)).size <= 1;
  const groups = new Map();
  if (kind === 'c4') {
    for (const group of view.agentAnalysis?.groups ?? [])
      if (!group.stale && group.parentId === 'repository') for (const id of group.fileIds) groups.set(id, group.id);
  }
  for (const file of files) {
    const owner = kind === 'c4' && groups.has(file.id) ? groups.get(file.id)
      : usePackages && idx.getAny(file.packageId)?.record.path !== '.' ? file.packageId
      : kind !== 'system' && (components.size === 1 || (drill && scope.has(file.id))) ? file.id
      : file.componentId;
    owners.set(file.id, owner);
  }
  function include(id) {
    if (nodes.has(id)) return;
    const item = idx.getAny(id);
    const role = item?.role;
    const label = item?.kind === 'component' && item.record.path === '.' ? 'Root files' : item?.title || id;
    const path = item?.record.path;
    const info = kind === 'c4' ? [item?.kind === 'group' ? 'Feature group' : words(item?.kind),
      role && !role.stale ? role.title : 'Responsibility unreviewed'] : [];
    nodes.set(id, {id, label, refId:id, kind:kind === 'c4' ? 'component' : item?.kind,
      members:info, detail:path, path, role, basis:item?.kind === 'group' ? item.record.basis || 'inferred' : 'extracted',
      evidence:item?.record.evidence ?? []});
  }
  let unresolved = 0, external = 0, hidden = 0;
  for (const edge of snapshot.edges) {
    if (scope && !scope.has(edge.sourceId) && !scope.has(edge.targetId)) continue;
    const source = owners.get(edge.sourceId), target = owners.get(edge.targetId);
    if (!source) continue;
    if (edge.resolution === 'unresolved') { unresolved++; continue; }
    if (edge.resolution === 'external') { external++; continue; }
    if (!target || source === target) { hidden++; continue; }
    include(source);
    include(target);
    const type = edge.moduleLoad === 'asset' ? 'stylesheet'
      : isNodeEntry(edge.kind) ? edge.kind : edge.typeOnly || edge.moduleLoad === 'erased' ? 'type'
      : edge.moduleLoad === 'uncertain' ? 'uncertain' : edge.kind === 're-export' ? 're-export' : 'import';
    const key = JSON.stringify([source, target, type]);
    if (!routes.has(key)) routes.set(key, {id:'route-' + routes.size, source, target, kind:type, refs:[]});
    routes.get(key).refs.push(edge);
  }
  for (const [id, owner] of owners) if (!scope || scope.has(id)) include(owner);
  const edges = [...routes.values()].map(route => {
    const count = route.refs.length;
    const noun = {type:'type reference', import:'import', uncertain:'uncertain load', 're-export':'re-export',
      process:'child process', worker:'worker', stylesheet:'stylesheet import'}[route.kind];
    const suffix = isNodeEntry(route.kind) ? (count === 1 ? ' entry' : ' entries') : (count === 1 ? '' : 's');
    return {...route, label:count + ' ' + noun + suffix, basis:'extracted'};
  });
  const notes = ['Arrows point to the dependency. Imports alone cannot establish calls or runtime order.',
    `${external} external and ${unresolved} unresolved references are outside this view. ${hidden} within-area or filtered references are hidden.`];
  if (kind === 'c4') notes.unshift('Source groups are candidate components. Their deployment boundaries and users need separate evidence.');
  return {id:'structure-' + kind, kind, title:kind === 'c4' ? 'C4 · Component view' : diagramTypes[kind][0],
    nodes:[...nodes.values()], edges, notes, basis:kind === 'c4' ? 'structural approximation' : 'extracted'};
}

export function importLabel(ref, fallback = ref.specifier + ' · L' + ref.line) {
  const bindings = ref.bindingNames ?? ref.bindings?.map(b =>
    typeof b === 'string' ? b : b.imported ?? b.name ?? b.local);
  return bindings?.filter(Boolean).join(', ') || fallback;
}

// Split the chosen statement before taking the baseline. The other imports
// still have their original endpoints and do not count as proposed changes.
export function isolateImport(diagram, route, ref) {
  const remaining = route.refs.filter(r => r.id !== ref.id);
  const single = r => ({...route,id:r.id,refs:[r],label:importLabel(r)});
  const rest = remaining.length === 1 ? single(remaining[0]) : {
    ...route, refs:remaining, label:route.label.replace(/^\d+/,String(remaining.length)),
  };
  return {...diagram,edges:diagram.edges.flatMap(e => e.id === route.id ? [single(ref),rest] : e)};
}

function communicationDiagram(kind, id, title, steps, idx, notes) {
  const nodes = new Map(), edges = [];
  for (const step of steps) {
    const {sourceId:source, targetId:target} = step;
    for (const endpoint of [source, target]) {
      const item = idx.getAny(endpoint);
      const label = item?.kind === 'symbol' ? [item.file?.path, item.title].filter(Boolean).join(' · ')
        : item?.record.path || item?.title || endpoint;
      nodes.set(endpoint, {id:endpoint, refId:endpoint, label, role:item?.role,
        kind:kind === 'sequence' ? 'participant' : 'process'});
    }
    const message = {source,target,id:step.id,kind:step.type,refId:step.id,basis:step.basis,
      detail:step.description,evidence:step.evidence,contract:step};
    if (kind === 'sequence') edges.push({...message,label:step.operation || step.description});
    else {
      if (step.inputs?.length) edges.push({...message,label:step.inputs.join(', ')});
      // A returned value is a data direction, never an inverse code dependency.
      if (step.outputs?.length && ['api','call'].includes(step.type))
        edges.push({...message,source:target,target:source,id:step.id + '/return',kind:'return',
          label:step.outputs.join(', ')});
    }
  }
  return {kind,id,title,nodes:[...nodes.values()],edges,notes,basis:'investigated'};
}

export function investigatedDiagrams(kind, analysis, idx, scope, workflows = []) {
  const relevant = record => !scope || record.evidence?.some(e => scope.has(e.fileId));
  const diagrams = (analysis.diagrams ?? []).filter(d => d.kind === kind && relevant(d)).map(d => {
    const attach = item => ({...item, evidence:item.evidenceIndex == null ? d.evidence : [d.evidence[item.evidenceIndex]]});
    return {...d, agent:true, nodes:d.nodes.map(attach), edges:d.edges.map(attach)};
  });
  const notices = [];
  if (kind === 'sequence' || kind === 'data-flow') {
    const candidates = (analysis.relationships ?? []).filter(r => communicationTypes.has(r.type));
    const supported = candidates.filter(r => !r.stale && r.basis !== 'unresolved' && r.evidence?.length &&
      r.targetId && !(r.contractSides?.source && !r.contractSides.target));
    const visible = supported.filter(relevant);
    const omitted = candidates.filter(relevant).length - visible.length;
    if (omitted) notices.push(`${omitted} stale or unconfirmed interactions omitted. Review their evidence on the map.`);
    if (kind === 'data-flow') {
      const flows = visible.filter(r => r.inputs?.length || (['api','call'].includes(r.type) && r.outputs?.length));
      if (flows.length) diagrams.push(communicationDiagram(kind,'flows','Investigated data exchanges',flows,idx,[
        'Arrows show the data described in contracts. Returned values do not add code dependencies.',
        'Only named inputs and explicit call or API outputs are shown.',
      ]));
    } else {
      const byId = new Map(supported.map(r => [r.id,r]));
      for (const workflow of workflows) {
        const steps = workflow.steps.map(step => byId.get(step.id));
        if (scope && !steps.some(step => step && relevant(step))) continue;
        if (workflow.steps.some((step,i) => step.status !== 'current' || !steps[i])) {
          notices.push('Refresh the evidence for “' + workflow.title + '” before using its sequence.');
          continue;
        }
        diagrams.push(communicationDiagram(kind, workflow.id, workflow.title, steps, idx,
          ['Order follows the saved workflow. Runtime timing is unknown.', ...workflow.gaps]));
      }
      for (const step of visible)
        diagrams.push(communicationDiagram(kind,step.id,step.operation || step.description,[step],idx,
          ['Single interaction. Use Follow a workflow on the map to save a multi-step sequence.']));
    }
  }
  return {diagrams, notices};
}

// Preserve message order and keep both ends of each connection on the same page.
export function diagramPages(diagram, maxNodes = 12, maxEdges = 18) {
  if (diagram.kind === 'sequence') maxNodes = Math.min(maxNodes, 6);
  const lookup = new Map(diagram.nodes.map(n => [n.id,n]));
  const seen = new Set(), pages = [];
  const parallels = new Map();
  let ids = new Set(), edges = [], first = 0;
  function finish() {
    if (ids.size) pages.push({...diagram,nodes:[...ids].map(id => lookup.get(id)),edges,first});
    ids = new Set();
    parallels.clear();
    first += edges.length;
    edges = [];
  }
  for (const edge of diagram.edges) {
    const pair = JSON.stringify([edge.source,edge.target].sort());
    if (edges.length >= maxEdges || new Set([...ids,edge.source,edge.target]).size > maxNodes ||
        (diagram.kind !== 'sequence' && parallels.get(pair) >= 4)) finish();
    parallels.set(pair,(parallels.get(pair) ?? 0) + 1);
    ids.add(edge.source);
    ids.add(edge.target);
    seen.add(edge.source);
    seen.add(edge.target);
    edges.push(edge);
  }
  for (const node of diagram.nodes) if (!seen.has(node.id)) {
    if (ids.size >= maxNodes) finish();
    ids.add(node.id);
  }
  finish();
  return pages;
}
