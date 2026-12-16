import { createHash } from 'node:crypto';
import { repositoryRemote } from './design-context.js';
import { readSource } from '../analysis/scanner.js';
import { selectionScope } from './query.js';
import { encodeCursor, searchSourceText, SEARCH_MATCH_LIMIT, SEARCH_MATCHES_BYTE_LIMIT } from './source-navigation.js';
import { AgentAnalysisError } from './agent-analysis.js';
import { SCANNER_VERSION } from '../scanner-version.js';

// Bound work even when there are no hits. A page can be empty with a continuation.
export async function searchArea(state, { literal, selectionId = 'repository', cursor }) {
  const { snapshot, repositoryId, stateRevision } = state;
  const pin = { repositoryId, snapshotRevision: snapshot.revision, inventoryRevision:snapshot.inventoryRevision ?? snapshot.revision,
    stateRevision, literal, selectionId };
  let index = 0, line = 1;
  if (cursor != null) {
    let saved;
    try {
      if (typeof cursor !== 'string' || cursor.length > 16384) throw Error();
      saved = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    } catch { throw new AgentAnalysisError('Invalid search cursor.', 'CURSOR_INVALID'); }
    if (saved?.mode !== 'area' || saved.version !== 1 || saved.literal !== literal || saved.selectionId !== selectionId)
      throw new AgentAnalysisError('Restart the search or repeat the same literal and selection.', 'CURSOR_MISMATCH');
    if (saved.inventoryRevision !== pin.inventoryRevision)
      throw new AgentAnalysisError('The inventory changed. Restart this search.', 'INVENTORY_STALE');
    if (saved.repositoryId !== repositoryId || saved.snapshotRevision !== pin.snapshotRevision || saved.stateRevision !== stateRevision)
      throw new AgentAnalysisError('The workspace changed. Restart this search.', 'STATE_STALE');
    ({ index, line } = saved);
  }
  // Also validate the literal when the selection is empty.
  searchSourceText({text:'', startLine:1,endLine:1},literal);
  const selected = selectionId === 'repository' ? null : selectionScope(state, {kind:'auto',id:selectionId});
  const files = snapshot.files.filter(f => !selected || selected.subjectFileIds.has(f.id));
  if (!Number.isSafeInteger(index) || index < 0 || index > files.length ||
      !Number.isSafeInteger(line) || line < 1 || line > 10000000)
    throw new AgentAnalysisError('Invalid search position.', 'CURSOR_INVALID');
  const matches = [], skipped = [];
  let bytes = 0, work = 0;
  search: for (let windows = 0; index < files.length && windows < 40; windows++) {
    const file = files[index];
    if (windows && work + file.size > 4 * 1024 * 1024) break;
    if (!file.readable) {
      skipped.push({path:file.path, reason:'Source access restricted or unsupported'});
      index++; line=1;
      continue;
    }
    const excerpt = await readSource(snapshot,file.id,line,line+399);
    work += file.size;
    const page = searchSourceText(excerpt,literal);
    for (const hit of page.matches) {
      const match = {path:file.path, fileId:file.id, ...hit};
      bytes += Buffer.byteLength(JSON.stringify(match)) + 1;
      if (matches.length >= SEARCH_MATCH_LIMIT || bytes > SEARCH_MATCHES_BYTE_LIMIT) {
        if (!matches.length) throw new Error('Source path exceeds the search page limit.');
        line = hit.line;
        break search;
      }
      matches.push(match);
    }
    line = page.nextPosition?.line ?? page.endLine + 1;
    if (line > excerpt.totalLines) { index++; line=1; }
  }
  return { ...pin, matches, skipped, completedFiles:index, totalFiles:files.length,
    nextCursor:index < files.length ? encodeCursor({...pin, mode:'area', index,line}) : null };
}

const fields = {
  groups: ['id','title','parentId','fileIds','supportingFileIds','evidence'],
  roles: ['nodeId','title','responsibility','basis','inputs','outputs','effects','dependencies','consumers','evidence'],
  relationships: ['id','sourceId','targetId','targetStatus','type','mechanism','operation','description','basis','inputs','outputs','effects','errors','contractSides','evidence'],
  diagrams: ['id','kind','title','basis','nodes','edges','notes','evidence'],
};

async function projectKey(snapshot) {
  const origin = await repositoryRemote(snapshot.root);
  // No local paths or remote credentials in portable documents.
  const layout = (snapshot.packages ?? []).map(pkg => pkg.manifestPath).filter(Boolean).sort();
  return createHash('sha256').update(JSON.stringify([origin, layout])).digest('hex');
}

// Only transfer current interpretations. Rule and execution evidence stays checkout-local.
export async function portableAnalysis(state) {
  const records = {};
  for (const [kind, keys] of Object.entries(fields)) {
    const rows = state.agentAnalysis[kind] ?? [];
    if (rows.some(row=>row.stale)) throw new Error('Refresh or retract stale '+kind+' before transferring analysis.');
    records[kind] = rows.map(entry => Object.fromEntries(keys.filter(key => key in entry).map(key=>[key,entry[key]])));
  }
  const doc = {format:'cthru-interpretations-v1', scannerVersion:SCANNER_VERSION,
    projectKey:await projectKey(state.snapshot), snapshotRevision:state.snapshot.revision, scanSettings:state.snapshot.scanSettings, ...records};
  if (Buffer.byteLength(JSON.stringify(doc,null,2)) > 7 * 1024 * 1024)
    throw new Error('Analysis too large to transfer. Export selected records with query instead.');
  return doc;
}

export async function reattachUpdate(state, doc) {
  if (!['groups','roles','relationships'].every(key => Array.isArray(doc?.[key])) ||
      (doc?.diagrams !== undefined && !Array.isArray(doc.diagrams)))
    throw new AgentAnalysisError('Expected a transfer containing groups, roles and relationships. Diagrams are optional for older transfers.');
  if (doc?.format !== 'cthru-interpretations-v1' || doc.scannerVersion !== SCANNER_VERSION ||
      doc.snapshotRevision !== state.snapshot.revision || doc.projectKey !== await projectKey(state.snapshot) ||
      JSON.stringify(doc.scanSettings) !== JSON.stringify(state.snapshot.scanSettings))
    throw new AgentAnalysisError('Reattachment needs matching project origin, source, scanner and scan settings.', 'SNAPSHOT_STALE');
  if (Object.values(state.agentAnalysis).some(rows=>rows.length))
    throw new AgentAnalysisError('Reattachment requires an empty destination analysis. No records replaced.');
  const {groups,roles,relationships,diagrams = []} = doc;
  return {schemaVersion:1, repositoryId:state.repositoryId, snapshotRevision:doc.snapshotRevision,
    stateRevision:state.stateRevision, groups, roles, relationships, diagrams};
}
