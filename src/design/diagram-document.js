import {MAX_DESIGN_BYTES} from './document.js';
import {diagramKinds} from '../diagram-sources.js';

const KINDS = new Set(diagramKinds);
const UNSAFE = new Set(['__proto__','prototype','constructor']);
const MAX_NODES = 200;
const MAX_EDGES = 400;
const MAX_NOTES = 50;
const MAX_MEMBERS = 100;
const MAX_EVIDENCE = 100;
const MAX_TEXT = 20_000;

export function diagramFits(graph) {
  return graph.nodes.length <= MAX_NODES && graph.edges.length <= MAX_EDGES;
}

export function structuralPlan(existing) {
  return ['component','system','c4'].includes(existing.kind) &&
    (['structure','blank'].includes(existing.origin) || (!existing.origin && existing.id.startsWith('structure-')));
}

const fail = message => { throw new Error('Invalid Cthru diagram design: ' + message); };
const record = value => value && typeof value === 'object' && !Array.isArray(value);

function object(value, path, allowed, required = allowed) {
  if (!record(value)) fail(`${path} must be an object.`);
  const key = Object.keys(value).find(item => UNSAFE.has(item));
  if (key) fail(`${path}.${key} is unsafe.`);
  const unknown = Object.keys(value).find(item => !allowed.includes(item));
  if (unknown) fail(`${path}.${unknown} is not supported by schema version 1.`);
  const missing = required.find(item => !Object.hasOwn(value,item));
  if (missing) fail(`${path}.${missing} is required.`);
}

function text(value, path, {empty = true, maximum = MAX_TEXT} = {}) {
  if (typeof value !== 'string' || value.length > maximum || (!empty && !value.trim()))
    fail(`${path} must be ${empty ? 'a' : 'a non-empty'} string under ${maximum} characters.`);
  return value;
}

function id(value, path) {
  text(value,path,{empty:false,maximum:1_000});
  if (UNSAFE.has(value) || /[\u0000-\u001f]/.test(value)) fail(`${path} is unsafe.`);
  return value;
}

function integer(value,path,minimum=0) {
  if (!Number.isSafeInteger(value) || value < minimum) fail(`${path} must be an integer of at least ${minimum}.`);
}

function list(value,path,limit,check) {
  if (!Array.isArray(value) || value.length > limit) fail(`${path} must have at most ${limit} entries.`);
  value.forEach((item,index) => check(item,`${path}[${index}]`));
}

function strings(value,path,limit = MAX_MEMBERS) {
  list(value,path,limit,(item,itemPath) => text(item,itemPath,{maximum:2_000}));
}

function relativePath(value,path) {
  text(value,path,{empty:false,maximum:4_000});
  if (value.includes('\\') || value.includes('\0') || value.startsWith('/') || /^[A-Za-z]:/.test(value) ||
      value.split('/').some(part => !part || part === '.' || part === '..'))
    fail(`${path} must be a repository-relative POSIX path.`);
}

function evidence(value,path) {
  list(value,path,MAX_EVIDENCE,(item,itemPath) => {
    object(item,itemPath,['path','startLine','endLine']);
    relativePath(item.path,`${itemPath}.path`);
    integer(item.startLine,`${itemPath}.startLine`,1);
    integer(item.endLine,`${itemPath}.endLine`,item.startLine);
  });
}

function reference(ref,path) {
  const keys = ['path','line','specifier','bindings'];
  object(ref,path,[...keys,'targetPath'],keys);
  relativePath(ref.path,path + '.path');
  if (ref.targetPath !== undefined) relativePath(ref.targetPath,path + '.targetPath');
  integer(ref.line,path + '.line',1);
  text(ref.specifier,path + '.specifier',{maximum:4_000});
  strings(ref.bindings,path + '.bindings',500);
}

function item(value,path,type,current) {
  const fields = type === 'node' ? ['id','kind','label','detail','members']
    : ['id','kind','label','detail','source','target'];
  const optional = type === 'node' ? ['path'] : current ? ['references','referenceCount'] : [];
  if (current) optional.push('evidence');
  object(value,path,[...fields,...optional],fields);
  id(value.id,`${path}.id`);
  text(value.kind,`${path}.kind`,{empty:false,maximum:200});
  text(value.label,`${path}.label`,{maximum:2_000});
  text(value.detail,`${path}.detail`);
  if (type === 'node') {
    strings(value.members,`${path}.members`);
    if (value.path !== undefined) relativePath(value.path,path + '.path');
  } else {
    id(value.source,`${path}.source`);
    id(value.target,`${path}.target`);
    if (value.references !== undefined) list(value.references,path + '.references',MAX_EVIDENCE,reference);
    if (value.referenceCount !== undefined) integer(value.referenceCount,path + '.referenceCount',value.references?.length ?? 0);
  }
  if (current && value.evidence !== undefined) evidence(value.evidence,`${path}.evidence`);
}

function graph(value,path,current) {
  list(value.nodes,`${path}.nodes`,MAX_NODES,(entry,itemPath) => item(entry,itemPath,'node',current));
  list(value.edges,`${path}.edges`,MAX_EDGES,(entry,itemPath) => item(entry,itemPath,'edge',current));
  const nodeIds = new Set();
  for (const node of value.nodes) {
    if (nodeIds.has(node.id)) fail(`${path} has duplicate node ID ${node.id}.`);
    nodeIds.add(node.id);
  }
  const edgeIds = new Set();
  for (const edge of value.edges) {
    if (nodeIds.has(edge.id)) fail(`${path} ID ${edge.id} is used by both a node and an edge.`);
    if (edgeIds.has(edge.id)) fail(`${path} has duplicate edge ID ${edge.id}.`);
    edgeIds.add(edge.id);
    if (!nodeIds.has(edge.source)) fail(`${path} edge ${edge.id} has an unknown source.`);
    if (!nodeIds.has(edge.target)) fail(`${path} edge ${edge.id} has an unknown target.`);
  }
}

function side(value,path) {
  const fields = ['id','kind','title','basis','stale','notes','nodes','edges'];
  object(value,path,[...fields,'origin','sourcePath'],fields);
  if (value.sourcePath !== undefined) relativePath(value.sourcePath,path + '.sourcePath');
  if (value.origin !== undefined && !['agent','source','structure','investigation','blank'].includes(value.origin))
    fail('Unknown diagram origin.');
  id(value.id,`${path}.id`);
  if (!KINDS.has(value.kind)) fail(`${path}.kind is not a supported diagram kind.`);
  text(value.title,`${path}.title`,{empty:false,maximum:2_000});
  text(value.basis,`${path}.basis`,{empty:false,maximum:200});
  if (typeof value.stale !== 'boolean') fail(`${path}.stale must be a boolean.`);
  strings(value.notes,`${path}.notes`,MAX_NOTES);
  graph(value,path,true);
}

/** Validate an untrusted portable .diagram.cthru.json value and return plain data. */
export function validateDiagramDesign(value) {
  let serialized;
  try { serialized = JSON.stringify(value); }
  catch { fail('the document must be JSON data.'); }
  const bytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(serialized ?? '').length
    : String(serialized ?? '').length * 2;
  if (!serialized || bytes > MAX_DESIGN_BYTES)
    fail(`the document must fit within ${MAX_DESIGN_BYTES} bytes.`);
  object(value,'document',['format','schemaVersion','id','name','createdAt','updatedAt','revision',
    'repository','objective','preserve','existing','intended']);
  if (value.format !== 'cthru-diagram') fail('document.format must be cthru-diagram.');
  if (value.schemaVersion !== 1) fail(`schema version ${value.schemaVersion} is not supported.`);
  id(value.id,'document.id');
  text(value.name,'document.name',{empty:false,maximum:2_000});
  for (const key of ['createdAt','updatedAt']) {
    text(value[key],`document.${key}`,{empty:false,maximum:100});
    if (!Number.isFinite(Date.parse(value[key]))) fail(`document.${key} must be an ISO date-time.`);
  }
  integer(value.revision,'document.revision',1);
  const required = ['id','name','snapshotRevision','stateRevision'];
  const hashes = ['remote','anchor','localId'];
  object(value.repository,'document.repository',[...required,...hashes,'anchorKind'],required);
  for (const key of hashes) {
    const hash = value.repository[key];
    if (hash !== undefined && (typeof hash !== 'string' || !/^sha256:[\da-f]{64}$/.test(hash)))
      fail('Invalid repository ' + key + ' fingerprint.');
  }
  if (value.repository.anchorKind !== undefined && value.repository.anchorKind !== 'package-layout')
    fail('Invalid repository anchor type.');
  id(value.repository.id,'document.repository.id');
  text(value.repository.name,'document.repository.name',{empty:false,maximum:2_000});
  id(value.repository.snapshotRevision,'document.repository.snapshotRevision');
  id(value.repository.stateRevision,'document.repository.stateRevision');
  text(value.objective,'document.objective');
  text(value.preserve,'document.preserve');
  side(value.existing,'document.existing');
  object(value.intended,'document.intended',['nodes','edges']);
  graph(value.intended,'document.intended',false);
  const beforeNodes = new Set(value.existing.nodes.map(n => n.id));
  const beforeEdges = new Set(value.existing.edges.map(e => e.id));
  if (value.intended.edges.some(e => beforeNodes.has(e.id)) || value.intended.nodes.some(n => beforeEdges.has(n.id)))
    fail('An ID cannot change between an arrow and a shape.');
  const doc = JSON.parse(serialized);
  for (const edge of doc.existing.edges) if (edge.references) edge.referenceCount ??= edge.references.length;
  return doc;
}

function addLines(parts,label,values) {
  if (Array.isArray(values) && values.length) parts.push(`${label}: ${values.slice(0,20).join(', ')}`);
}

function detail(item) {
  const role = item.role?.stale ? null : item.role;
  const parts = [item.detail === item.path ? '' : item.detail, role?.responsibility, item.contract?.description].filter(Boolean);
  const contract = item.contract ?? role ?? {};
  if (contract.operation) parts.push('Operation: ' + contract.operation);
  addLines(parts,'Inputs',contract.inputs);
  addLines(parts,'Outputs',contract.outputs);
  addLines(parts,'Effects',contract.effects);
  addLines(parts,'Errors',contract.errors);
  return [...new Set(parts.map(value => String(value).trim()).filter(Boolean))].join('\n').slice(0,MAX_TEXT);
}

function sources(item,diagram,paths) {
  const result = [], seen = new Set();
  const candidates = [...item.evidence ?? [],...(item.role?.stale ? [] : item.role?.evidence ?? [])];
  if (!candidates.length) candidates.push(...diagram.evidence ?? []);
  for (const ref of item.refs ?? [])
    candidates.push({fileId:ref.sourceId,startLine:ref.line,endLine:ref.line});
  for (const ref of candidates) {
    const path = ref.path ?? paths.get(ref.fileId);
    if (!path || !Number.isInteger(ref.startLine) || !Number.isInteger(ref.endLine)) continue;
    const key = `${path}\0${ref.startLine}\0${ref.endLine}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({path,startLine:ref.startLine,endLine:ref.endLine});
    if (result.length === MAX_EVIDENCE) break;
  }
  return result;
}

function portableItem(item,type,diagram,paths) {
  const result = {
    id:String(item.id), kind:String(item.kind || (type === 'node' ? 'component' : 'relationship')),
    label:String(item.label ?? ''), detail:detail(item),
  };
  if (type === 'node') {
    result.members = (item.members ?? []).slice(0,MAX_MEMBERS).map(String);
    if (item.path && item.path !== '.') result.path = item.path;
  } else {
    Object.assign(result,{source:String(item.source),target:String(item.target)});
    if (item.refs?.length) {
      result.referenceCount = item.refs.length;
      result.references = item.refs.slice(0, MAX_EVIDENCE).filter(ref => paths.has(ref.sourceId)).map(ref => ({
        path:paths.get(ref.sourceId), line:ref.line, specifier:ref.specifier,
        bindings:ref.bindingNames ?? (ref.bindings ?? []).map(b =>
          typeof b === 'string' ? b : b.imported ?? b.name ?? b.local).filter(Boolean),
        ...(paths.has(ref.targetId) && {targetPath:paths.get(ref.targetId)}),
      }));
    }
  }
  const cited = sources(item,diagram,paths);
  if (cited.length) result.evidence = cited;
  return result;
}

/** Start an intended diagram as an editable copy while retaining the observed baseline. */
export function newDiagramDesign(diagram,view,repository) {
  if (!diagramFits(diagram)) fail('Choose a smaller scope or start with the current page.');
  const now = new Date().toISOString();
  const paths = new Map((view.snapshot.files ?? []).map(file => [file.id,file.path]));
  const existing = {
    id:String(diagram.id), kind:String(diagram.kind), title:String(diagram.title),
    basis:String(diagram.basis || 'extracted'), stale:Boolean(diagram.stale),
    notes:(diagram.notes ?? []).slice(0,MAX_NOTES).map(String),
    origin:diagram.agent ? 'agent' : diagram.id === 'blank' ? 'blank'
      : diagram.sourcePath ? 'source' : diagram.id.startsWith('structure-') ? 'structure' : 'investigation',
    ...(diagram.sourcePath && {sourcePath:diagram.sourcePath}),
    nodes:diagram.nodes.map(item => portableItem(item,'node',diagram,paths)),
    edges:diagram.edges.map(item => portableItem(item,'edge',diagram,paths)),
  };
  const intended = {
    nodes:existing.nodes.map(({evidence: _evidence,...item}) => structuredClone(item)),
    edges:existing.edges.map(({evidence, references, referenceCount, ...item}) => structuredClone(item)),
  };
  return validateDiagramDesign({
    format:'cthru-diagram', schemaVersion:1, id:'diagram-design:' + crypto.randomUUID(),
    name:diagram.title + ' plan', createdAt:now, updatedAt:now, revision:1,
    repository:repository ?? {id:view.repositoryId,name:view.snapshot.name,snapshotRevision:view.snapshot.revision,
      stateRevision:view.stateRevision},
    objective:'', preserve:'', existing, intended,
  });
}

export function diagramDesignText(design) {
  const formatted = JSON.stringify(validateDiagramDesign(design),null,2) + '\n';
  const bytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(formatted).length : formatted.length * 2;
  if (bytes > MAX_DESIGN_BYTES) fail('the formatted diagram design is larger than 2 MiB and cannot be reopened.');
  return formatted;
}
