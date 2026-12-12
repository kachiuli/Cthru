/** @typedef {import('./browser-state.types.js').WorkspaceStatePayload} WorkspaceStatePayload */
/** @typedef {import('./browser-state.types.js').StructuralSymbolRecord} StructuralSymbolRecord */
/** @typedef {import('./browser-state.types.js').StructuralFileRecord} StructuralFileRecord */
/** @typedef {import('./browser-state.types.js').StructuralEdgeRecord} StructuralEdgeRecord */
/** @typedef {import('./browser-state.types.js').BrowserDetailRequest} BrowserDetailRequest */
/** @typedef {import('./browser-state.types.js').RuleRelationshipOverlap} RuleRelationshipOverlap */
/** @typedef {import('./browser-state.types.js').RuleRelationshipConflict} RuleRelationshipConflict */
/** @typedef {import('./browser-state.types.js').RuleRelationships} RuleRelationships */

const initialVerificationLimit = 20;

/** @param {StructuralSymbolRecord} symbol */
function compactSymbol(symbol) {
  return {
    id: symbol.id,
    name: symbol.name,
    qualifiedName: symbol.qualifiedName,
    kind: symbol.kind,
    ...(symbol.parentId ? { parentId: symbol.parentId } : {}),
    startLine: symbol.startLine,
    endLine: symbol.endLine,
    detailState: 'summary',
  };
}

/** @param {StructuralFileRecord} file @param {Set<string>} retainedSymbolIds */
function compactFile(file, retainedSymbolIds = new Set()) {
  const symbols = file.symbols ?? [];
  return {
    id: file.id,
    path: file.path,
    componentId: file.componentId,
    packageId: file.packageId,
    supported: file.supported,
    readable: file.readable,
    size: file.size,
    language: file.language,
    analysisStatus: file.analysisStatus,
    analysisComplete: file.analysisComplete,
    dependenciesConfigComplete: file.dependenciesConfigComplete,
    symbolCount: symbols.length,
    exportCount: file.exports?.length ?? 0,
    // Declaration identities are loaded with the file that the reader opens.
    // Keeping tens of thousands of symbol stubs out of the opening response is
    // the largest payload reduction for real monorepos.
    symbols: symbols.filter(symbol => retainedSymbolIds.has(symbol.id)).map(compactSymbol),
    exports: [],
    detailState: 'summary',
  };
}

/** @param {StructuralEdgeRecord} edge */
function compactEdge(edge) {
  return {
    id: edge.id,
    sourceId: edge.sourceId,
    targetId: edge.targetId,
    kind: edge.kind,
    resolution: edge.resolution,
    resolutionKind: edge.resolutionKind,
    ...(edge.externalKind ? {externalKind:edge.externalKind} : {}),
    typeOnly: edge.typeOnly,
    moduleLoad: edge.moduleLoad,
    specifier: edge.specifier,
    // A multi-name statement needs stable per-name identities before the user
    // opens the source. Keep aliases and type markers, omit redundant defaults.
    ...(edge.bindings && edge.bindings.length > 1 ? {
      bindings: edge.bindings.map(binding =>
        typeof binding === 'string' || binding.exported || binding.typeOnly ||
        binding.local !== binding.imported ? binding : { name: binding.imported ?? binding.name }),
    } : edge.bindings?.length ? { bindingNames: edge.bindings.map(binding =>
      typeof binding === 'string' ? binding : binding.imported ?? binding.name ?? binding.local
    ).filter(Boolean) } : {}),
    line: edge.line,
    reason: edge.reason,
    detailState: 'summary',
  };
}

/**
 * @param {RuleRelationshipOverlap | RuleRelationshipConflict} record
 * @param {string} idsField
 * @param {string} countField
 */
function countInsteadOfIds(record, idsField, countField) {
  const ids = record[idsField];
  if (!Array.isArray(ids)) return record;
  const summary = { ...record };
  delete summary[idsField];
  return { ...summary, [countField]: ids.length };
}

/** @param {RuleRelationships | undefined} relationships */
function compactRuleRelationships(relationships) {
  if (!relationships) return relationships;
  const overlaps = (relationships.overlaps ?? []).map(record =>
    countInsteadOfIds(record, 'fileIds', 'fileCount'));
  /** @param {RuleRelationshipConflict} record */
  const compactConflict = record => countInsteadOfIds(
    countInsteadOfIds(record, 'sourceFileIds', 'sourceFileCount'),
    'targetFileIds',
    'targetFileCount'
  );
  return {
    ...relationships,
    overlaps,
    conflicts: (relationships.conflicts ?? []).map(compactConflict),
    potentialConflicts: (relationships.potentialConflicts ?? []).map(compactConflict),
  };
}

/**
 * Produce the complete structural identity needed for navigation while deferring
 * declaration signatures and dependency contracts until selection.
 * @param {WorkspaceStatePayload} state
 */
export function compactBrowserState(state) {
  if (!state.snapshot) return { ...state, browser: { schemaVersion: 1, staged: true } };
  const snapshot = state.snapshot;
  /** @type {Set<string>} */
  const retainedSymbolIds = new Set();
  /** @param {unknown} value */
  const remember = value => {
    if (typeof value === 'string' && value.startsWith('symbol:')) retainedSymbolIds.add(value);
  };
  for (const role of state.agentAnalysis?.roles ?? []) {
    remember(role.nodeId);
    for (const id of [...(role.dependencies ?? []), ...(role.consumers ?? [])]) remember(id);
  }
  for (const relationship of state.agentAnalysis?.relationships ?? []) {
    remember(relationship.sourceId);
    remember(relationship.targetId);
    for (const id of [...(relationship.dependencies ?? []), ...(relationship.consumers ?? [])]) remember(id);
  }
  // A retained method must keep its declaration ancestors so it remains
  // reachable in the map before the rest of its file is loaded.
  for (const file of snapshot.files) {
    if (!retainedSymbolIds.size) break;
    const fileSymbols = file.symbols ?? [];
    const retainedInFile = fileSymbols.filter(symbol => retainedSymbolIds.has(symbol.id));
    if (!retainedInFile.length) continue;
    const symbols = new Map(fileSymbols.map(symbol => [symbol.id, symbol]));
    for (const retained of retainedInFile) {
      /** @type {StructuralSymbolRecord | undefined} */
      let symbol = retained;
      while (symbol?.parentId && !retainedSymbolIds.has(symbol.parentId)) {
        retainedSymbolIds.add(symbol.parentId);
        symbol = symbols.get(symbol.parentId);
      }
    }
  }
  const declarationCount = snapshot.files.reduce(
    (sum, file) => sum + (file.symbols?.length ?? 0),
    0
  );
  const verificationRuns = state.verificationRuns ?? [];
  const visibleVerificationRuns = verificationRuns.slice(-initialVerificationLimit);
  return {
    ...state,
    // Execution evidence can accumulate for years. The opening map needs the
    // recent page; older immutable records remain available through the
    // revision-pinned /api/verifications endpoint rather than inflating every
    // map load and workspace update.
    verificationRuns: visibleVerificationRuns,
    verificationHistory: {
      total: verificationRuns.length,
      returned: visibleVerificationRuns.length,
      nextOffset: visibleVerificationRuns.length < verificationRuns.length
        ? visibleVerificationRuns.length
        : null,
      hasMore: visibleVerificationRuns.length < verificationRuns.length,
      limit: initialVerificationLimit,
    },
    relationships: compactRuleRelationships(state.relationships),
    snapshot: {
      ...snapshot,
      files: snapshot.files.map(file => compactFile(file, retainedSymbolIds)),
      edges: snapshot.edges.map(compactEdge),
      declarationCount,
      importReferenceCount: snapshot.edges.length,
      detailState: 'summary',
    },
    browser: {
      schemaVersion: 1,
      staged: true,
      details: ['file', 'symbol', 'edge', 'relationship', 'role'],
      declarationCount,
      importReferenceCount: snapshot.edges.length,
    },
  };
}

/** @param {string} message */
function detailError(message) {
  return Object.assign(new Error(message), { code: 'BROWSER_DETAIL_UNAVAILABLE', status: 404 });
}

/**
 * Return one bounded detail record pinned to the structural revision.
 * @param {WorkspaceStatePayload} state
 * @param {BrowserDetailRequest} request
 */
export function browserDetail(state, request) {
  const snapshot = state.snapshot;
  if (!snapshot || request.revision !== snapshot.revision)
    throw Object.assign(new Error('The source snapshot changed. Reload the map and retry.'), {
      code: 'SNAPSHOT_STALE',
      status: 409,
    });
  const base = {
    repositoryId: state.repositoryId,
    stateRevision: state.stateRevision,
    snapshotRevision: snapshot.revision,
    kind: request.kind,
    id: request.id,
  };
  if (request.kind === 'file') {
    const file = snapshot.files.find((candidate) => candidate.id === request.id);
    if (!file) throw detailError(`File is not present in this snapshot: ${request.id}`);
    const { symbols: _symbols, edgeIds: _edgeIds, ...detail } = file;
    return {
      ...base,
      file: {
        ...detail,
        symbols: (file.symbols ?? []).map(compactSymbol),
        symbolCount: file.symbols?.length ?? 0,
        exportCount: file.exports?.length ?? 0,
        detailState: 'full',
      },
    };
  }
  if (request.kind === 'symbol') {
    for (const file of snapshot.files) {
      const symbol = file.symbols?.find((candidate) => candidate.id === request.id);
      if (symbol) return { ...base, fileId: file.id, symbol: { ...symbol, detailState: 'full' } };
    }
    throw detailError(`Declaration is not present in this snapshot: ${request.id}`);
  }
  if (request.kind === 'edge') {
    const edge = snapshot.edges.find((candidate) => candidate.id === request.id);
    if (!edge) throw detailError(`Dependency is not present in this snapshot: ${request.id}`);
    return { ...base, edge: { ...edge, detailState: 'full' } };
  }
  const records =
    request.kind === 'relationship'
      ? state.agentAnalysis?.relationships
      : request.kind === 'role'
        ? state.agentAnalysis?.roles
        : null;
  const record = records?.find((candidate) => {
    const id = request.kind === 'role' ? candidate.nodeId : candidate.id;
    return id === request.id;
  });
  if (!record) throw detailError(`Analysis detail is not present in this snapshot: ${request.id}`);
  return { ...base, record };
}
