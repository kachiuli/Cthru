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

// Reuse snapshot-aware reads. Never accept file paths or source text from the client.
export async function sourceDiagrams(snapshot, {kind, fileId, symbolId}) {
  const file = snapshot.files.find(entry => entry.id === fileId);
  if (!file || !diagramSource(kind, file))
    throw new Error('Choose an available source file for this diagram.');
  if (symbolId && !file.symbols.some(symbol => symbol.id === symbolId))
    throw new Error('The selected declaration is unavailable in this file. Reload the map.');
  const text = await readSource(snapshot, file.path);
  const diagrams = extractDiagramFacts({kind, file, text, symbolId});
  return diagrams.length ? {diagrams} : {diagrams,notice:emptyNotice(kind,file,symbolId)};
}
