/** @typedef {import('./selection.types.js').EvidenceLink} EvidenceLink */
/** @typedef {import('./selection.types.js').FilesForNode} FilesForNode */
/** @typedef {import('./selection.types.js').RelevantRecord} RelevantRecord */
/** @typedef {import('./selection.types.js').Selection} Selection */
/** @typedef {import('./selection.types.js').SelectionAnalysis} SelectionAnalysis */
/** @typedef {import('./selection.types.js').SelectionConnectionRecord} SelectionConnectionRecord */
/** @typedef {import('./selection.types.js').SelectionEvidenceReference} SelectionEvidenceReference */
/** @typedef {import('./selection.types.js').SelectionSnapshot} SelectionSnapshot */

/** @param {readonly (string | null | undefined)[]} values @returns {string[]} */
const unique = (values) => {
  /** @type {string[]} */
  const present = [];
  for (const value of values)
    if (typeof value === 'string' && value.length > 0) present.push(value);
  return [...new Set(present)];
};

/** @param {unknown} id */
function decodedDirectory(id) {
  if (typeof id !== 'string' || !id.startsWith('directory:')) return null;
  try {
    const value = decodeURIComponent(id.slice('directory:'.length)).replaceAll('\\', '/');
    if (!value || value.startsWith('/') || value.split('/').some((part) => !part || part === '.' || part === '..'))
      return null;
    return value.replace(/\/$/, '');
  } catch {
    return null;
  }
}

/**
 * @param {Selection | null | undefined} selection
 * @param {SelectionAnalysis} analysis
 * @returns {SelectionConnectionRecord | null}
 */
function relationshipFor(selection, analysis) {
  if (selection?.relationship) return selection.relationship;
  if (selection?.kind === 'relationship' && selection.record) return selection.record;
  return (analysis?.relationships ?? []).find((record) => record.id === selection?.id) ?? null;
}

/**
 * @param {Selection | null | undefined} selection
 * @param {SelectionSnapshot} snapshot
 * @returns {SelectionConnectionRecord | null}
 */
function edgeFor(selection, snapshot) {
  if (selection?.edge) return selection.edge;
  if (selection?.kind === 'edge' && selection.record) return selection.record;
  return (snapshot?.edges ?? []).find((edge) => edge.id === selection?.id) ?? null;
}

/** @param {SelectionConnectionRecord | null | undefined} record */
const evidenceFileIds = (record) => (record?.evidence ?? []).map((reference) => reference.fileId);

/**
 * Build the shared node-to-subject-files resolver used by service and browser
 * selection logic. Relationship evidence is deliberately excluded: a citation
 * supplies context, but it does not turn that file into a relationship subject.
 * @param {SelectionSnapshot} snapshot
 * @param {SelectionAnalysis} [analysis]
 * @returns {FilesForNode}
 */
export function createFilesForNode(snapshot, analysis = {}) {
  const allFileIds = (snapshot.files ?? []).map((file) => file.id);
  /** @type {Map<string, readonly string[]>} */
  const direct = new Map();
  for (const file of snapshot.files ?? []) {
    direct.set(file.id, [file.id]);
    for (const symbol of file.symbols ?? []) {
      direct.set(symbol.id, [file.id]);
      for (const alias of symbol.aliases ?? []) direct.set(alias, [file.id]);
    }
  }
  for (const component of snapshot.components ?? []) direct.set(component.id, component.fileIds ?? []);
  for (const pkg of snapshot.packages ?? []) direct.set(pkg.id, pkg.fileIds ?? []);
  for (const group of analysis.groups ?? []) direct.set(group.id, group.fileIds ?? []);

  const edges = new Map((snapshot.edges ?? []).map((edge) => [edge.id, edge]));
  const relationships = new Map((analysis.relationships ?? []).map((record) => [record.id, record]));
  /** @type {Map<string, readonly string[]>} */
  const directoryCache = new Map();
  /** @type {Map<string, readonly string[]>} */
  const cache = new Map([['repository', allFileIds]]);

  /**
   * @param {string | null | undefined} nodeId
   * @param {Set<string>} [visiting]
   * @returns {readonly string[]}
   */
  const resolve = (nodeId, visiting = new Set()) => {
    if (!nodeId) return [];
    const cached = cache.get(nodeId);
    if (cached) return cached;
    if (visiting.has(nodeId)) return [];
    visiting.add(nodeId);
    let ids = direct.get(nodeId);
    if (!ids && typeof nodeId === 'string' && nodeId.startsWith('directory:')) {
      const directory = decodedDirectory(nodeId);
      if (directory !== null) {
        ids = directoryCache.get(directory);
        if (!ids) {
          const prefix = `${directory}/`;
          ids = (snapshot.files ?? [])
            .filter((file) => file.path.startsWith(prefix))
            .map((file) => file.id);
          directoryCache.set(directory, ids);
        }
      }
    }
    if (!ids) {
      const edge = edges.get(nodeId);
      if (edge) ids = [edge.sourceId, edge.targetId].flatMap((id) => resolve(id, visiting));
    }
    if (!ids) {
      const relationship = relationships.get(nodeId);
      if (relationship)
        ids = [relationship.sourceId, relationship.targetId]
          .flatMap((id) => resolve(id, visiting));
    }
    const result = Object.freeze(unique(ids ?? []));
    visiting.delete(nodeId);
    cache.set(nodeId, result);
    return result;
  };
  return (nodeId) => resolve(nodeId);
}

/**
 * Canonical declaration order, with an explicitly selected symbol promoted once.
 * @param {SelectionSnapshot} snapshot
 * @param {Iterable<string> | null | undefined} fileIds
 * @param {string | null} [preferredSymbolId]
 */
export function orderedSymbols(snapshot, fileIds, preferredSymbolId = null) {
  const selected = fileIds instanceof Set ? fileIds : new Set(fileIds ?? []);
  const items = [];
  for (const file of snapshot.files ?? []) {
    if (!selected.has(file.id)) continue;
    for (const symbol of file.symbols ?? []) items.push({ file, symbol });
  }
  if (!preferredSymbolId) return items;
  const index = items.findIndex(({ symbol }) => symbol.id === preferredSymbolId);
  if (index <= 0) return items;
  const [preferred] = items.splice(index, 1);
  items.unshift(preferred);
  return items;
}

/**
 * @param {Selection | null | undefined} selection
 * @param {SelectionSnapshot} snapshot
 * @param {SelectionAnalysis} analysis
 * @returns {SelectionConnectionRecord[]}
 */
function connectionRecords(selection, snapshot, analysis) {
  if (selection?.kind !== 'connection') return [];
  const members = selection.record?.members ?? selection.members ?? [];
  const edges = new Map((snapshot?.edges ?? []).map((edge) => [edge.id, edge]));
  const relationships = new Map((analysis?.relationships ?? []).map((record) => [record.id, record]));
  return members.flatMap((id) => {
    const record = edges.get(id) ?? relationships.get(id);
    return record ? [record] : [];
  });
}

/**
 * Resolve the files a selection governs separately from additional supporting
 * context. Browser items ({kind,id,record,file}) and resolved service selections
 * ({kind,id,symbol|edge|relationship,fileIds}) are both accepted.
 * @param {Selection | null | undefined} selection
 * @param {FilesForNode} filesForNode
 * @param {SelectionSnapshot} [snapshot]
 * @param {SelectionAnalysis} [analysis]
 */
export function selectionFiles(selection, filesForNode, snapshot = {}, analysis = {}) {
  if (!selection || selection.kind === 'repository') {
    const ids = filesForNode('repository');
    return { subjectFileIds: ids, contextFileIds: ids };
  }

  if (selection.kind === 'relationship') {
    const relationship = relationshipFor(selection, analysis);
    const subjectFileIds = unique(
      [relationship?.sourceId, relationship?.targetId].flatMap((id) => filesForNode(id))
    );
    return {
      subjectFileIds,
      contextFileIds: unique([...subjectFileIds, ...evidenceFileIds(relationship)]),
    };
  }

  if (selection.kind === 'edge') {
    const edge = edgeFor(selection, snapshot);
    const subjectFileIds = unique([edge?.sourceId, edge?.targetId].flatMap((id) => filesForNode(id)));
    return { subjectFileIds, contextFileIds: subjectFileIds };
  }

  if (selection.kind === 'connection') {
    const records = connectionRecords(selection, snapshot, analysis);
    const endpointIds = [
      selection.record?.source,
      selection.record?.target,
      selection.record?.sourceId,
      selection.record?.targetId,
      ...records.flatMap((record) => [record.sourceId, record.targetId]),
    ];
    const subjectFileIds = unique(endpointIds.flatMap((id) => filesForNode(id)));
    const contextFileIds = unique([
      ...subjectFileIds,
      ...records.flatMap((record) => evidenceFileIds(record)),
    ]);
    return { subjectFileIds, contextFileIds };
  }

  const subjectFileIds = unique(
    selection.file?.id
      ? [selection.file.id]
      : Array.isArray(selection.fileIds)
        ? selection.fileIds
        : filesForNode(selection.id)
  );
  const contextFileIds = unique([
    ...subjectFileIds,
    ...(selection.kind === 'group' ? [
      ...(selection.record?.supportingFileIds ?? []),
      ...evidenceFileIds(selection.record),
    ] : []),
  ]);
  return { subjectFileIds, contextFileIds };
}

/** @param {Selection | null | undefined} selection @param {FilesForNode} filesForNode */
function symbolDetails(selection, filesForNode) {
  if (selection?.kind !== 'symbol') return null;
  const symbol = selection.symbol ?? selection.record;
  const fileId = selection.file?.id ?? filesForNode(selection.id)[0];
  if (
    !fileId ||
    typeof symbol?.startLine !== 'number' ||
    !Number.isInteger(symbol.startLine) ||
    typeof symbol.endLine !== 'number' ||
    !Number.isInteger(symbol.endLine)
  ) return null;
  return { fileId, startLine: symbol.startLine, endLine: symbol.endLine };
}

/**
 * @param {readonly SelectionEvidenceReference[] | null | undefined} evidence
 * @param {Selection | null | undefined} selection
 * @param {FilesForNode} filesForNode
 */
export function evidenceOverlapsSymbol(evidence, selection, filesForNode) {
  const symbol = symbolDetails(selection, filesForNode);
  if (!symbol) return false;
  return (evidence ?? []).some(
    (reference) =>
      reference.fileId === symbol.fileId &&
      typeof reference.startLine === 'number' &&
      reference.startLine <= symbol.endLine &&
      (reference.endLine ?? reference.startLine) >= symbol.startLine
  );
}

/** @param {readonly string[]} values @param {ReadonlySet<string>} selectedFileSet */
const intersects = (values, selectedFileSet) => values.some((id) => selectedFileSet.has(id));

/**
 * Selection-aware relevance for saved semantic records.
 * @param {RelevantRecord | null | undefined} record
 * @param {Selection | null | undefined} selection
 * @param {ReadonlySet<string>} selectedFileSet
 * @param {FilesForNode} filesForNode
 */
export function recordRelevantToSelection(record, selection, selectedFileSet, filesForNode) {
  if (!record || !selection) return false;
  if (selection.kind === 'repository') return true;
  const relationship =
    typeof record.sourceId === 'string' &&
    typeof record.id === 'string' &&
    record.id.startsWith('relationship:');
  const role = typeof record.nodeId === 'string' && !relationship;
  const group = typeof record.id === 'string' && record.id.startsWith('group:') && Array.isArray(record.fileIds);
  const assessment = typeof record.ruleId === 'string' && Array.isArray(record.fileIds);

  if (selection.kind === 'symbol') {
    if (role) return record.nodeId === selection.id;
    if (relationship)
      return (
        record.sourceId === selection.id ||
        record.targetId === selection.id ||
        evidenceOverlapsSymbol(record.evidence, selection, filesForNode)
      );
  }

  if (selection.kind === 'external') {
    if (relationship) return record.sourceId === selection.id || record.targetId === selection.id;
    return false;
  }

  if (selection.kind === 'relationship') {
    const selected = selection.relationship ?? selection.record;
    if (relationship) return record.id === selection.id;
    if (role) return record.nodeId === selected?.sourceId || record.nodeId === selected?.targetId;
  }

  if (selection.kind === 'connection') {
    const members = new Set(selection.record?.members ?? selection.members ?? []);
    if (relationship) return record.id !== undefined && members.has(record.id);
    if (role) {
      const endpoints = new Set([
        selection.record?.source,
        selection.record?.target,
        selection.record?.sourceId,
        selection.record?.targetId,
      ]);
      return endpoints.has(record.nodeId) || intersects(filesForNode(record.nodeId), selectedFileSet);
    }
  }

  if (group)
    return intersects([...(record.fileIds ?? []), ...(record.supportingFileIds ?? [])], selectedFileSet);
  if (assessment) return intersects(record.fileIds ?? [], selectedFileSet);
  if (role) return intersects(filesForNode(record.nodeId), selectedFileSet);
  if (relationship)
    return (
      intersects(filesForNode(record.sourceId), selectedFileSet) ||
      intersects(filesForNode(record.targetId), selectedFileSet) ||
      intersects(evidenceFileIds(record), selectedFileSet)
    );
  return intersects(evidenceFileIds(record), selectedFileSet);
}

/**
 * Evidence links are governed by their attached node. Their citations add
 * traceability and freshness dependencies without expanding applicability.
 * @param {EvidenceLink | null | undefined} link
 * @param {Selection | null | undefined} selection
 * @param {ReadonlySet<string>} selectedFileSet
 * @param {FilesForNode} filesForNode
 */
export function evidenceLinkRelevant(link, selection, selectedFileSet, filesForNode) {
  if (!link || !selection) return false;
  if (selection.kind === 'repository') return true;
  if (link.nodeId === selection.id) return true;
  if (selection.kind === 'connection')
    return (selection.record?.members ?? selection.members ?? []).includes(link.nodeId);
  // A connection, edge, relationship, or symbol is an exact subject. Do not
  // make a citation in one of its endpoint files another subject by accident.
  if (['edge', 'relationship', 'symbol'].includes(selection.kind)) return false;
  return intersects(filesForNode(link.nodeId), selectedFileSet);
}
