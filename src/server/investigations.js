import { evidenceLinkRelevant, recordRelevantToSelection } from '../selection.js';
import { assessedFiles } from './agent-analysis.js';
import { verificationRecordIsStaleForRules } from '../verification-record.js';

const text = (value, maximum) => String(value ?? '').slice(0, maximum);
const words = (value) => String(value ?? '').replaceAll('-', ' ');

function evidence(values) {
  return (values ?? [])
    .filter((value) =>
      typeof value?.fileId === 'string' &&
      Number.isInteger(value.startLine) &&
      Number.isInteger(value.endLine)
    )
    .slice(0, 20)
    .map(({ fileId, startLine, endLine }) => ({ fileId, startLine, endLine }));
}

function item({
  category,
  subjectId,
  title,
  reason,
  selectionId,
  selectionKind,
  sourceEvidence = [],
  guidance,
  priority = 'normal',
}) {
  return {
    kind: 'investigation',
    id: 'investigation:' + category + ':' + encodeURIComponent(subjectId),
    category,
    title: text(title, 500),
    reason: text(reason, 2_000),
    selectionId,
    selectionKind,
    evidence: evidence(sourceEvidence),
    guidance: text(guidance, 2_000),
    priority,
  };
}

function edgeEvidence(edge, filesById) {
  const source = filesById.get(edge.sourceId);
  if (!source || source.readable === false || !Number.isInteger(edge.line) || edge.line < 1) return [];
  return [{ fileId: edge.sourceId, startLine: edge.line, endLine: edge.line }];
}

function recordSelection(record, filesById, filesForNode) {
  if (
    typeof record.nodeId === 'string' &&
    (record.nodeId === 'repository' || filesForNode(record.nodeId).length)
  ) {
    return { id: record.nodeId, kind: kindForId(record.nodeId) };
  }
  if (typeof record.sourceId === 'string' && record.id?.startsWith('relationship:'))
    return { id: record.id, kind: 'relationship' };
  if (typeof record.id === 'string' && record.id.startsWith('group:'))
    return { id: record.id, kind: 'group' };
  const evidenceId = record.evidence?.find((reference) => filesById.has(reference.fileId))?.fileId;
  const fileId = evidenceId ?? record.fileIds?.find((id) => filesById.has(id));
  return fileId ? { id: fileId, kind: 'file' } : null;
}

function kindForId(id) {
  if (id === 'repository') return 'repository';
  const prefix = String(id).split(':', 1)[0];
  return ['group', 'directory', 'component', 'package', 'file', 'symbol', 'edge', 'relationship']
    .includes(prefix) ? prefix : 'file';
}

const COMMUNICATION_TYPES = new Set(['api', 'call', 'event', 'data-access']);

function substantiveContract(record) {
  return COMMUNICATION_TYPES.has(record.type) &&
    !record.stale &&
    record.basis !== 'unresolved' &&
    (record.contractSides
      ? Boolean(record.contractSides.source && record.contractSides.target)
      : [record.inputs, record.outputs, record.effects, record.errors].some((values) => values?.length));
}

function contractContexts(relationships, filesForNode) {
  return relationships.filter(substantiveContract).map((record) => ({
    sourceFiles: new Set(filesForNode(record.sourceId)),
    targetFiles: new Set(filesForNode(record.targetId)),
    targetEvidenceFiles: new Set((record.contractSides?.target?.evidence ?? record.evidence ?? []).map((reference) => reference.fileId)),
    sourceEvidence: (record.contractSides?.source?.evidence ?? record.evidence ?? []).reduce((byFile, reference) => {
      const ranges = byFile.get(reference.fileId) ?? [];
      ranges.push(reference);
      byFile.set(reference.fileId, ranges);
      return byFile;
    }, new Map()),
  }));
}

function runtimeContractExplained(edge, contexts) {
  return contexts.some((context) =>
    context.sourceFiles.has(edge.sourceId) &&
    context.targetFiles.has(edge.targetId) &&
    context.targetEvidenceFiles.has(edge.targetId) &&
    Number.isInteger(edge.line) &&
    (context.sourceEvidence.get(edge.sourceId) ?? []).some((reference) =>
      reference.startLine <= edge.line && reference.endLine >= edge.line
    )
  );
}

function dependencyInvestigation(edge, filesById) {
  if (edge.computed) {
    return item({
      category: 'dependency',
      subjectId: edge.id,
      title: 'Resolve computed dependency in ' + (filesById.get(edge.sourceId)?.path ?? edge.sourceId),
      reason: 'The module expression is computed, so the scanner cannot establish its target.',
      selectionId: edge.id,
      selectionKind: 'edge',
      sourceEvidence: edgeEvidence(edge, filesById),
      guidance: 'Inspect the expression and its bounded callers. Record a possible target only when source evidence establishes it.',
      priority: 'high',
    });
  }
  if (edge.resolution === 'unresolved') {
    return item({
      category: 'dependency',
      subjectId: edge.id,
      title: 'Resolve ' + (edge.specifier || 'unresolved dependency'),
      reason: 'The literal reference is unresolved' + (edge.reason ? ' (' + words(edge.reason) + ').' : '.'),
      selectionId: edge.id,
      selectionKind: 'edge',
      sourceEvidence: edgeEvidence(edge, filesById),
      guidance: 'Inspect the importing file, its compiler project, and the relevant package declaration. Refresh after correcting configuration or source.',
      priority: 'high',
    });
  }
  if (edge.moduleLoad === 'uncertain') {
    return item({
      category: 'dependency',
      subjectId: edge.id,
      title: 'Establish runtime behavior for ' + edge.specifier,
      reason: 'The target is known, but whether this reference loads it at runtime is uncertain' +
        (edge.moduleLoadReason ? ' (' + words(edge.moduleLoadReason) + ').' : '.'),
      selectionId: edge.id,
      selectionKind: 'edge',
      sourceEvidence: edgeEvidence(edge, filesById),
      guidance: 'Inspect the effective compiler settings and emitted module behavior before treating this dependency as executable or erased.',
    });
  }
  return null;
}

function productionSource(path) {
  return !/(^|\/)(tests?|__tests__|docs?|fixtures?|examples?)(\/|$)/i.test(path) &&
    !/\.(test|spec)\.[cm]?[jt]sx?$/i.test(path);
}

function directPhysicalChildren(snapshot, fileIds, basePath) {
  const filesById = new Map(snapshot.files.map((file) => [file.id, file]));
  const directories = new Map();
  const files = [];
  const normalizedBase = basePath === '.' ? '' : String(basePath ?? '').replace(/\/$/, '');
  const prefix = normalizedBase ? normalizedBase + '/' : '';
  for (const fileId of fileIds) {
    const file = filesById.get(fileId);
    if (!file || !file.supported || !productionSource(file.path) || !file.path.startsWith(prefix)) continue;
    const relative = file.path.slice(prefix.length);
    const separator = relative.indexOf('/');
    if (separator < 0) {
      files.push({ id: file.id, kind: 'file', title: file.path, file });
      continue;
    }
    const path = prefix + relative.slice(0, separator);
    directories.set(path, {
      id: 'directory:' + encodeURIComponent(path),
      kind: 'directory',
      title: path,
    });
  }
  return [...directories.values(), ...files];
}

function directExplanationTargets(state, scope) {
  const { snapshot, agentAnalysis } = state;
  const selected = scope.resolved;
  if (selected.kind === 'repository') {
    const groups = agentAnalysis.groups
      .filter((group) => group.parentId === 'repository')
      .map((group) => ({ id: group.id, kind: 'group', title: group.title, sourceEvidence: group.evidence }));
    const packages = (snapshot.packages ?? [])
      .filter((pkg) => pkg.path !== '.')
      .map((pkg) => ({ id: pkg.id, kind: 'package', title: pkg.name }));
    if (packages.length) return [...groups, ...packages];
    const components = snapshot.components
      .filter((component) => component.path !== '.')
      .map((component) => ({ id: component.id, kind: 'component', title: component.name }));
    if (components.length) return [...groups, ...components];
    return [
      ...groups,
      ...directPhysicalChildren(snapshot, scope.subjectFileIds, '.'),
    ];
  }
  if (selected.kind === 'package') {
    const pkg = snapshot.packages.find((candidate) => candidate.id === selected.id);
    return directPhysicalChildren(snapshot, scope.subjectFileIds, pkg?.path ?? '.');
  }
  if (selected.kind === 'component') {
    const component = snapshot.components.find((candidate) => candidate.id === selected.id);
    return directPhysicalChildren(snapshot, scope.subjectFileIds, component?.path ?? '.');
  }
  if (selected.kind === 'directory') {
    return directPhysicalChildren(snapshot, scope.subjectFileIds, selected.path);
  }
  if (selected.kind === 'group') {
    const childGroups = agentAnalysis.groups.filter((group) => group.parentId === selected.id);
    const children = childGroups.map((group) => ({
      id: group.id,
      kind: 'group',
      title: group.title,
      sourceEvidence: group.evidence,
    }));
    const claimed = new Set(childGroups.flatMap((group) => group.fileIds));
    const files = snapshot.files
      .filter((file) =>
        scope.subjectFileIds.has(file.id) &&
        !claimed.has(file.id) &&
        file.supported &&
        productionSource(file.path)
      )
      .map((file) => ({ id: file.id, kind: 'file', title: file.path, file }));
    return [...children, ...files];
  }
  if (selected.kind === 'file') {
    const file = snapshot.files.find((candidate) => candidate.id === selected.id);
    if (!file?.supported || !productionSource(file.path)) return [];
    return (file.symbols ?? [])
      .filter((symbol) => !symbol.parentId && ['function', 'arrow'].includes(symbol.kind))
      .map((symbol) => ({
        id: symbol.id,
        kind: 'symbol',
        title: symbol.qualifiedName ?? symbol.name,
        sourceEvidence: file.readable === false ? [] : [{
          fileId: file.id,
          startLine: symbol.startLine,
          endLine: symbol.endLine,
        }],
      }));
  }
  return [];
}

/**
 * Derive bounded next investigations from structural facts and saved analysis.
 * The records are advisory. They identify unknowns without asserting a call,
 * contract, pass, or failure.
 */
export function buildInvestigationQueue(state, scope) {
  const { snapshot, agentAnalysis } = state;
  const filesById = new Map(snapshot.files.map((file) => [file.id, file]));
  const boundaryLabels = new Map([
    ...(snapshot.packages ?? []).map((pkg) => [pkg.id, pkg.name || pkg.path]),
    ...snapshot.components.map((component) => [component.id, component.name || component.path]),
  ]);
  const selectedFileIds = scope.subjectFileIds;
  const filesForNode = scope.filesForNode;
  const relevant = (record) => {
    if (
      record.stale &&
      typeof record.nodeId === 'string' &&
      filesForNode(record.nodeId).length === 0
    ) {
      return (record.evidence ?? []).some((reference) => selectedFileIds.has(reference.fileId));
    }
    return recordRelevantToSelection(record, scope.resolved, selectedFileIds, filesForNode);
  };
  const items = [];

  for (const link of agentAnalysis.evidenceLinks ?? []) {
    if (!link.stale) continue;
    const attached = evidenceLinkRelevant(link, scope.resolved, selectedFileIds, filesForNode);
    if (!attached && (filesForNode(link.nodeId).length || !relevant(link))) continue;
    const selection = recordSelection(link, filesById, filesForNode);
    if (!selection) continue;
    items.push(item({
      category: 'refresh', subjectId: link.id, title: 'Review evidence for ' + link.title,
      reason: (link.staleReasons ?? []).join(' ') || 'The cited evidence or its rule has changed.',
      selectionId: selection.id, selectionKind: selection.kind, sourceEvidence: link.evidence,
      guidance: 'Read the cited passages and current rule. Update the assertion or guidance link, or retract it.',
      priority: 'high',
    }));
  }

  for (const record of [
    ...agentAnalysis.groups,
    ...agentAnalysis.roles,
    ...agentAnalysis.relationships,
    ...agentAnalysis.assessments,
  ].filter((record) => record.stale && relevant(record))) {
    const selection = recordSelection(record, filesById, filesForNode);
    if (!selection) continue;
    const subjectId = typeof record.nodeId === 'string'
      ? 'role:' + record.nodeId
      : typeof record.ruleId === 'string'
        ? 'assessment:' + (record.id ?? record.ruleId)
        : String(record.id).startsWith('group:')
          ? 'group:' + record.id
          : 'relationship:' + record.id;
    items.push(item({
      category: 'refresh',
      subjectId,
      title: 'Reassess ' + (record.title ?? record.operation ?? record.ruleId ?? subjectId),
      reason: (record.staleReasons ?? ['The saved interpretation is stale.']).join(' '),
      selectionId: selection.id,
      selectionKind: selection.kind,
      sourceEvidence: record.evidence,
      guidance: 'Read the cited source and current structural context, then submit a replacement or retract the obsolete record.',
      priority: 'high',
    }));
  }

  for (const record of agentAnalysis.relationships.filter((candidate) =>
    !candidate.stale &&
    relevant(candidate) &&
    COMMUNICATION_TYPES.has(candidate.type) &&
    !substantiveContract(candidate)
  )) {
    const missingSide = record.contractSides && (!record.contractSides.source || !record.contractSides.target);
    const sideName = record.contractSides?.source
      ? (record.type === 'api' ? 'provider' : 'target')
      : (record.type === 'api' ? 'client' : 'source');
    items.push(item({
      category: 'contract',
      subjectId: 'relationship:' + record.id,
      title: 'Complete ' + (record.operation || record.description || record.id),
      reason: missingSide ? `The ${sideName} side has no recorded source evidence.`
        : record.basis === 'unresolved'
        ? 'The saved communication relationship is explicitly unresolved.'
        : 'The saved communication relationship has no inputs, outputs, effects, or errors.',
      selectionId: record.id,
      selectionKind: 'relationship',
      sourceEvidence: record.evidence,
      guidance: missingSide
        ? `Trace the ${sideName} side of this operation. Add a separate summary with citations only if the source supports it. Otherwise keep that side open.`
        : 'Read the cited endpoints and update the relationship with the established contract details and uncertainty, or retract it if the connection is unsupported.',
    }));
  }

  const selectedEdges = snapshot.edges.filter(
    (edge) => selectedFileIds.has(edge.sourceId) || selectedFileIds.has(edge.targetId)
  );
  const reviewedUnknownEdges = new Set(
    agentAnalysis.roles
      .filter((record) => !record.stale && record.basis === 'unresolved')
      .map((record) => record.nodeId)
  );
  const explainedContracts = contractContexts(agentAnalysis.relationships, filesForNode);
  const boundaryCandidates = new Map();
  for (const edge of selectedEdges) {
    if (reviewedUnknownEdges.has(edge.id)) continue;
    const next = dependencyInvestigation(edge, filesById);
    if (next) items.push(next);
  }

  for (const edge of selectedEdges) {
    if (
      edge.resolution !== 'internal' ||
      edge.moduleLoad !== 'runtime' ||
      !edge.targetId ||
      reviewedUnknownEdges.has(edge.id) ||
      runtimeContractExplained(edge, explainedContracts)
    ) {
      continue;
    }
    const source = filesById.get(edge.sourceId);
    const target = filesById.get(edge.targetId);
    if (!source || !target || !productionSource(source.path)) continue;
    const sourceBoundary = source.packageId ?? source.componentId;
    const targetBoundary = target.packageId ?? target.componentId;
    if (!sourceBoundary || !targetBoundary || sourceBoundary === targetBoundary) continue;
    const boundaryId = sourceBoundary + '→' + targetBoundary;
    const candidate = boundaryCandidates.get(boundaryId) ?? {
      sourceBoundary,
      targetBoundary,
      edges: [],
    };
    candidate.edges.push({ edge, source, target });
    boundaryCandidates.set(boundaryId, candidate);
  }
  for (const [boundaryId, candidate] of boundaryCandidates) {
    const { edge } = candidate.edges.find((entry) => entry.edge.kind === 'import') ?? candidate.edges[0];
    const sourceLabel = boundaryLabels.get(candidate.sourceBoundary) ?? candidate.sourceBoundary;
    const targetLabel = boundaryLabels.get(candidate.targetBoundary) ?? candidate.targetBoundary;
    items.push(item({
      category: 'contract',
      subjectId: boundaryId,
      title: 'Investigate ' + sourceLabel + ' → ' + targetLabel,
      reason: candidate.edges.length + ' extracted runtime ' +
        (candidate.edges.length === 1 ? 'reference crosses ' : 'references cross ') +
        sourceLabel + ' → ' + targetLabel +
        '. An import alone does not establish a call or communication contract. The selected reference is a concrete starting point.',
      selectionId: edge.id,
      selectionKind: 'edge',
      sourceEvidence: edgeEvidence(edge, filesById),
      guidance: 'Read the selected endpoints and their callers, then inspect the remaining references in bounded pages. Submit source-backed call, API, event, or data-access relationships only where behavior is established.',
    }));
  }

  const selectedFile = scope.resolved.kind === 'file'
    ? filesById.get(scope.resolved.id)
    : scope.resolved.kind === 'symbol'
      ? filesById.get([...selectedFileIds][0])
      : null;
  const selectedCanHaveRole =
    ['package', 'component', 'directory', 'group', 'file', 'symbol'].includes(scope.resolved.kind) &&
    (!selectedFile || (selectedFile.supported && productionSource(selectedFile.path))) &&
    !(scope.resolved.kind === 'directory' && !productionSource(scope.resolved.path));
  if (
    selectedCanHaveRole &&
    !agentAnalysis.roles.some((record) => record.nodeId === scope.resolved.id)
  ) {
    const symbol = scope.resolved.symbol;
    const symbolFile = filesById.get([...selectedFileIds][0]);
    const symbolEvidence =
      scope.resolved.kind === 'symbol' &&
      symbolFile?.readable !== false &&
      Number.isInteger(symbol?.startLine) &&
      Number.isInteger(symbol?.endLine)
        ? [{
            fileId: [...selectedFileIds][0],
            startLine: symbol.startLine,
            endLine: symbol.endLine,
          }]
        : [];
    items.push(item({
      category: 'explanation',
      subjectId: scope.resolved.id,
      title: 'Explain ' + scope.resolved.title,
      reason: 'No source-backed responsibility has been submitted for this selected area.',
      selectionId: scope.resolved.id,
      selectionKind: scope.resolved.kind,
      sourceEvidence: symbolEvidence,
      guidance: 'Request bounded context, read the relevant source, and submit its responsibility, inputs, outputs, effects, and evidence.',
      priority: 'high',
    }));
  }

  const roleIds = new Set(agentAnalysis.roles.map((record) => record.nodeId));
  for (const target of directExplanationTargets(state, scope)) {
    if (roleIds.has(target.id)) continue;
    const targetFile = target.file ?? filesById.get(target.id);
    items.push(item({
      category: 'explanation',
      subjectId: target.id,
      title: 'Explain ' + target.title,
      reason: 'This direct child of ' + scope.resolved.title + ' has no source-backed responsibility.',
      selectionId: target.id,
      selectionKind: target.kind,
      sourceEvidence: target.sourceEvidence ??
        (targetFile?.readable === false || !targetFile ? [] : [{ fileId: targetFile.id, startLine: 1, endLine: 1 }]),
      guidance: 'Open this child, request bounded context, and submit a responsibility only after reading the relevant source.',
    }));
  }

  for (const file of snapshot.files.filter(
    (candidate) =>
      selectedFileIds.has(candidate.id) &&
      ['partial', 'skipped-error', 'skipped-limit'].includes(candidate.analysisStatus)
  )) {
    items.push(item({
      category: 'coverage',
      subjectId: file.id,
      title: 'Complete structural coverage for ' + file.path,
      reason: 'Structural analysis is ' +
        (file.analysisStatus === 'partial' ? 'partial' : 'unavailable') + ' for this file (' +
        words(file.analysisStatus) + ').',
      selectionId: file.id,
      selectionKind: 'file',
      sourceEvidence: file.analysisStatus === 'partial' && file.readable !== false
        ? [{ fileId: file.id, startLine: 1, endLine: 1 }]
        : [],
      guidance: 'Inspect the scan warning and source format. Treat missing declarations or dependencies as unknown until the file can be parsed.',
      priority: 'high',
    }));
  }

  const incompleteProjects = new Map();
  for (const file of snapshot.files) {
    if (
      !selectedFileIds.has(file.id) ||
      !file.supported ||
      file.dependenciesConfigComplete !== false ||
      ['partial', 'skipped-error'].includes(file.analysisStatus)
    ) {
      continue;
    }
    const key = file.configContext?.path ?? file.configContext?.status ?? 'missing';
    const group = incompleteProjects.get(key) ?? [];
    group.push(file);
    incompleteProjects.set(key, group);
  }
  for (const [config, files] of incompleteProjects) {
    const representative = files.find((file) => productionSource(file.path)) ?? files[0];
    items.push(item({
      category: 'coverage',
      subjectId: 'config:' + config,
      title: 'Complete compiler context for ' + config,
      reason: files.length + ' selected ' + (files.length === 1 ? 'file has' : 'files have') +
        ' incomplete dependency configuration.',
      selectionId: representative.id,
      selectionKind: 'file',
      sourceEvidence: representative.readable === false
        ? []
        : [{ fileId: representative.id, startLine: 1, endLine: 1 }],
      guidance: 'Review the project configuration and unavailable inherited package settings before treating absent dependency edges as independence.',
    }));
  }

  if (snapshot.coverage?.inventoryTruncated) {
    items.push(item({
      category: 'coverage',
      subjectId: 'inventory',
      title: 'Complete repository inventory',
      reason: 'The repository inventory reached its configured file limit, so membership may be incomplete.',
      selectionId: scope.resolved.id,
      selectionKind: scope.resolved.kind,
      guidance: 'Analyze a smaller checkout containing the intended area, then rescan and reassess area membership.',
      priority: 'high',
    }));
  }

  for (const entry of state.rules) {
    const included = entry.evaluation.included.filter((fileId) => selectedFileIds.has(fileId));
    if (!included.length) continue;
    const covered = assessedFiles(agentAnalysis.assessments, entry.rule.id);
    const unreviewed = included.find(id => !covered.has(id));
    if (
      ['not-evaluated', 'unresolved'].includes(entry.evaluation.status) &&
      unreviewed
    ) {
      const first = filesById.get(unreviewed);
      items.push(item({
        category: 'rule-assessment',
        subjectId: entry.rule.id,
        title: 'Assess ' + entry.rule.title,
        reason: 'The deterministic rule status is ' + words(entry.evaluation.status) +
          ' and there is no current scoped assessment.',
        selectionId: unreviewed,
        selectionKind: 'file',
        sourceEvidence: first && first.readable !== false
          ? [{ fileId: first.id, startLine: 1, endLine: 1 }]
          : [],
        guidance: 'Resolve the saved rule scope, inspect representative and exceptional subjects, and submit an assessment with uncertainty and citations.',
      }));
    }
    if (entry.rule.categories.includes('Verification')) {
      const recorded = (state.verificationRuns ?? []).some(
        (run) =>
          (run.scope?.ruleIds ?? []).includes(entry.rule.id) &&
          !verificationRecordIsStaleForRules(run, snapshot.revision, [entry.rule.id])
      );
      if (!recorded) {
        items.push(item({
          category: 'verification',
          subjectId: entry.rule.id,
          title: 'Record verification for ' + entry.rule.title,
          reason: 'No recorded execution result is pinned to this rule and source snapshot.',
          selectionId: included[0],
          selectionKind: 'file',
          guidance: 'Run an authorized check outside Cthru, then import its actual command, status, scope, and snapshot. A discovered test file does not establish a passing result.',
          priority: 'low',
        }));
      }
    }
  }

  const order = new Map([['high', 0], ['normal', 1], ['low', 2]]);
  return items.sort(
    (left, right) =>
      order.get(left.priority) - order.get(right.priority) ||
      left.category.localeCompare(right.category) ||
      left.id.localeCompare(right.id)
  );
}
