import {dependencyBindingNames,isNodeEntry} from '../dependency-description.js';

const STRUCTURAL_KINDS = new Set([
  'import','type','re-export','dynamic-import','require','process','worker','uncertain','stylesheet',
]);

function incomplete(snapshot) {
  const coverage = snapshot.coverage ?? {};
  return snapshot.analysisComplete === false || Boolean(coverage.inventoryTruncated || coverage.partialParsedFiles ||
    coverage.skippedByLimit || coverage.skippedByError);
}

function buildIndexes(state) {
  const snapshot = state.snapshot ?? state;
  const files = new Map((snapshot.files ?? []).map(file => [file.id,file]));
  const edgesBySourcePath = new Map();
  for (const edge of snapshot.edges ?? []) {
    const path = files.get(edge.sourceId)?.path;
    if (!path) continue;
    const edges = edgesBySourcePath.get(path) ?? [];
    edges.push(edge);
    edgesBySourcePath.set(path,edges);
  }
  return {
    snapshot,
    files,
    fileIdsByPath:new Map((snapshot.files ?? []).map(file => [file.path,file.id])),
    edgesBySourcePath,
    components:new Map((snapshot.components ?? []).map(item => [item.id,item])),
    packages:new Map((snapshot.packages ?? []).map(item => [item.id,item])),
    groups:new Map((state.agentAnalysis?.groups ?? []).filter(group => !group.stale).map(group => [group.id,group])),
    partial:incomplete(snapshot),
  };
}

function filePath(edge,side,indexes) {
  return indexes.files.get(side === 'source' ? edge.sourceId : edge.targetId)?.path ?? null;
}

function evidenceFor(edges,indexes) {
  const result = [], seen = new Set();
  for (const edge of edges) {
    const path = filePath(edge,'source',indexes);
    if (!path || !Number.isInteger(edge.line) || seen.has(path + ':' + edge.line)) continue;
    seen.add(path + ':' + edge.line);
    result.push({path,startLine:edge.line,endLine:edge.line});
    if (result.length === 20) break;
  }
  return result;
}

function scope(node,indexes) {
  if (!node) return {known:false,contains:() => false};
  const file = indexes.files.get(node.id);
  const area = indexes.components.get(node.id) ?? indexes.packages.get(node.id) ?? indexes.groups.get(node.id);
  const explicit = node.path || file?.path || area?.path;
  const ids = new Set(area?.fileIds ?? (file ? [file.id] : []));
  if (explicit === '.' && ids.size)
    return {known:true,path:explicit,contains:candidate => ids.has(indexes.fileIdsByPath.get(candidate))};
  if (explicit) {
    const clean = explicit.replace(/\/$/,'');
    return {known:true,path:clean,contains:candidate => Boolean(candidate &&
      (candidate === clean || candidate.startsWith(clean + '/')))};
  }
  if (ids.size) return {known:true,contains:candidate => ids.has(indexes.fileIdsByPath.get(candidate))};
  return {known:false,contains:() => false};
}

function nodeExists(node,indexes) {
  if (!node) return false;
  if (node.path) {
    const area = scope(node,indexes);
    return area.known && [...indexes.files.values()].some(file => area.contains(file.path));
  }
  if (indexes.files.has(node.id) || indexes.components.has(node.id) || indexes.packages.has(node.id) || indexes.groups.has(node.id))
    return true;
  const area = scope(node,indexes);
  return area.known && [...indexes.files.values()].some(file => area.contains(file.path));
}

function bindingOverlap(reference,edge) {
  const wanted = reference?.bindings ?? [];
  const present = dependencyBindingNames(edge);
  if (wanted.length) return wanted.some(name => present.includes(name));
  return reference?.specifier ? reference.specifier === edge.specifier : true;
}

function missingReferenceParts(reference,edges) {
  const wanted = reference?.bindings ?? [];
  if (!wanted.length) return edges.length ? 0 : 1;
  return wanted.filter(name => !edges.some(edge => dependencyBindingNames(edge).includes(name))).length;
}

function referenceCandidates(reference,indexes) {
  return (indexes.edgesBySourcePath.get(reference.path) ?? []).filter(edge => bindingOverlap(reference,edge));
}

function sourceAvailable(reference,indexes) {
  const file = indexes.files.get(indexes.fileIdsByPath.get(reference.path));
  return Boolean(file && (!file.analysisStatus || file.analysisStatus === 'parsed'));
}

function referenceTargetMatches(edge,reference,node,indexes) {
  const target = filePath(edge,'target',indexes);
  return reference.targetPath ? target === reference.targetPath : endpointMatches(edge,'target',node,indexes);
}

function edgesFromScope(node,indexes) {
  const source = scope(node,indexes);
  if (!source.known) return [];
  const result = [];
  for (const [path,edges] of indexes.edgesBySourcePath)
    if (source.contains(path)) result.push(...edges);
  return result;
}

function endpointMatches(edge,side,node,indexes) {
  const path = filePath(edge,side,indexes);
  return Boolean(path && scope(node,indexes).contains(path));
}

function kindMatches(kind,edge) {
  if (kind === 'stylesheet') return edge.moduleLoad === 'asset';
  if (kind === 'type') return Boolean(edge.typeOnly || edge.moduleLoad === 'erased');
  if (kind === 're-export') return edge.kind === 're-export' && edge.moduleLoad === 'runtime' && !edge.typeOnly;
  if (kind === 'dynamic-import' || kind === 'require' || isNodeEntry(kind))
    return edge.kind === kind && edge.moduleLoad === 'runtime' && !edge.typeOnly;
  if (kind === 'uncertain') return edge.moduleLoad === 'uncertain';
  // The live component view groups these loading forms under one import arrow.
  if (kind === 'import') return ['import','dynamic-import','require'].includes(edge.kind) &&
    edge.moduleLoad === 'runtime' && !edge.typeOnly;
  return false;
}

function references(edge) {
  return Array.isArray(edge?.references) ? edge.references : [];
}

function compareRoutes(old,next,refs,indexes) {
  const {newNodes,oldNodes} = indexes;
  const destination = scope(newNodes.get(next.target),indexes);
  const original = scope(oldNodes.get(old.target),indexes);
  const sourceMoved = old.source !== next.source;
  const intendedSourceEdges = sourceMoved ? edgesFromScope(newNodes.get(next.source),indexes) : null;
  const checks = refs.map(ref => {
    const prior = referenceCandidates(ref,indexes);
    const proposed = sourceMoved ? intendedSourceEdges.filter(edge => bindingOverlap(ref,edge)) : prior;
    const current = proposed.filter(edge => edge.resolution === 'internal' && kindMatches(next.kind,edge) &&
      destination.contains(filePath(edge,'target',indexes)));
    return {
      current, complete:missingReferenceParts(ref,current) === 0,
      old:prior.filter(edge => edge.resolution === 'internal' && kindMatches(old.kind,edge) &&
        original.contains(filePath(edge,'target',indexes))),
      uncertain:[...proposed,...prior].some(edge => edge.resolution !== 'internal' || edge.moduleLoad === 'uncertain'),
    };
  });
  const atNew = checks.flatMap(check => check.current), atOld = checks.flatMap(check => check.old);
  return {checks,atNew,atOld,evidence:evidenceFor([...atNew,...atOld],indexes)};
}

function changeResult(change,indexes) {
  const {oldNodes,newNodes,oldEdges,newEdges} = indexes;
  const old = change.type === 'node' ? oldNodes.get(change.id) : oldEdges.get(change.id);
  const next = change.type === 'node' ? newNodes.get(change.id) : newEdges.get(change.id);
  const base = {id:change.id,type:change.type,action:change.action,summary:change.summary,evidence:[]};
  if (change.type === 'node') {
    if (change.action === 'removed') {
      if (!scope(old,indexes).known)
        return {...base,status:'review',reason:'This saved area has no stable physical path, so its removal needs agent review.'};
      if (nodeExists(old,indexes)) return {...base,status:'outstanding',reason:'The original structural area is still present.'};
      return indexes.partial
        ? {...base,status:'review',reason:'The area was not found, but scan coverage is incomplete.'}
        : {...base,status:'matched',reason:'The original structural area is absent from the current scan.'};
    }
    if (change.action === 'added') {
      if (!next?.path) return {...base,status:'review',reason:'Set a repository-relative path before Cthru can match this proposed area.'};
      if (nodeExists(next,indexes)) return next.detail
        ? {...base,status:'partial',reason:`The current scan contains ${next.path}, but the proposed responsibility still needs source-backed review.`}
        : {...base,status:'matched',reason:`The current scan contains ${next.path}.`};
      return indexes.partial
        ? {...base,status:'review',reason:`${next.path} was not found, but scan coverage is incomplete.`}
        : {...base,status:'outstanding',reason:`The current scan does not contain ${next.path}.`};
    }
    return {...base,status:'review',reason:'A changed responsibility or label needs source-backed agent review.'};
  }

  const structural = change.action === 'added' ? STRUCTURAL_KINDS.has(next?.kind)
    : change.action === 'removed' ? STRUCTURAL_KINDS.has(old?.kind)
      : STRUCTURAL_KINDS.has(old?.kind) && STRUCTURAL_KINDS.has(next?.kind);
  if (!structural)
    return {...base,status:'review',reason:'This relationship type requires source-backed agent review.'};
  const refs = references(old);
  if (change.action === 'removed') {
    if (refs.some(ref => !sourceAvailable(ref,indexes)))
      return {...base,status:'review',reason:'The source file was not fully parsed in this scan, so removal cannot be confirmed.'};
    const candidates = refs.flatMap(ref => referenceCandidates(ref,indexes));
    const resolved = candidates.filter(edge =>
      edge.resolution === 'internal' && kindMatches(old.kind,edge) &&
      endpointMatches(edge,'target',oldNodes.get(old.target),indexes));
    if (resolved.length) return {...base,status:'outstanding',reason:'At least one selected dependency is still resolved.',
      evidence:evidenceFor(resolved,indexes)};
    if (!refs.length || old.referenceCount > refs.length)
      return {...base,status:'review',reason:'The saved diagram does not contain every source reference needed to confirm this removal.'};
    if (indexes.partial || candidates.some(edge => edge.resolution !== 'internal' || edge.moduleLoad === 'uncertain'))
      return {...base,status:'review',reason:'The dependency is unresolved or scan coverage is incomplete, so removal cannot be confirmed.'};
    return {...base,status:'matched',reason:'The selected dependency is absent from the current scan.'};
  }
  if (change.action === 'moved') {
    if (!refs.length || old.referenceCount > refs.length)
      return {...base,status:'review',reason:'The saved diagram does not contain every selected source reference needed to confirm this redirect.'};
    const sourceMoved = old.source !== next.source;
    if (refs.some(ref => !sourceAvailable(ref,indexes) && (!sourceMoved || indexes.partial || indexes.fileIdsByPath.has(ref.path))))
      return {...base,status:'review',reason:'The source file was not fully parsed in this scan, so the redirect cannot be confirmed.'};
    if (!scope(newNodes.get(next.target),indexes).known)
      return {...base,status:'review',reason:'Set a repository-relative path on the intended destination before Cthru can verify the redirect.'};
    if (!scope(newNodes.get(next.source),indexes).known)
      return {...base,status:'review',reason:'Set a repository-relative path on the intended source before Cthru can verify the redirect.'};
    const {checks,atNew,atOld,evidence} = compareRoutes(old,next,refs,indexes);
    const allNew = checks.every(check => check.complete);
    const anyOld = checks.some(check => check.old.length);
    if (atNew.length && anyOld)
      return {...base,status:'conflicting',reason:'The selected dependency reaches both the intended and original destinations.',evidence};
    if (allNew) {
      if (next.kind !== 'uncertain' && checks.some(check => check.uncertain))
        return {...base,status:'review',reason:'The intended route exists, but an unresolved or runtime-uncertain reference may still preserve another route.',evidence};
      const semanticEdit = old.label !== next.label || old.detail !== next.detail;
      return semanticEdit
        ? {...base,status:'partial',reason:'Every selected dependency follows the intended route, but its changed description still needs source-backed review.',evidence}
        : {...base,status:'matched',reason:'Every selected dependency resolves from the intended source to the intended destination.',evidence};
    }
    if (atNew.length) return {...base,status:'partial',reason:'Only some selected dependencies reach the intended destination.',evidence};
    if (anyOld) return {...base,status:'outstanding',reason:'At least one selected dependency still resolves to the original destination.',evidence};
    return indexes.partial || checks.some(check => check.uncertain)
      ? {...base,status:'review',reason:'The selected dependency is unavailable or unresolved in an incomplete scan.'}
      : {...base,status:'outstanding',reason:'No matching dependency reaches the intended destination.'};
  }
  if (change.action === 'added') {
    const from = scope(newNodes.get(next.source),indexes), to = scope(newNodes.get(next.target),indexes);
    if (!from.known || !to.known)
      return {...base,status:'review',reason:'Set repository-relative paths on both endpoints before Cthru can verify this relationship.'};
    const candidates = (indexes.snapshot.edges ?? []).filter(edge => edge.resolution === 'internal' &&
      from.contains(filePath(edge,'source',indexes)) && to.contains(filePath(edge,'target',indexes)) && kindMatches(next.kind,edge));
    if (!candidates.length) return indexes.partial
      ? {...base,status:'review',reason:'No matching route was found, but scan coverage is incomplete.'}
      : {...base,status:'outstanding',reason:'No structural dependency connects the intended endpoints.'};
    const operation = String(next.label ?? '').trim();
    const named = operation ? candidates.filter(edge => dependencyBindingNames(edge).includes(operation)) : candidates;
    if (!named.length) return {...base,status:'partial',reason:'The endpoints are connected, but the named dependency needs confirmation.',
      evidence:evidenceFor(candidates,indexes)};
    const evidence = evidenceFor(named,indexes);
    if (next.detail) return {...base,status:'partial',reason:'The route exists, but its proposed contract still needs review.',evidence};
    return {...base,status:'matched',reason:operation ? `The current scan contains the ${operation} dependency.` :
      'The intended structural dependency connects these areas.',evidence};
  }
  if (change.action === 'changed' && old.kind !== next.kind && refs.length) {
    if (old.referenceCount > refs.length)
      return {...base,status:'review',reason:'The saved diagram does not contain every selected source reference needed to confirm this dependency-kind change.'};
    if (refs.some(ref => !sourceAvailable(ref,indexes)))
      return {...base,status:'review',reason:'The source file was not fully parsed in this scan, so the dependency kind cannot be confirmed.'};
    const {checks,atNew,atOld,evidence} = compareRoutes(old,next,refs,indexes);
    if (checks.every(check => check.complete) && !checks.some(check => check.old.length)) {
      if (next.kind !== 'uncertain' && checks.some(check => check.uncertain))
        return {...base,status:'review',reason:'The intended dependency kind exists, but another unresolved or runtime-uncertain reference remains.',evidence};
      const semanticEdit = old.label !== next.label || old.detail !== next.detail;
      return semanticEdit
        ? {...base,status:'partial',reason:'The structural dependency kind matches, but its description still needs source-backed review.',evidence}
        : {...base,status:'matched',reason:'Every selected dependency has the intended structural kind.',evidence};
    }
    if (atNew.length && atOld.length)
      return {...base,status:'conflicting',reason:'Both the original and intended dependency kinds remain.',evidence};
    if (atOld.length) return {...base,status:'outstanding',reason:'The selected dependency still has its original kind.',evidence};
    if (atNew.length)
      return {...base,status:'partial',reason:'Only some selected dependencies have the intended structural kind.',evidence};
    return indexes.partial || checks.some(check => check.uncertain)
      ? {...base,status:'review',reason:'The dependency kind is unavailable or unresolved in an incomplete scan.'}
      : {...base,status:'outstanding',reason:'The intended dependency kind was not found.'};
  }
  return {...base,status:'review',reason:'Description or contract changes need source-backed agent review.'};
}

function preservation(doc,indexes,changedIds) {
  const rows = [];
  for (const edge of doc.existing.edges) {
    if (changedIds.has(edge.id) || !STRUCTURAL_KINDS.has(edge.kind)) continue;
    const source = indexes.oldNodes.get(edge.source);
    const target = indexes.oldNodes.get(edge.target);
    const summary = `Preserve “${edge.label || edge.kind}” from ${source.label} → ${target.label}.`;
    const refs = references(edge);
    if (!refs.length) {
      rows.push({id:edge.id,type:'edge',action:'preserve',summary,
        status:'review',reason:'This older diagram lacks individual source references. Check the original route in source.',evidence:[]});
      continue;
    }
    if (refs.some(ref => !sourceAvailable(ref,indexes))) {
      rows.push({id:edge.id,type:'edge',action:'preserve',summary,
        status:'review',reason:'The source file was not fully parsed in this scan, so preservation cannot be confirmed.',evidence:[]});
      continue;
    }
    const matches = refs.map(ref => ({ref,candidates:referenceCandidates(ref,indexes)}));
    const foundByReference = matches.map(({ref,candidates}) => ({ref,found:candidates.filter(current =>
      current.resolution === 'internal' && kindMatches(edge.kind,current) &&
      referenceTargetMatches(current,ref,indexes.newNodes.get(edge.target),indexes))}));
    const found = foundByReference.flatMap(item => item.found);
    const missing = foundByReference.reduce((count,{ref,found}) => count + missingReferenceParts(ref,found),0);
    const base = {id:edge.id,type:'edge',action:'preserve',summary,
      evidence:evidenceFor(missing ? matches.flatMap(item => item.candidates) : found,indexes)};
    if (!missing && edge.referenceCount > refs.length)
      rows.push({...base,status:'partial',reason:'The saved reference sample is preserved, but this aggregate contains additional references.'});
    else if (!missing) rows.push({...base,status:'matched',reason:'All saved dependency references still resolve to their original destination.'});
    else if (indexes.partial || matches.flatMap(item => item.candidates).some(current =>
      current.resolution !== 'internal' || current.moduleLoad === 'uncertain'))
      rows.push({...base,status:'review',reason:'Some saved dependency references are missing or unresolved in an incomplete scan.'});
    else rows.push({...base,status:'conflicting',reason:`${missing} selected dependency part${missing === 1 ? '' : 's'} no longer reaches the preserved destination.`});
  }
  return rows;
}

function disconnectedNodePreservation(doc,indexes,changedIds) {
  const intended = new Map(doc.intended.nodes.map(node => [node.id,node]));
  const connected = new Set([...doc.existing.edges,...doc.intended.edges]
    .flatMap(edge => [edge.source,edge.target]));
  const rows = [];
  for (const node of doc.existing.nodes) {
    const next = intended.get(node.id);
    if (!next || changedIds.has(node.id) || connected.has(node.id)) continue;
    const base = {id:node.id,type:'node',action:'preserve',summary:`Preserve “${node.label || node.id}”.`,evidence:[]};
    if (nodeExists(next,indexes)) {
      rows.push({...base,status:'matched',reason:'This unchanged standalone area is still present in the current scan.'});
      continue;
    }
    if (!next.path) {
      rows.push({...base,status:'review',reason:'This standalone area has no stable physical path, so its preservation needs agent review.'});
      continue;
    }
    rows.push(indexes.partial
      ? {...base,status:'review',reason:'This standalone area was not found, but scan coverage is incomplete.'}
      : {...base,status:'conflicting',reason:`The preserved standalone area at ${next.path} is missing from the current scan.`});
  }
  return rows;
}

/** Verify structural diagram requirements against one full Cthru workspace state. */
export function verifyDiagramStructure(doc,state,changes = []) {
  const byId = items => new Map(items.map(item => [item.id,item]));
  const indexes = {...buildIndexes(state),
    oldNodes:byId(doc.existing.nodes),newNodes:byId(doc.intended.nodes),
    oldEdges:byId(doc.existing.edges),newEdges:byId(doc.intended.edges)};
  const changedIds = new Set(changes.map(change => change.id));
  return [...changes.map(change => changeResult(change,indexes)),
    ...preservation(doc,indexes,changedIds),...disconnectedNodePreservation(doc,indexes,changedIds)];
}
