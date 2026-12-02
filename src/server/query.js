import path from 'node:path';
import { AgentAnalysisError, resolveAgentSelection } from './agent-analysis.js';

const COLLECTIONS = new Set([
  'nodes',
  'files',
  'symbols',
  'edges',
  'analysis',
  'groups',
  'roles',
  'relationships',
  'assessments',
  'rules',
  'findings',
  'errors',
]);

function integer(value, fallback, minimum, maximum, name) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new AgentAnalysisError(`${name} must be an integer from ${minimum} to ${maximum}.`);
  }
  return parsed;
}

const clipped = (value, maximum = 2_000) => String(value ?? '').slice(0, maximum);

function boundedStrings(values, maximum = 20) {
  const items = (values ?? []).slice(0, maximum).map((value) => clipped(value, 1_000));
  return { items, total: values?.length ?? 0 };
}

function compactEvidence(evidence) {
  return (evidence ?? []).slice(0, 20).map(({ fileId, startLine, endLine }) => ({
    fileId,
    startLine,
    endLine,
  }));
}

function fileItem(file) {
  return {
    kind: 'file',
    id: file.id,
    name: path.posix.basename(file.path),
    path: file.path,
    componentId: file.componentId,
    packageId: file.packageId,
    supported: file.supported,
    readable: file.readable,
    size: file.size,
    symbolCount: file.symbols?.length ?? 0,
    edgeCount: file.edgeIds?.length ?? 0,
    analysisStatus: file.analysisStatus,
    analysisComplete: file.analysisComplete,
    dependenciesConfigComplete: file.dependenciesConfigComplete,
    configContext: file.configContext,
  };
}

function symbolItems(snapshot, fileIds) {
  const items = [];
  for (const file of snapshot.files) {
    if (fileIds && !fileIds.has(file.id)) continue;
    for (const symbol of file.symbols ?? []) {
      items.push({
        kind: 'symbol',
        id: symbol.id,
        name: symbol.qualifiedName ?? symbol.name,
        technicalName: symbol.name,
        declarationKind: symbol.kind,
        fileId: file.id,
        path: file.path,
        startLine: symbol.startLine,
        endLine: symbol.endLine,
        signature: clipped(symbol.signature, 1_500),
      });
    }
  }
  return items;
}

const edgeItem = (edge) => ({
  kind: 'edge',
  id: edge.id,
  name: edge.specifier,
  sourceId: edge.sourceId,
  targetId: edge.targetId,
  relationshipType: edge.kind,
  resolution: edge.resolution,
  typeOnly: Boolean(edge.typeOnly),
  line: edge.line,
  resolutionKind: edge.resolutionKind,
  reason: edge.reason,
  association: edge.association,
  configContext: edge.configContext,
  workspaceDeclaration: edge.workspaceDeclaration,
  dependencyDeclaration: edge.dependencyDeclaration,
});

const groupItem = (group) => ({
  kind: 'group',
  id: group.id,
  name: group.title,
  title: group.title,
  parentId: group.parentId,
  fileCount: group.fileIds?.length ?? 0,
  evidence: compactEvidence(group.evidence),
  evidenceCount: group.evidence?.length ?? 0,
  stale: Boolean(group.stale),
  updatedAt: group.updatedAt,
});

function roleItem(role) {
  const inputs = boundedStrings(role.inputs),
    outputs = boundedStrings(role.outputs);
  const effects = boundedStrings(role.effects),
    dependencies = boundedStrings(role.dependencies);
  const consumers = boundedStrings(role.consumers);
  return {
    kind: 'role',
    id: role.nodeId,
    nodeId: role.nodeId,
    name: role.title,
    title: role.title,
    responsibility: clipped(role.responsibility, 4_000),
    basis: role.basis,
    inputs: inputs.items,
    inputCount: inputs.total,
    outputs: outputs.items,
    outputCount: outputs.total,
    effects: effects.items,
    effectCount: effects.total,
    dependencies: dependencies.items,
    dependencyCount: dependencies.total,
    consumers: consumers.items,
    consumerCount: consumers.total,
    evidence: compactEvidence(role.evidence),
    evidenceCount: role.evidence?.length ?? 0,
    stale: Boolean(role.stale),
    updatedAt: role.updatedAt,
  };
}

function relationshipItem(record) {
  const inputs = boundedStrings(record.inputs),
    outputs = boundedStrings(record.outputs);
  const effects = boundedStrings(record.effects),
    errors = boundedStrings(record.errors);
  return {
    kind: 'relationship',
    id: record.id,
    name: record.operation || record.description,
    sourceId: record.sourceId,
    targetId: record.targetId,
    relationshipType: record.type,
    operation: clipped(record.operation, 500),
    description: clipped(record.description, 4_000),
    basis: record.basis,
    inputs: inputs.items,
    inputCount: inputs.total,
    outputs: outputs.items,
    outputCount: outputs.total,
    effects: effects.items,
    effectCount: effects.total,
    errors: errors.items,
    errorCount: errors.total,
    evidence: compactEvidence(record.evidence),
    evidenceCount: record.evidence?.length ?? 0,
    stale: Boolean(record.stale),
    updatedAt: record.updatedAt,
  };
}

const assessmentItem = (record) => ({
  kind: 'assessment',
  id: record.ruleId,
  ruleId: record.ruleId,
  name: record.ruleId,
  assessment: record.assessment,
  reasoning: clipped(record.reasoning, 4_000),
  uncertainty: clipped(record.uncertainty, 2_000),
  fileCount: record.fileIds?.length ?? 0,
  evidence: compactEvidence(record.evidence),
  evidenceCount: record.evidence?.length ?? 0,
  stale: Boolean(record.stale),
  updatedAt: record.updatedAt,
});

function ruleItem(entry, analysis, detail = false) {
  const assessment = analysis.assessments.find((record) => record.ruleId === entry.rule.id);
  return {
    kind: 'rule',
    id: entry.rule.id,
    name: entry.rule.title,
    title: entry.rule.title,
    requirement: clipped(entry.rule.requirement, 4_000),
    categories: entry.rule.categories,
    filename: entry.name,
    stale: Boolean(entry.stale),
    status: entry.evaluation.status,
    includedCount: entry.evaluation.included.length,
    excludedCount: entry.evaluation.excluded.length,
    findingCount: entry.evaluation.findings.length,
    ...(detail
      ? { raw: entry.raw, rule: entry.rule, assessment: assessment ? assessmentItem(assessment) : null }
      : {}),
  };
}

function selectionScope(state, selection) {
  if (!selection) return null;
  const resolved = resolveAgentSelection(state.snapshot, state.agentAnalysis, selection);
  return { resolved, fileIds: new Set(resolved.fileIds) };
}

function directoryItems(snapshot, fileIds) {
  const directories = new Map();
  for (const file of snapshot.files) {
    if (fileIds && !fileIds.has(file.id)) continue;
    const parts = file.path.split('/').slice(0, -1);
    for (let index = 1; index <= parts.length; index++) {
      const directory = parts.slice(0, index).join('/');
      const record = directories.get(directory) ?? { path: directory, files: new Set() };
      record.files.add(file.id);
      directories.set(directory, record);
    }
  }
  return [...directories.values()].map((record) => ({
    kind: 'directory',
    id: `directory:${encodeURIComponent(record.path)}`,
    name: path.posix.basename(record.path),
    path: record.path,
    fileCount: record.files.size,
  }));
}

function nodeItems(state, scope) {
  const { snapshot, agentAnalysis } = state;
  const fileIds = scope?.fileIds;
  const intersects = (ids) => !fileIds || ids.some((id) => fileIds.has(id));
  const files = snapshot.files.filter((file) => !fileIds || fileIds.has(file.id));
  const groups = agentAnalysis.groups.filter((group) => intersects(group.fileIds ?? [])).map(groupItem);
  const packages = snapshot.packages
    .filter((item) => intersects(item.fileIds))
    .map((item) => ({
      kind: 'package',
      id: item.id,
      name: item.name,
      path: item.path,
      fileCount: item.fileIds.length,
    }));
  const components = snapshot.components
    .filter((item) => intersects(item.fileIds))
    .map((item) => ({
      kind: 'component',
      id: item.id,
      name: item.name,
      path: item.path,
      fileCount: item.fileIds.length,
    }));
  const edges = snapshot.edges
    .filter((edge) => !fileIds || fileIds.has(edge.sourceId) || fileIds.has(edge.targetId))
    .map(edgeItem);
  const relationships = agentAnalysis.relationships
    .filter(
      (record) => !fileIds || (record.evidence ?? []).some((reference) => fileIds.has(reference.fileId))
    )
    .map(relationshipItem);
  return [
    { kind: 'repository', id: 'repository', name: snapshot.name, fileCount: snapshot.files.length },
    ...groups,
    ...packages,
    ...components,
    ...directoryItems(snapshot, fileIds),
    ...files.map(fileItem),
    ...symbolItems(snapshot, fileIds),
    ...edges,
    ...relationships,
  ];
}

function analysisItems(state, collection, scope) {
  const fileIds = scope?.fileIds;
  const nodeRelevant = (nodeId) => {
    if (!fileIds || fileIds.has(nodeId)) return true;
    const file = state.snapshot.files.find(
      (candidate) => candidate.id === nodeId || candidate.symbols?.some((symbol) => symbol.id === nodeId)
    );
    if (fileIds.has(file?.id)) return true;
    const group = state.agentAnalysis.groups.find((candidate) => candidate.id === nodeId);
    return Boolean(group?.fileIds.some((id) => fileIds.has(id)));
  };
  const groups = state.agentAnalysis.groups
    .filter((group) => !fileIds || group.fileIds.some((id) => fileIds.has(id)))
    .map(groupItem);
  const roles = state.agentAnalysis.roles.filter((role) => nodeRelevant(role.nodeId)).map(roleItem);
  const relationships = state.agentAnalysis.relationships
    .filter((record) => nodeRelevant(record.sourceId) || nodeRelevant(record.targetId))
    .map(relationshipItem);
  const assessments = state.agentAnalysis.assessments
    .filter((record) => !fileIds || record.fileIds.some((id) => fileIds.has(id)))
    .map(assessmentItem);
  return collection === 'groups'
    ? groups
    : collection === 'roles'
      ? roles
      : collection === 'relationships'
        ? relationships
        : collection === 'assessments'
          ? assessments
          : [...groups, ...roles, ...relationships, ...assessments];
}

function recordsFor(state, request, scope) {
  const { snapshot } = state,
    fileIds = scope?.fileIds;
  if (request.collection === 'nodes' && request.kind) {
    const intersects = (ids) => !fileIds || ids.some((id) => fileIds.has(id));
    if (request.kind === 'repository')
      return [
        { kind: 'repository', id: 'repository', name: snapshot.name, fileCount: snapshot.files.length },
      ];
    if (request.kind === 'group')
      return state.agentAnalysis.groups.filter((group) => intersects(group.fileIds ?? [])).map(groupItem);
    if (request.kind === 'package')
      return snapshot.packages
        .filter((item) => intersects(item.fileIds))
        .map((item) => ({
          kind: 'package',
          id: item.id,
          name: item.name,
          path: item.path,
          fileCount: item.fileIds.length,
        }));
    if (request.kind === 'component')
      return snapshot.components
        .filter((item) => intersects(item.fileIds))
        .map((item) => ({
          kind: 'component',
          id: item.id,
          name: item.name,
          path: item.path,
          fileCount: item.fileIds.length,
        }));
    if (request.kind === 'directory') return directoryItems(snapshot, fileIds);
    if (request.kind === 'file')
      return snapshot.files.filter((file) => !fileIds || fileIds.has(file.id)).map(fileItem);
    if (request.kind === 'symbol') return symbolItems(snapshot, fileIds);
    if (request.kind === 'edge')
      return snapshot.edges
        .filter((edge) => !fileIds || fileIds.has(edge.sourceId) || fileIds.has(edge.targetId))
        .map(edgeItem);
    if (request.kind === 'relationship')
      return state.agentAnalysis.relationships
        .filter((record) => !fileIds || (record.evidence ?? []).some((ref) => fileIds.has(ref.fileId)))
        .map(relationshipItem);
    return [];
  }
  if (request.collection === 'nodes') return nodeItems(state, scope);
  if (request.collection === 'files') {
    let ids = fileIds;
    if (request.ruleId) {
      const entry = state.rules.find((candidate) => candidate.rule.id === request.ruleId);
      if (!entry) throw new AgentAnalysisError(`Unknown rule ID ${request.ruleId}.`);
      const scopeName = request.scope ?? 'included';
      if (!['included', 'excluded'].includes(scopeName))
        throw new AgentAnalysisError('Rule file scope must be included or excluded.');
      const ruleIds = new Set(entry.evaluation[scopeName]);
      ids = ids ? new Set([...ids].filter((id) => ruleIds.has(id))) : ruleIds;
    }
    return snapshot.files.filter((file) => !ids || ids.has(file.id)).map(fileItem);
  }
  if (request.collection === 'symbols') return symbolItems(snapshot, fileIds);
  if (request.collection === 'edges')
    return snapshot.edges
      .filter((edge) => !fileIds || fileIds.has(edge.sourceId) || fileIds.has(edge.targetId))
      .map(edgeItem);
  if (['analysis', 'groups', 'roles', 'relationships', 'assessments'].includes(request.collection))
    return analysisItems(state, request.collection, scope);
  if (request.collection === 'rules')
    return state.rules
      .filter((entry) => !request.ruleId || entry.rule.id === request.ruleId)
      .map((entry) => ruleItem(entry, state.agentAnalysis, Boolean(request.ruleId)));
  if (request.collection === 'findings') {
    if (!request.ruleId) throw new AgentAnalysisError('findings queries require ruleId.');
    const entry = state.rules.find((candidate) => candidate.rule.id === request.ruleId);
    if (!entry) throw new AgentAnalysisError(`Unknown rule ID ${request.ruleId}.`);
    return entry.evaluation.findings
      .map((finding, index) => ({
        kind: 'finding',
        id: `${request.ruleId}:${index}`,
        ruleId: request.ruleId,
        ...finding,
      }))
      .filter((finding) => !fileIds || fileIds.has(finding.fileId));
  }
  return (state.validationErrors ?? []).map((error, index) => ({
    kind: 'validation-error',
    id: `${index}:${error.at}`,
    ...error,
  }));
}

export function workspaceMetadata(state) {
  if (!state?.snapshot) return { repositoryId: null, snapshotRevision: null, stateRevision: null };
  const snapshot = state.snapshot;
  return {
    repositoryId: state.repositoryId,
    root: snapshot.root,
    repositoryName: snapshot.name,
    snapshotRevision: snapshot.revision,
    stateRevision: state.stateRevision,
    files: snapshot.files.length,
    components: snapshot.components.length,
    packages: snapshot.packages?.length ?? 0,
    declarations: snapshot.files.reduce((total, file) => total + (file.symbols?.length ?? 0), 0),
    importReferences: snapshot.edges.length,
    coverage: snapshot.coverage,
    scanSettings: snapshot.scanSettings,
    scanElapsedMs: snapshot.scanElapsedMs,
    analysis: {
      groups: state.agentAnalysis.groups.length,
      roles: state.agentAnalysis.roles.length,
      relationships: state.agentAnalysis.relationships.length,
      assessments: state.agentAnalysis.assessments.length,
    },
    rules: state.rules.length,
    warnings: snapshot.warnings.length,
    validationErrors: state.validationErrors?.length ?? 0,
    analysisCapabilities: { remove: true },
  };
}

export function queryWorkspace(state, request) {
  if (!COLLECTIONS.has(request?.collection))
    throw new AgentAnalysisError('Choose a supported query collection.');
  const offset = integer(request.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset');
  const limit = integer(request.limit, 40, 1, 200, 'limit');
  const scope = selectionScope(state, request.selection);
  let records = recordsFor(state, request, scope);
  if (request.kind) records = records.filter((record) => record.kind === request.kind);
  const available = records.length;
  const query = clipped(request.query, 1_000).toLowerCase();
  if (query) records = records.filter((record) => JSON.stringify(record).toLowerCase().includes(query));
  const total = records.length;
  const candidates = records.slice(offset, offset + limit);
  const items = [];
  let responseBytes = 2;
  for (const item of candidates) {
    const itemBytes = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (responseBytes + itemBytes > 512 * 1024) break;
    items.push(item);
    responseBytes += itemBytes;
  }
  const nextOffset = offset + items.length < total ? offset + items.length : null;
  return {
    repositoryId: state.repositoryId,
    snapshotRevision: state.snapshot.revision,
    stateRevision: state.stateRevision,
    collection: request.collection,
    ...(scope
      ? {
          selection: {
            kind: scope.resolved.kind,
            id: scope.resolved.id,
            title: scope.resolved.title,
            fileCount: scope.resolved.fileIds.length,
          },
        }
      : {}),
    offset,
    limit,
    available,
    total,
    matched: total,
    returned: items.length,
    responseBytes,
    responseByteLimit: 512 * 1024,
    byteTruncated: items.length < candidates.length,
    nextOffset,
    hasMore: nextOffset !== null,
    items,
  };
}

export function pageRuleEvaluation(evaluation, request = {}) {
  const offset = integer(request.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset');
  const limit = integer(request.limit, 40, 1, 200, 'limit');
  const fields = [
    'included',
    'excluded',
    'added',
    'removed',
    'components',
    'scope',
    'evaluations',
    'findings',
    'dependencyContext',
  ];
  const result = { ...evaluation, pages: {} };
  for (const field of fields) {
    const values = Array.isArray(evaluation[field]) ? evaluation[field] : [];
    const items = values.slice(offset, offset + limit);
    result[field] = items;
    result.pages[field] = {
      offset,
      limit,
      total: values.length,
      returned: items.length,
      nextOffset: offset + items.length < values.length ? offset + items.length : null,
    };
  }
  return result;
}
