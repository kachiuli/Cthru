import {sourceDiagrams} from './source-diagrams.js';

const supportedKinds = new Set(['class','entity','deployment','activity','state']);

function row(change, status, reason, evidence = []) {
  return {id:change.id,type:change.type,status,reason,evidence};
}

function memberRequirements(planned, baseline, actual) {
  const members = new Set(actual.members ?? []);
  if (!(planned.members ?? []).every(member => members.has(member))) return false;
  const removed = (baseline?.members ?? []).filter(member => !(planned.members ?? []).includes(member));
  return removed.every(member => !members.has(member));
}

function nodeCandidates(planned, actual, baseline = null, allowPlaceholder = false) {
  const matches = actual.nodes.filter(item => item.label === planned.label && item.kind === planned.kind &&
    memberRequirements(planned,baseline,item) && (allowPlaceholder ||
      !/declaration has not been located/i.test(item.detail ?? '')));
  const byIdentity = matches.filter(item => item.id === planned.id);
  if (byIdentity.length === 1) return byIdentity;
  return matches;
}

function edgeCandidates(planned, plannedGraph, actual, allowPlaceholder) {
  const source = plannedGraph.nodes.find(item => item.id === planned.source);
  const target = plannedGraph.nodes.find(item => item.id === planned.target);
  if (!source || !target) return [];
  // An endpoint's field edits do not remove an existing relationship.
  const ids = node => nodeCandidates({...node,members:[]},actual,null,allowPlaceholder).map(item => item.id);
  const sources = ids(source);
  const targets = ids(target);
  return actual.edges.filter(item => sources.includes(item.source) && targets.includes(item.target) &&
    item.kind === planned.kind && item.label === planned.label);
}

function itemCandidates(item, graph, actual, type, baselineGraph = null, allowPlaceholder = false) {
  const baseline = baselineGraph?.nodes.find(saved => saved.id === item.id);
  return type === 'node' ? nodeCandidates(item,actual,baseline,allowPlaceholder)
    : edgeCandidates(item,graph,actual,allowPlaceholder);
}

function portableEvidence(items, paths) {
  const result = [], seen = new Set();
  for (const item of items) for (const ref of item.evidence ?? []) {
    const path = ref.path ?? paths.get(ref.fileId);
    if (!path || !Number.isInteger(ref.startLine) || !Number.isInteger(ref.endLine)) continue;
    const key = `${path}\0${ref.startLine}\0${ref.endLine}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({path,startLine:ref.startLine,endLine:ref.endLine});
  }
  return result.slice(0,20);
}

function sourcePath(doc) {
  const paths = new Set();
  if (doc.existing.sourcePath) paths.add(doc.existing.sourcePath);
  for (const item of [...doc.existing.nodes,...doc.existing.edges])
    for (const ref of item.evidence ?? []) if (ref.path) paths.add(ref.path);
  return paths.size === 1 ? [...paths][0] : null;
}

function changedResult(change, doc, actual, paths, complete) {
  const beforeGraph = doc.existing, afterGraph = doc.intended;
  const before = beforeGraph[change.type === 'node' ? 'nodes' : 'edges'].find(item => item.id === change.id);
  const after = afterGraph[change.type === 'node' ? 'nodes' : 'edges'].find(item => item.id === change.id);
  const original = change.type === 'node' && change.action === 'removed' ? {...before,members:[]} : before;
  const beforeMatches = original ? itemCandidates(original,beforeGraph,actual,change.type,null,true) : [];
  const afterMatches = after ? itemCandidates(after,afterGraph,actual,change.type,beforeGraph,false) : [];
  const evidence = portableEvidence(afterMatches.length ? afterMatches : beforeMatches,paths);
  const noun = change.type === 'node' ? 'shape' : 'relationship';
  if (afterMatches.length > 1 || beforeMatches.length > 1)
    return row(change,'review',`More than one current ${noun} matches this requirement. Choose a source path or inspect the candidates.`,evidence);
  if (change.action === 'added') {
    if (!afterMatches.length) return row(change,'outstanding',`The intended ${noun} was not found in the cited source.`,evidence);
    if (after?.detail) return row(change,'partial',`The ${noun} exists structurally. Its intended responsibility or behavior still needs review.`,evidence);
    return row(change,'matched',`The intended ${noun} is present in the current source.`,evidence);
  }
  if (change.action === 'removed' && !beforeMatches.length && !complete)
    return row(change,'review',`The extracted diagram is incomplete, so absence cannot confirm removal of this ${noun}.`,evidence);
  if (change.action === 'removed') return beforeMatches.length
    ? row(change,'outstanding',`The original ${noun} is still present.`,evidence)
    : row(change,'matched',`The original ${noun} is absent from the fully parsed source diagram.`,evidence);
  if (afterMatches.length && beforeMatches.length && (change.action === 'moved' ||
      (change.type === 'node' && before.label !== after.label)))
    return row(change,'conflicting',change.type === 'node'
      ? 'Both the original and proposed names remain in the source.'
      : 'The intended route exists, but the original relationship is also still present.',evidence);
  if (afterMatches.length) {
    if (after?.detail !== before?.detail)
      return row(change,'partial',`The structural ${noun} matches. The changed responsibility or behavior needs source-backed assessment.`,evidence);
    return row(change,'matched',`The current source matches the intended ${noun}.`,evidence);
  }
  if (beforeMatches.length) return row(change,'outstanding',`The original ${noun} is still present and the intended form was not found.`,evidence);
  return row(change,'conflicting',`Neither the saved original nor the intended ${noun} can be matched unambiguously.`,evidence);
}

function preservationRows(doc, actual, paths, changedIds, complete) {
  const results = [];
  for (const type of ['node','edge']) {
    const key = type === 'node' ? 'nodes' : 'edges';
    const intended = new Map(doc.intended[key].map(item => [item.id,item]));
    for (const before of doc.existing[key]) {
      const after = intended.get(before.id);
      if (!after || changedIds.has(before.id)) continue;
      const matches = itemCandidates(before,doc.existing,actual,type,null,true);
      const change = {id:before.id,type,action:'preserve',summary:`Preserve “${before.label || before.id}”.`};
      if (matches.length === 1) results.push({...row(change,'matched','The unchanged item remains present.',
        portableEvidence(matches,paths)),action:'preserve',summary:change.summary});
      else if (!matches.length && !complete) results.push({...row(change,'review','The extracted diagram is incomplete, so this unchanged item cannot be checked.',[]),
        action:'preserve',summary:change.summary});
      else if (!matches.length) results.push({...row(change,'conflicting','An unchanged item from the saved baseline is missing.',[]),
        action:'preserve',summary:change.summary});
      else results.push({...row(change,'review','Several current items match this preservation requirement.',
        portableEvidence(matches,paths)),action:'preserve',summary:change.summary});
    }
  }
  return results;
}

/**
 * Conservatively compare a source-extracted diagram with the active checkout.
 * Behavioral and agent-authored views deliberately stay in review status.
 */
export async function verifyDiagramFacts(doc, state, changes) {
  const snapshot = state?.snapshot;
  const reviewOnly = reason => {
    const subjects = changes.length ? changes : [{id:doc.existing.id,type:'diagram',action:'preserve',summary:'Review the saved diagram.'}];
    return subjects.map(change => ({...row(change,'review',reason),
      ...(change.action === 'preserve' && {action:'preserve',summary:change.summary})}));
  };
  const fileLevel = ['class','entity','deployment'].includes(doc.existing.kind);
  const blankFile = doc.existing.origin === 'blank' && doc.existing.sourcePath && fileLevel;
  const unsupported = !supportedKinds.has(doc.existing.kind) ||
    (doc.existing.origin && doc.existing.origin !== 'source' && !blankFile) ||
    (!doc.existing.origin && !doc.existing.id.startsWith(`diagram:${doc.existing.kind}:`));
  if (!snapshot || unsupported) return reviewOnly(
    'This diagram contains behavioral or interpreted intent that deterministic source extraction cannot verify. Ask the coding agent to investigate it.');
  const path = sourcePath(doc);
  if (!path) return reviewOnly(
    'The saved baseline does not identify exactly one source file. Choose a source-backed diagram or add an explicit source path.');
  const file = snapshot.files.find(item => item.path === path);
  if (!file) return reviewOnly(
    `The saved source ${path} is missing from the current snapshot. Reconcile the file before judging implementation.`);
  let diagrams, notice;
  try { ({diagrams,notice} = await sourceDiagrams(snapshot,{kind:doc.existing.kind,fileId:file.id})); }
  catch (error) { return reviewOnly(`Cthru could not re-read ${path}: ${error.message}`); }
  const exact = diagrams.find(item => item.id === doc.existing.id);
  const fileDiagram = fileLevel && diagrams.length === 1 ? diagrams[0] : null;
  const actual = exact ?? fileDiagram;
  if (!actual) return reviewOnly(notice ||
    `The saved ${doc.existing.kind} diagram cannot be identified in ${path}. Its declaration may have moved or been removed; reconcile it before judging implementation.`);
  const complete = ![...actual.notes ?? [],...actual.nodes.map(node => node.detail)].some(note =>
    /\b(?:stopped|omitted|limit|exceed|partial|truncat)/i.test(note ?? ''));
  const paths = new Map(snapshot.files.map(entry => [entry.id,entry.path]));
  const results = changes.map(change => changedResult(change,doc,actual,paths,complete));
  return [...results,...preservationRows(doc,actual,paths,new Set(changes.map(change => change.id)),complete)];
}
