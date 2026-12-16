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

function item(value,path,type,current) {
  const fields = type === 'node' ? ['id','kind','label','detail','members']
    : ['id','kind','label','detail','source','target'];
  object(value,path,current ? [...fields,'evidence'] : fields,fields);
  id(value.id,`${path}.id`);
  text(value.kind,`${path}.kind`,{empty:false,maximum:200});
  text(value.label,`${path}.label`,{maximum:2_000});
  text(value.detail,`${path}.detail`);
  if (type === 'node') strings(value.members,`${path}.members`);
  else {
    id(value.source,`${path}.source`);
    id(value.target,`${path}.target`);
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
  object(value,path,['id','kind','title','basis','stale','notes','nodes','edges']);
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
  object(value.repository,'document.repository',['id','name','snapshotRevision','stateRevision']);
  id(value.repository.id,'document.repository.id');
  text(value.repository.name,'document.repository.name',{empty:false,maximum:2_000});
  id(value.repository.snapshotRevision,'document.repository.snapshotRevision');
  id(value.repository.stateRevision,'document.repository.stateRevision');
  text(value.objective,'document.objective');
  text(value.preserve,'document.preserve');
  side(value.existing,'document.existing');
  object(value.intended,'document.intended',['nodes','edges']);
  graph(value.intended,'document.intended',false);
  return JSON.parse(serialized);
}

function addLines(parts,label,values) {
  if (Array.isArray(values) && values.length) parts.push(`${label}: ${values.slice(0,20).join(', ')}`);
}

function detail(item,paths) {
  const role = item.role?.stale ? null : item.role;
  const parts = [item.detail, role?.responsibility, item.contract?.description].filter(Boolean);
  const contract = item.contract ?? role ?? {};
  if (contract.operation) parts.push('Operation: ' + contract.operation);
  addLines(parts,'Inputs',contract.inputs);
  addLines(parts,'Outputs',contract.outputs);
  addLines(parts,'Effects',contract.effects);
  addLines(parts,'Errors',contract.errors);
  if (item.refs?.length) {
    parts.push(`Saved reference context · ${item.refs.length} underlying reference${item.refs.length === 1 ? '' : 's'}.` +
      (item.refs.length > 5 ? ' Showing five examples.' : ''));
    for (const ref of item.refs.slice(0,5)) {
      const path = paths.get(ref.sourceId);
      if (path && Number.isInteger(ref.line))
        parts.push(`${path}:${ref.line} imports ${ref.specifier || 'a dependency'}.`);
    }
  }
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

function portableItem(item,type,diagram,paths,current) {
  const result = {
    id:String(item.id), kind:String(item.kind || (type === 'node' ? 'component' : 'relationship')),
    label:String(item.label ?? ''), detail:detail(item,paths),
  };
  if (type === 'node') result.members = (item.members ?? []).slice(0,MAX_MEMBERS).map(String);
  else Object.assign(result,{source:String(item.source),target:String(item.target)});
  if (current) {
    const cited = sources(item,diagram,paths);
    if (cited.length) result.evidence = cited;
  }
  return result;
}

/** Start an intended diagram as an editable copy while retaining the observed baseline. */
export function newDiagramDesign(diagram,view) {
  if (!diagramFits(diagram)) fail('Choose a smaller scope or start with the current page.');
  const now = new Date().toISOString();
  const paths = new Map((view.snapshot.files ?? []).map(file => [file.id,file.path]));
  const existing = {
    id:String(diagram.id), kind:String(diagram.kind), title:String(diagram.title),
    basis:String(diagram.basis || 'extracted'), stale:Boolean(diagram.stale),
    notes:(diagram.notes ?? []).slice(0,MAX_NOTES).map(String),
    nodes:diagram.nodes.map(item => portableItem(item,'node',diagram,paths,true)),
    edges:diagram.edges.map(item => portableItem(item,'edge',diagram,paths,true)),
  };
  const intended = {
    nodes:existing.nodes.map(({evidence: _evidence,...item}) => structuredClone(item)),
    edges:existing.edges.map(({evidence: _evidence,...item}) => structuredClone(item)),
  };
  return validateDiagramDesign({
    format:'cthru-diagram', schemaVersion:1, id:'diagram-design:' + crypto.randomUUID(),
    name:diagram.title + ' plan', createdAt:now, updatedAt:now, revision:1,
    repository:{id:view.repositoryId,name:view.snapshot.name,snapshotRevision:view.snapshot.revision,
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
