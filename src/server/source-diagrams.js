import { readSource } from '../scanner.js';
import { diagramSource } from '../diagram-sources.js';
import { extractDiagramFacts } from '../analysis/diagram-facts.js';

const diagramNames = {
  class:'UML class diagram', activity:'activity diagram', state:'state machine diagram',
  entity:'entity relationship diagram', deployment:'deployment diagram',
};

function emptyNotice(kind, file, symbolId) {
  const subject = symbolId ? 'the selected declaration in ' + file.path : file.path;
  return `Cthru could not draw a ${diagramNames[kind] ?? kind + ' diagram'} for ${subject}. ` +
    'The source was read, but it has no supported declarations, exceeds a diagram limit, or uses syntax Cthru does not model.';
}

// One hop only. Missing, ambiguous, stale or expensive types leave the
// switch domain unknown rather than blocking diagrams for the current file.
async function stateTypeSources(snapshot, fileId) {
  const names = new Set(), duplicates = new Set(), targets = new Map();
  for (const edge of snapshot.edges ?? []) {
    if (edge.sourceId !== fileId || edge.kind !== 'import') continue;
    for (const binding of edge.bindings ?? []) {
      // The scanner stores only name when the local and imported names match.
      const {local = binding.name, imported = binding.name} = binding;
      if (!local || !imported) continue;
      if (names.has(local)) duplicates.add(local);
      names.add(local);
      if (!edge.typeOnly || edge.resolutionKind !== 'relative' || !edge.targetId) continue;
      if (!targets.has(edge.targetId)) targets.set(edge.targetId, []);
      targets.get(edge.targetId).push({local, imported});
    }
  }
  const sources = [];
  for (const [id, bindings] of [...targets].slice(0,4)) {
    const file = snapshot.files.find(f => f.id === id);
    if (file?.analysisStatus !== 'parsed' || file.size > 128 * 1024) continue;
    const text = await readSource(snapshot, file.path).catch(() => null);
    if (text !== null) sources.push({file, text, bindings:bindings.filter(b => !duplicates.has(b.local))});
  }
  return sources;
}

// Reuse snapshot-aware reads. Never accept file paths or source text from the client.
export async function sourceDiagrams(snapshot, {kind, fileId, symbolId}) {
  const file = snapshot.files.find(entry => entry.id === fileId);
  if (!file || !diagramSource(kind, file))
    throw new Error('Choose an available source file for this diagram.');
  if (symbolId && !file.symbols.some(symbol => symbol.id === symbolId))
    throw new Error('The selected declaration is unavailable in this file. Reload the map.');
  const text = await readSource(snapshot, file.path);
  const typeSources = kind === 'state' ? await stateTypeSources(snapshot,fileId) : [];
  const diagrams = extractDiagramFacts({kind, file, text, symbolId, typeSources});
  return diagrams.length ? {diagrams} : {diagrams,notice:emptyNotice(kind,file,symbolId)};
}
