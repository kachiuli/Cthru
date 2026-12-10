/** @typedef {import('./browser-state.types.js').WorkspaceStatePayload} WorkspaceStatePayload */
/** @typedef {import('./browser-state.types.js').StructuralSymbolRecord} StructuralSymbolRecord */
/** @typedef {import('./browser-state.types.js').StructuralFileRecord} StructuralFileRecord */
/** @typedef {import('./browser-state.types.js').StructuralEdgeRecord} StructuralEdgeRecord */
/** @typedef {import('./browser-state.types.js').BrowserDetailRequest} BrowserDetailRequest */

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

/** @param {StructuralFileRecord} file */
function compactFile(file) {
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
    symbols: symbols.map(compactSymbol),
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
    typeOnly: edge.typeOnly,
    moduleLoad: edge.moduleLoad,
    specifier: edge.specifier,
    ...(edge.bindings?.length ? { bindingNames: edge.bindings.map(binding =>
      typeof binding === 'string' ? binding : binding.imported ?? binding.name ?? binding.local
    ).filter(Boolean) } : {}),
    line: edge.line,
    reason: edge.reason,
    detailState: 'summary',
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
  const declarationCount = snapshot.files.reduce(
    (sum, file) => sum + (file.symbols?.length ?? 0),
    0
  );
  return {
    ...state,
    snapshot: {
      ...snapshot,
      files: snapshot.files.map(compactFile),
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
