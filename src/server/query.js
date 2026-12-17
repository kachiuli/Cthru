import path from 'node:path';
import { matchesResolution, resolutionFilters, resolutionSummary } from '../resolution-status.js';
import { dependencySentence } from '../dependency-description.js';
import { sourcePurpose, purposeNames } from '../source-purpose.js';
import {
  createFilesForNode,
  evidenceLinkRelevant,
  orderedSymbols,
  recordRelevantToSelection,
  selectionFiles,
} from '../selection.js';
import { AgentAnalysisError, resolveAgentSelection, assessedFiles, selectedExclusion, verificationScope } from './agent-analysis.js';
import { buildInvestigationQueue } from './investigations.js';
import { externalNodes } from './design-context.js';

export const analysisCapabilities = Object.freeze({
  remove: true,
  evidenceLinks: true,
  namedTestCases: true,
  testCaseChunks: true,
  contractSides: true,
  clientExpectations: true,
  externalEndpoints: true,
  unresolvedProducers: true,
  supportingGroupFiles: true,
  relationshipMechanism: true,
  diagrams: true,
});

const COLLECTIONS = new Set([
  'nodes',
  'endpoints',
  'files',
  'symbols',
  'edges',
  'analysis',
  'groups',
  'roles',
  'relationships',
  'assessments',
  'evidence-links',
  'diagrams',
  'rules',
  'findings',
  'investigations',
  'warnings',
  'errors',
]);
const INVESTIGATION_CATEGORIES = new Set([
  'contract',
  'dependency',
  'explanation',
  'refresh',
  'coverage',
  'rule-assessment',
  'verification',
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

function compactContractSides(value) {
  if (!value) return null;
  return Object.fromEntries(
    ['source', 'target']
      .filter((side) => value[side])
      .map((side) => [
        side,
        {
          summary: clipped(value[side].summary, 4_000),
          evidence: compactEvidence(value[side].evidence),
          evidenceCount: value[side].evidence?.length ?? 0,
          evidenceTruncated: (value[side].evidence?.length ?? 0) > 20,
        },
      ])
  );
}

function staleDetails(record) {
  const reasons = (record.staleReasons ?? []).slice(0, 10).map((reason) => clipped(reason, 1_000));
  return {
    stale: Boolean(record.stale),
    staleReason: reasons[0] ?? null,
    staleReasons: reasons,
    staleReasonCount: record.staleReasons?.length ?? 0,
  };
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

function selectedCompilerConfigPaths(snapshot, selectedFileIds) {
  const paths = new Set();
  for (const file of snapshot.files) {
    if (!selectedFileIds.has(file.id)) continue;
    if (file.configContext?.path) paths.add(file.configContext.path);
    for (const inherited of file.configContext?.inheritedConfigPaths ?? []) paths.add(inherited);
  }
  return paths;
}

function warningSelectionRelevance(warning, selectedFileIds, filesByPath, compilerConfigPaths) {
  if (!warning.path) return 'repository';
  const warningFileId = filesByPath.get(warning.path) ?? null;
  if (warningFileId && selectedFileIds.has(warningFileId)) return 'file';
  return compilerConfigPaths.has(warning.path) ? 'compiler-context' : null;
}

function symbolItems(snapshot, fileIds, preferredSymbolId = null) {
  const selectedIds = fileIds ?? new Set(snapshot.files.map((file) => file.id));
  return orderedSymbols(snapshot, selectedIds, preferredSymbolId).map(({ file, symbol }) => ({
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
    overloads: (symbol.overloads ?? []).slice(0, 20).map((overload) => ({
      signature: clipped(overload.signature, 1_500),
      line: overload.line,
      endLine: overload.endLine,
    })),
    overloadCount: symbol.overloads?.length ?? 0,
    overloadsTruncated: (symbol.overloads?.length ?? 0) > 20,
  }));
}

function previewBindings(values = []) {
  let truncated = values.length > 30;
  function label(value) {
    if (value.length > 256) truncated = true;
    return clipped(value, 256);
  }
  const bindings = values.slice(0, 30).map(value => {
    if (typeof value === 'string') return label(value);
    return Object.fromEntries(Object.entries(value).map(([key, field]) =>
      [key, typeof field === 'string' ? label(field) : field]));
  });
  return { bindings, bindingCount: values.length, bindingsTruncated: truncated };
}

function edgeItem(edge) {
  const preview = previewBindings(edge.bindings);
  return {
    kind: 'edge',
    id: edge.id,
    name: edge.specifier,
    sourceId: edge.sourceId,
    targetId: edge.targetId,
    sourcePath: edge.from ?? null,
    sourcePurpose: edge.purpose ?? sourcePurpose(edge.from),
    targetPath: edge.to ?? null,
    description: clipped(dependencySentence({ ...edge, bindings: preview.bindings }, {
      source: edge.from, target: edge.to ?? edge.specifier,
    })),
    relationshipType: edge.kind,
    resolution: edge.resolution,
    typeOnly: Boolean(edge.typeOnly),
    moduleLoad: edge.moduleLoad ?? null,
    moduleLoadReason: edge.moduleLoadReason ?? null,
    ...(edge.resolutionMode && {resolutionMode:edge.resolutionMode, resolutionBase:edge.resolutionBase ?? null}),
    line: edge.line,
    resolutionKind: edge.resolutionKind,
    externalKind: edge.externalKind ?? null,
    reason: edge.reason,
    association: edge.association,
    conditionContext: edge.conditionContext,
    configContext: edge.configContext,
    workspaceDeclaration: edge.workspaceDeclaration,
    dependencyDeclaration: edge.dependencyDeclaration,
    dependencyDeclarationCandidates: edge.dependencyDeclarationCandidates ?? [],
    configurationContextIncomplete:edge.configurationContextIncomplete,
    dependencyDeclarations: edge.dependencyDeclarations ?? (edge.dependencyDeclaration ? [edge.dependencyDeclaration] : []),
    ...preview,
  };
}

const groupItem = (group) => ({
  kind: 'group',
  id: group.id,
  name: group.title,
  title: group.title,
  parentId: group.parentId,
  fileCount: group.fileIds?.length ?? 0,
  supportingFileIds: (group.supportingFileIds ?? []).slice(0, 50),
  supportingFileCount: group.supportingFileIds?.length ?? 0,
  supportingFilesTruncated: (group.supportingFileIds?.length ?? 0) > 50,
  evidence: compactEvidence(group.evidence),
  evidenceCount: group.evidence?.length ?? 0,
  ...staleDetails(group),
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
    ...staleDetails(role),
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
    targetStatus: record.targetStatus ?? (record.targetId ? null : 'unresolved'),
    relationshipType: record.type,
    operation: clipped(record.operation, 500),
    mechanism: clipped(record.mechanism, 300),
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
    ...(record.contractSides ? { contractSides: compactContractSides(record.contractSides) } : {}),
    evidence: compactEvidence(record.evidence),
    evidenceCount: record.evidence?.length ?? 0,
    ...staleDetails(record),
    updatedAt: record.updatedAt,
  };
}

const diagramItem = (record) => ({
  kind: 'diagram',
  id: record.id,
  diagramKind: record.kind,
  name: record.title,
  title: record.title,
  basis: record.basis,
  nodes: record.nodes,
  edges: record.edges,
  notes: record.notes ?? [],
  // Member evidence indexes address the full validated list (up to 30).
  evidence: record.evidence,
  evidenceCount: record.evidence?.length ?? 0,
  ...staleDetails(record),
  updatedAt: record.updatedAt,
});

const assessmentItem = (record) => ({
  kind: 'assessment',
  id: record.id ?? record.ruleId,
  scope: record.scope ?? 'rule',
  ruleId: record.ruleId,
  name: record.ruleId,
  assessment: record.assessment,
  reasoning: clipped(record.reasoning, 4_000),
  uncertainty: clipped(record.uncertainty, 2_000),
  fileCount: record.fileIds?.length ?? 0,
  fileIds: record.fileIds?.slice(0, 50),
  fileIdsTruncated: (record.fileIds?.length ?? 0) > 50,
  evidence: compactEvidence(record.evidence),
  evidenceCount: record.evidence?.length ?? 0,
  ...staleDetails(record),
  updatedAt: record.updatedAt,
});

const evidenceLinkItem = (record) => ({
  kind: 'evidence-link',
  id: record.id,
  nodeId: record.nodeId,
  name: record.title,
  title: record.title,
  evidenceKind: record.kind,
  description: clipped(record.description, 4_000),
  ruleIds: (record.ruleIds ?? []).slice(0, 100),
  evidence: compactEvidence(record.evidence),
  evidenceCount: record.evidence?.length ?? 0,
  ...(record.kind === 'test-assertion'
    ? {
        testCase: clipped(record.testCase, 500),
        assertionRef: record.assertionRef,
        implementationRef: record.implementationRef,
      }
    : {
        classification: record.classification,
        passageRef: record.passageRef,
        authorityRef: record.authorityRef,
        implementationRef: record.implementationRef,
        disagreement: clipped(record.disagreement, 4_000),
      }),
  ...staleDetails(record),
  updatedAt: record.updatedAt,
});

function ruleItem(entry, analysis, detail = false) {
  const assessment = analysis.assessments.find((record) => record.ruleId === entry.rule.id && record.scope !== 'files');
  return {
    kind: 'rule',
    id: entry.rule.id,
    name: entry.rule.title,
    title: entry.rule.title,
    requirement: clipped(entry.rule.requirement, 4_000),
    categories: entry.rule.categories,
    filename: entry.name,
    source: entry.source ?? 'workspace',
    readOnly: Boolean(entry.readOnly),
    projectPath: entry.projectPath ?? null,
    ...(entry.projectPath && { sourcePath: entry.projectPath }),
    stale: Boolean(entry.stale),
    status: entry.evaluation.status,
    includedCount: entry.evaluation.included.length,
    assessedCount: assessedFiles(analysis.assessments, entry.rule.id).size,
    excludedCount: entry.evaluation.excluded.length,
    findingCount: entry.evaluation.findings.length,
    ...(detail
      ? {
          raw: entry.raw,
          diskRaw: entry.diskRaw ?? entry.raw,
          rule: entry.rule,
          assessment: assessment ? assessmentItem(assessment) : null,
        }
      : {}),
  };
}

export function selectionScope(state, selection) {
  if (!selection) return null;
  const resolved = resolveAgentSelection(state.snapshot, state.agentAnalysis, selection);
  const filesForNode = createFilesForNode(state.snapshot, state.agentAnalysis);
  const files = selectionFiles(resolved, filesForNode, state.snapshot, state.agentAnalysis);
  return {
    resolved,
    filesForNode,
    subjectFileIds: new Set(files.subjectFileIds),
    contextFileIds: new Set(files.contextFileIds),
    preferredSymbolId: resolved.kind === 'symbol' ? resolved.id : null,
  };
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

function nodeItems(state, scope, endpointsOnly = false) {
  const { snapshot, agentAnalysis } = state;
  const fileIds = scope?.subjectFileIds;
  const intersects = (ids) => !fileIds || ids.some((id) => fileIds.has(id));
  const files = snapshot.files.filter((file) => !fileIds || fileIds.has(file.id));
  const groups = agentAnalysis.groups
    .filter((group) => intersects([...(group.fileIds ?? []), ...(group.supportingFileIds ?? [])]))
    .map(groupItem);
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
    .filter((edge) => !fileIds || fileIds.has(edge.sourceId) || fileIds.has(edge.targetId));
  const relationships = endpointsOnly ? [] : agentAnalysis.relationships
    .filter(
      (record) =>
        !scope ||
        recordRelevantToSelection(record, scope.resolved, fileIds, scope.filesForNode)
    )
    .map(relationshipItem);
  return [
    { kind: 'repository', id: 'repository', name: snapshot.name, fileCount: snapshot.files.length },
    ...groups,
    ...packages,
    ...components,
    ...directoryItems(snapshot, fileIds),
    ...files.map(fileItem),
    ...symbolItems(snapshot, fileIds, scope?.preferredSymbolId),
    ...(endpointsOnly ? externalNodes(edges) : edges.map(edgeItem)),
    ...relationships,
  ];
}

// The workspace replaces its state on refresh and on each successful write.
// Reuse normalized search text across keystrokes and pages of the same revision.
const nodeSearchCache = new WeakMap();
function searchableNodes(state, collection) {
  let cache = nodeSearchCache.get(state);
  if (!cache) nodeSearchCache.set(state, cache = new Map());
  if (!cache.has(collection)) {
    const items = nodeItems(state, null, collection === 'endpoints');
    const searchableByRecord = new Map();
    for (const item of items) {
      const text = collection === 'endpoints'
        ? [item.kind, item.id, item.name, item.path, item.declarationKind].join('\n')
        : JSON.stringify(item);
      searchableByRecord.set(item, text.toLowerCase());
    }
    cache.set(collection, { items, searchableByRecord });
  }
  return cache.get(collection);
}

const SEARCH_PART_SEPARATOR = /[\\/.:#\s_-]/;
function isSearchPart(value, query) {
  if (SEARCH_PART_SEPARATOR.test(query)) return false;
  let position = value.indexOf(query);
  while (position !== -1) {
    const before = position === 0 || SEARCH_PART_SEPARATOR.test(value[position - 1]);
    const end = position + query.length;
    const after = end === value.length || SEARCH_PART_SEPARATOR.test(value[end]);
    if (before && after) return true;
    position = value.indexOf(query, position + 1);
  }
  return false;
}

function searchRank(record, query, searchable) {
  const names = [];
  if (record.name) names.push(String(record.name));
  if (record.title) names.push(String(record.title));
  const values = names.map(value => value.toLowerCase());
  for (const value of names) values.push(value.replace(/\.[^.]+$/, '').toLowerCase());
  for (const value of [record.path, record.filePath, record.qualifiedName, record.id]) {
    if (value) values.push(String(value).toLowerCase());
  }
  if (values.some(value => value === query)) return 0;
  if (values.some(value => value.startsWith(query))) return 1;
  if (values.some(value => isSearchPart(value, query))) return 2;
  if (values.some(value => value.includes('/' + query) || value.includes(':' + query))) return 3;
  return searchable.includes(query) ? 4 : Number.POSITIVE_INFINITY;
}

function repositorySearchQueries(query) {
  const normalized = query.replaceAll('\\', '/').replace(/^\.\//, '');
  return normalized && normalized !== query ? [query, normalized] : [query];
}

function analysisItems(state, collection, scope) {
  const fileIds = scope?.subjectFileIds;
  const relevant = (record) =>
    !scope || recordRelevantToSelection(record, scope.resolved, fileIds, scope.filesForNode);
  const groups = state.agentAnalysis.groups
    .filter(relevant)
    .map(groupItem);
  const roles = state.agentAnalysis.roles.filter(relevant).map(roleItem);
  const relationships = state.agentAnalysis.relationships
    .filter(relevant)
    .map(relationshipItem);
  const assessments = state.agentAnalysis.assessments
    .filter(relevant)
    .map(assessmentItem);
  const evidenceLinks = (state.agentAnalysis.evidenceLinks ?? [])
    .filter(
      (record) =>
        !scope ||
        evidenceLinkRelevant(record, scope.resolved, fileIds, scope.filesForNode)
    )
    .map(evidenceLinkItem);
  const diagrams = (state.agentAnalysis.diagrams ?? [])
    .filter(record => !scope || record.evidence.some(ref => fileIds.has(ref.fileId)))
    .map(diagramItem);
  return collection === 'groups'
    ? groups
    : collection === 'roles'
      ? roles
      : collection === 'relationships'
        ? relationships
        : collection === 'assessments'
          ? assessments
          : collection === 'evidence-links'
            ? evidenceLinks
            : collection === 'diagrams'
              ? diagrams
              : [...groups, ...roles, ...relationships, ...assessments, ...evidenceLinks, ...diagrams];
}

function recordsFor(state, request, scope) {
  const { snapshot } = state,
    fileIds = scope?.subjectFileIds;
  if (request.collection === 'nodes' && request.kind) {
    const intersects = (ids) => !fileIds || ids.some((id) => fileIds.has(id));
    if (request.kind === 'repository')
      return [
        { kind: 'repository', id: 'repository', name: snapshot.name, fileCount: snapshot.files.length },
      ];
    if (request.kind === 'group')
      return state.agentAnalysis.groups
        .filter((group) => intersects([...(group.fileIds ?? []), ...(group.supportingFileIds ?? [])]))
        .map(groupItem);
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
    if (request.kind === 'symbol')
      return symbolItems(snapshot, fileIds, scope?.preferredSymbolId);
    if (request.kind === 'edge')
      return snapshot.edges
        .filter((edge) => !fileIds || fileIds.has(edge.sourceId) || fileIds.has(edge.targetId))
        .map(edgeItem);
    if (request.kind === 'relationship')
      return state.agentAnalysis.relationships
        .filter(
          (record) =>
            !scope ||
            recordRelevantToSelection(record, scope.resolved, fileIds, scope.filesForNode)
        )
        .map(relationshipItem);
    return [];
  }
  if (request.collection === 'nodes' || request.collection === 'endpoints')
    return nodeItems(state, scope, request.collection === 'endpoints');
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
  if (request.collection === 'symbols')
    return symbolItems(snapshot, fileIds, scope?.preferredSymbolId);
  if (request.collection === 'edges')
    return snapshot.edges
      .filter((edge) => !fileIds || fileIds.has(edge.sourceId) || fileIds.has(edge.targetId))
      .filter(edge => matchesResolution(edge, request.resolution) &&
        (!request.purpose || (edge.purpose ?? sourcePurpose(edge.from)) === request.purpose))
      .map(edgeItem);
  if (
    ['analysis', 'groups', 'roles', 'relationships', 'assessments', 'evidence-links', 'diagrams'].includes(
      request.collection
    )
  )
    return analysisItems(state, request.collection, scope);
  if (request.collection === 'rules')
    return state.rules
      .filter((entry) => !request.ruleId || entry.rule.id === request.ruleId)
      .flatMap(entry => {
        const applies = !fileIds || entry.evaluation.included.some(id => fileIds.has(id));
        const exclusion = fileIds && selectedExclusion(entry, fileIds);
        if (!applies && !exclusion) return [];
        return [{...ruleItem(entry, state.agentAnalysis, Boolean(request.ruleId)),
          ...(fileIds && {applicability: !applies ? 'excluded' : exclusion ? 'mixed' : 'applies', exclusion})}];
      });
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
  if (request.collection === 'investigations') {
    return buildInvestigationQueue(state, scope ?? {
      resolved: { kind: 'repository', id: 'repository', title: snapshot.name },
      subjectFileIds: new Set(snapshot.files.map((file) => file.id)),
      filesForNode: createFilesForNode(snapshot, state.agentAnalysis),
    });
  }
  if (request.collection === 'warnings') {
    const filesByPath = new Map(snapshot.files.map(file => [file.path, file.id]));
    const warnings = (snapshot.warnings ?? []).map((warning, index) => ({
      kind: 'scanner-warning',
      id: `warning:${index}`,
      code: warning.code,
      message: clipped(warning.message, 4_000),
      path: warning.path ?? null,
      fileId: filesByPath.get(warning.path) ?? null,
      line: warning.line ?? null,
    }));
    if (!scope || scope.resolved.kind === 'repository') return warnings;
    const compilerConfigPaths = selectedCompilerConfigPaths(snapshot, fileIds);
    return warnings.flatMap((warning) => {
      const selectionRelevance = warningSelectionRelevance(
        warning,
        fileIds,
        filesByPath,
        compilerConfigPaths
      );
      return selectionRelevance
        ? [{ ...warning, appliesToSelection: true, selectionRelevance }]
        : [];
    });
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
    compiler: snapshot.compiler,
    snapshotRevision: snapshot.revision,
    inventoryRevision: snapshot.inventoryRevision ?? snapshot.revision,
    stateRevision: state.stateRevision,
    files: snapshot.files.length,
    components: snapshot.components.length,
    packages: snapshot.packages?.length ?? 0,
    declarations: snapshot.files.reduce((total, file) => total + (file.symbols?.length ?? 0), 0),
    importReferences: snapshot.importReferenceCount ?? snapshot.edges.length,
    dependencyReferences: snapshot.edges.length,
    literalResolutionComplete: snapshot.literalResolutionComplete,
    dependencyResolutionComplete: snapshot.dependencyResolutionComplete,
    resolutionSummary: resolutionSummary(snapshot),
    coverage: snapshot.coverage,
    scanSettings: snapshot.scanSettings,
    scanSettingsSource: snapshot.scanSettingsSource,
    scanElapsedMs: snapshot.scanElapsedMs,
    scannedAt: snapshot.scannedAt,
    analysis: {
      groups: state.agentAnalysis.groups.length,
      roles: state.agentAnalysis.roles.length,
      relationships: state.agentAnalysis.relationships.length,
      assessments: state.agentAnalysis.assessments.length,
      evidenceLinks: state.agentAnalysis.evidenceLinks?.length ?? 0,
      diagrams: state.agentAnalysis.diagrams?.length ?? 0,
    },
    rules: state.rules.length,
    verificationRuns: state.verificationRuns?.length ?? 0,
    warnings: snapshot.warnings.length,
    validationErrors: state.validationErrors?.length ?? 0,
    analysisCapabilities,
  };
}

export function queryWorkspace(state, request) {
  const inventoryRevision = state.snapshot.inventoryRevision ?? state.snapshot.revision;
  if (request?.inventoryRevision !== undefined && request.inventoryRevision !== inventoryRevision)
    throw new AgentAnalysisError('The file inventory changed. Request a fresh first page.', 'INVENTORY_STALE');
  if (!COLLECTIONS.has(request?.collection))
    throw new AgentAnalysisError('Choose a supported query collection: ' + [...COLLECTIONS].join(', ') + '.');
  if (request.resolution !== undefined || request.purpose !== undefined) {
    if (request.collection !== 'edges') throw new AgentAnalysisError('Dependency filters require an edges query.');
    if (request.resolution !== undefined && !resolutionFilters.includes(request.resolution))
      throw new AgentAnalysisError('Choose a resolution filter from ' + resolutionFilters.join(', ') + '.');
    if (request.purpose !== undefined &&
        (typeof request.purpose !== 'string' || !Object.hasOwn(purposeNames, request.purpose)))
      throw new AgentAnalysisError('Choose a source purpose from ' + Object.keys(purposeNames).join(', ') + '.');
  }
  if (request.category !== undefined) {
    if (request.collection !== 'investigations')
      throw new AgentAnalysisError('category is only supported for investigation queries.');
    if (!INVESTIGATION_CATEGORIES.has(request.category))
      throw new AgentAnalysisError('Choose a supported investigation category.');
  }
  const offset = integer(request.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset');
  const limit = integer(request.limit, 40, 1, 200, 'limit');
  const scope = selectionScope(state, request.selection);
  const query = clipped(request.query, 1_000).toLowerCase();
  const searchQueries = repositorySearchQueries(query);
  const index = !scope && !request.kind && !request.stale && !request.category &&
    (request.collection === 'endpoints' || (request.collection === 'nodes' && query))
    ? searchableNodes(state, request.collection) : null;
  let records = index?.items ?? recordsFor(state, request, scope);
  if (request.collection === 'endpoints' && request.boundaryOnly === true) {
    const boundaries = new Set(['package','component','directory','group','file']);
    records = records.filter(record => boundaries.has(record.kind));
  }
  if (['assessments','evidence-links'].includes(request.collection) && request.ruleId) {
    if (!state.rules.some((entry) => entry.rule.id === request.ruleId))
      throw new AgentAnalysisError(`Unknown rule ID ${request.ruleId}.`);
    records = records.filter((record) => request.collection === 'assessments'
      ? record.ruleId === request.ruleId
      : record.ruleIds.includes(request.ruleId));
  }
  if (request.category) records = records.filter((record) => record.category === request.category);
  if (request.kind) records = records.filter((record) => record.kind === request.kind);
  if (request.stale !== undefined && typeof request.stale !== 'boolean') {
    throw new AgentAnalysisError('stale must be a boolean when supplied.');
  }
  if (request.stale === true) records = records.filter((record) => record.stale === true);
  const available = records.length;
  let total = available;
  // Retain a small ranked window on this immutable workspace state only.
  // Deep pages fall through to the normal bounded ranking loop.
  const cacheKey = index && query && JSON.stringify([query, request.boundaryOnly === true]);
  const prior = cacheKey && index.lastSearch;
  if (prior && prior.key === cacheKey && Math.min(prior.total, offset + limit) <= prior.records.length) {
    records = prior.records;
    total = prior.total;
  } else if (query) {
    // Keep stable order within each rank. Later results still count toward
    // pagination, but cannot displace an earlier match in the same bucket.
    const ranks = [[], [], [], [], []];
    const windowSize = Math.max(offset + limit, cacheKey ? 400 : 0);
    total = 0;
    for (const record of records) {
      const searchable = index?.searchableByRecord.get(record) ?? JSON.stringify(record).toLowerCase();
      const rank = Math.min(...searchQueries.map(candidate => searchRank(record, candidate, searchable)));
      if (rank === Number.POSITIVE_INFINITY) continue;
      const bucket = ranks[rank];
      if (!bucket) continue;
      total++;
      if (bucket.length < windowSize) bucket.push(record);
    }
    records = [].concat(...ranks);
    if (cacheKey) index.lastSearch = {key:cacheKey, total, records:records.slice(0, 400)};
  }
  const candidates = records.slice(offset, offset + limit);
  const responseByteLimit = 512 * 1024;
  const items = [];
  const encodedItems = candidates.map((item) => ({
    item,
    bytes: Buffer.byteLength(JSON.stringify(item)),
  }));
  const responseFor = (returned, itemBytes, values = []) => {
    const nextOffset = offset + returned < total ? offset + returned : null;
    const response = {
      repositoryId: state.repositoryId,
      snapshotRevision: state.snapshot.revision,
      inventoryRevision,
      stateRevision: state.stateRevision,
      collection: request.collection,
      ...(request.resolution && {resolution:request.resolution}),
      ...(request.purpose && {purpose:request.purpose}),
      ...(scope
        ? {
            selection: {
              kind: scope.resolved.kind,
              id: scope.resolved.id,
              title: scope.resolved.title,
              fileCount: scope.subjectFileIds.size,
              subjectFileCount: scope.subjectFileIds.size,
              ...verificationScope(scope.resolved.id, scope.subjectFileIds),
              contextFileCount: scope.contextFileIds.size,
            },
          }
        : {}),
      offset,
      limit,
      available,
      total,
      matched: total,
      returned,
      responseBytes: 0,
      responseByteLimit,
      byteTruncated: returned < candidates.length,
      nextOffset,
      hasMore: nextOffset !== null,
      items: [],
    };
    let measured = -1;
    while (response.responseBytes !== measured) {
      measured = response.responseBytes;
      const emptyArrayBytes = Buffer.byteLength(JSON.stringify(response));
      response.responseBytes = emptyArrayBytes + (returned ? itemBytes + returned - 1 : 0);
    }
    response.items = values;
    return response;
  };
  let itemBytes = 0;
  for (const encoded of encodedItems) {
    const candidateBytes = itemBytes + encoded.bytes;
    const candidate = responseFor(items.length + 1, candidateBytes);
    if (candidate.responseBytes > responseByteLimit) {
      if (items.length === 0) {
        throw new AgentAnalysisError(
          `Query item at offset ${offset} exceeds the ${responseByteLimit}-byte response limit; use a narrower collection or query.`,
          'QUERY_ITEM_TOO_LARGE'
        );
      }
      break;
    }
    items.push(encoded.item);
    itemBytes = candidateBytes;
  }
  const response = responseFor(items.length, itemBytes, items);
  if (response.responseBytes > responseByteLimit)
    throw new AgentAnalysisError('Query metadata exceeds the response byte limit.');
  if (Buffer.byteLength(JSON.stringify(response)) !== response.responseBytes)
    throw new AgentAnalysisError('Query response byte accounting failed.');
  return response;
}

export function pageRuleEvaluation(evaluation, request = {}) {
  const offset = integer(request.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset');
  const limit = integer(request.limit, 40, 1, 200, 'limit');
  const offsets = request.offsets && typeof request.offsets === 'object' ? request.offsets : {};
  const offsetFor = field => integer(offsets[field], offset, 0, Number.MAX_SAFE_INTEGER, `${field} offset`);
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
    const fieldOffset = offsetFor(field);
    const items = values.slice(fieldOffset, fieldOffset + limit);
    result[field] = items;
    result.pages[field] = {
      offset: fieldOffset,
      limit,
      total: values.length,
      returned: items.length,
      nextOffset: fieldOffset + items.length < values.length ? fieldOffset + items.length : null,
    };
  }
  const findingChanges = evaluation.findingChanges ?? {};
  result.findingChanges = { ...findingChanges, pages: {} };
  for (const field of ['added', 'removed', 'changed']) {
    const values = Array.isArray(findingChanges[field]) ? findingChanges[field] : [];
    const fieldOffset = offsetFor(`findingChanges.${field}`);
    const items = values.slice(fieldOffset, fieldOffset + limit);
    result.findingChanges[field] = items;
    result.findingChanges.pages[field] = {
      offset: fieldOffset,
      limit,
      total: values.length,
      returned: items.length,
      nextOffset: fieldOffset + items.length < values.length ? fieldOffset + items.length : null,
    };
  }
  const unique = values => [...new Set(values ?? [])];
  const compactResult = item => ({ fileId: item.fileId, status: item.status });
  const compactChange = item => ({ fileId: item.fileId, kind: item.kind });
  const compactDependency = item => ({
    sourceFileId: item.sourceFileId,
    targetFileId: item.targetFileId,
  });
  result.graphScope = {
    included: unique(evaluation.included),
    excluded: unique(evaluation.excluded),
    added: unique(evaluation.added),
    removed: unique(evaluation.removed),
    findings: (evaluation.findings ?? []).map(compactResult),
    evaluations: (evaluation.evaluations ?? []).map(compactResult),
    dependencyContext: (evaluation.dependencyContext ?? []).map(compactDependency),
    findingChanges: {
      added: (findingChanges.added ?? []).map(compactChange),
      removed: (findingChanges.removed ?? []).map(compactChange),
      changed: (findingChanges.changed ?? []).map(compactChange),
    },
  };
  const governed = new Set(evaluation.included ?? []);
  const attemptedStatuses = new Set(['no-violation-found', 'violation-found', 'unresolved']);
  const conclusiveStatuses = new Set(['no-violation-found', 'violation-found']);
  const attempted = new Set();
  const conclusive = new Set();
  const unresolved = new Set();
  for (const item of evaluation.evaluations ?? []) {
    if (!governed.has(item.fileId)) continue;
    if (attemptedStatuses.has(item.status)) attempted.add(item.fileId);
    if (conclusiveStatuses.has(item.status)) conclusive.add(item.fileId);
    if (item.status === 'unresolved') unresolved.add(item.fileId);
  }
  result.summary = {
    included: governed.size,
    excluded: new Set(evaluation.excluded ?? []).size,
    added: new Set(evaluation.added ?? []).size,
    removed: new Set(evaluation.removed ?? []).size,
    attempted: attempted.size,
    conclusive: conclusive.size,
    unresolved: unresolved.size,
    unevaluated: Math.max(0, governed.size - attempted.size),
  };
  return result;
}
