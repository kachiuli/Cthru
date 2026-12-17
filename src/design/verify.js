import { designReadinessIssues, reconcileDesign } from './document.js';
import { referenceIdentityLabel, referenceIdentityStatus } from './reference-identity.js';
import { dependencyBindingNames, dependencySourceReferenceId } from '../dependency-description.js';
import { ruleScopeForPath } from '../server/rules.js';

const IMPLEMENTED = 'implemented';
const PARTIAL = 'partial';
const OUTSTANDING = 'outstanding';
const CONFLICTING = 'conflicting';
const REVIEW = 'requires-review';
const UNVERIFIABLE = 'unverifiable';

const mapById = (values = []) => new Map(values.filter(value => value?.id).map(value => [value.id, value]));
const normalized = value => String(value ?? '').trim().toLocaleLowerCase();
const endpointValue = (change, key, original) => Object.hasOwn(change, key) ? change[key] : original;
const SEMANTIC_TYPES = new Set(['call', 'api', 'event', 'data-access']);
const RUNTIME_TYPES = new Set(['runtime-import', 'import']);
const HIGH_LEVEL_CHANGE_FIELDS = ['constraints', 'preserve'];
const PARENT_KINDS = new Set(['repository', 'package', 'component', 'directory', 'group']);

function result(change, status, reason, detail = {}) {
  return { id: change.id, kind: change.kind, status, reason, ...detail };
}

function resolveNode(design, nodes, id, reconciliation = null) {
  if (!id) return { status: 'unresolved', requestedId: id };
  const reconciled = reconciliation?.nodes?.[id];
  if (reconciled) {
    if (reconciled.status === 'matched' && nodes.has(reconciled.id))
      return { status: 'matched', requestedId: id, id: reconciled.id, node: nodes.get(reconciled.id), matchedBy: 'reconciliation' };
    return {
      status: ['requires-review', 'conflicting'].includes(reconciled.status) ? 'ambiguous' : 'missing',
      requestedId: id,
      detail: reconciled.detail,
    };
  }
  const boundId = design.bindings?.[id] ?? id;
  if (nodes.has(boundId)) return { status: 'matched', requestedId: id, id: boundId, node: nodes.get(boundId) };
  const proposed = design.modules?.find(module => module.id === id);
  if (!proposed?.path) return { status: 'missing', requestedId: id };
  // A function's containing file is not the proposed module itself.
  const matches = [...nodes.values()].filter(node => node.kind !== 'symbol' && node.path === proposed.path);
  if (matches.length === 1)
    return { status: 'matched', requestedId: id, id: matches[0].id, node: matches[0], matchedBy: 'path' };
  return {
    status: matches.length > 1 ? 'ambiguous' : 'missing',
    requestedId: id,
    candidates: matches.map(node => node.id),
  };
}

function referenceEquivalent(reference, candidate, endpoints = null) {
  if (!reference || !candidate) return false;
  if (reference.type === 'unknown') return false;
  if (reference.type !== candidate.type) return false;
  if (reference.operation && !reference.bindings?.length &&
      ['import','runtime-import','type-import'].includes(candidate.type) &&
      dependencyBindingNames(candidate).includes(reference.operation)) {
    return candidate.sourceId === (endpoints?.sourceId ?? reference.sourceId) &&
      candidate.targetId === (endpoints?.targetId ?? reference.targetId) &&
      (!reference.specifier || candidate.specifier === reference.specifier);
  }
  return referenceIdentityStatus(reference, candidate, endpoints ?? {}) === 'matched';
}

function referenceMatches(reference, refs, endpoints = null, reconciliation = null) {
  if (!endpoints) {
    const reconciled = reconciliation?.refs?.[reference?.id];
    if (reconciled?.status === 'matched' && refs.has(reconciled.id)) return [refs.get(reconciled.id)];
    if (reconciled && reconciled.status !== 'matched') return [];
  }
  const sameId = refs.get(reference?.id);
  if (sameId && referenceEquivalent(reference, sameId, endpoints)) return [sameId];
  return [...refs.values()].filter(candidate => !candidate.aggregateOnly &&
    referenceEquivalent(reference, candidate, endpoints));
}

const usableReference = reference => !reference?.stale && reference?.basis !== 'unresolved';

function requestedContract(change) {
  const fields = ['inputs', 'outputs', 'effects', 'errors'];
  // Add and redirect forms present description as Purpose, so it is a
  // requirement. Removal reasons and preservation labels remain explanatory.
  if (['add', 'redirect'].includes(change.kind)) fields.unshift('description');
  return fields.filter(key => String(change[key] ?? '').trim());
}

function contractMatches(change, reference) {
  return requestedContract(change).every(key => {
    const current = Array.isArray(reference[key]) ? reference[key] : [reference[key]];
    return current.some(value => normalized(value) === normalized(change[key]));
  });
}

function nodeFileIds(node) {
  if (!node) return [];
  if (node.kind === 'file') return [node.id];
  if (node.kind === 'symbol' && node.fileId) return [node.fileId];
  return node.fileIds ?? [];
}

function sourceComplete(catalog, nodes, sourceId) {
  const source = nodes.get(sourceId);
  if (source?.analysisComplete === false || source?.dependenciesConfigComplete === false) return false;
  const relevant = new Set([sourceId, ...nodeFileIds(source)]);
  if ((catalog.refs ?? []).some(ref => relevant.has(ref.sourceId) &&
      (ref.resolution === 'unresolved' || ref.moduleLoad === 'uncertain'))) return false;
  if (source?.analysisComplete === true && source?.dependenciesConfigComplete !== false) return true;
  const files = nodeFileIds(source).map(id => nodes.get(id)).filter(Boolean);
  if (files.length) return files.every(file => file.supported !== false &&
    file.analysisStatus === 'parsed' && file.analysisComplete !== false &&
    file.dependenciesConfigComplete !== false);
  const coverage = catalog?.coverage;
  return Boolean(coverage) && !coverage.inventoryTruncated && !coverage.partialParsedFiles && !coverage.excludedFiles &&
    !coverage.skippedByLimit && !coverage.skippedByError;
}

function endpointPaths(node, nodes) {
  if (!node) return [];
  if (node.kind === 'file') return node.path ? [node.path] : [];
  if (node.kind === 'symbol') return node.filePath ? [node.filePath] : [];
  const members = nodeFileIds(node).map(id => nodes.get(id)?.path).filter(Boolean);
  return members.length ? members : (node.path ? [node.path] : []);
}

function catalogSnapshot(catalog, nodes) {
  const values = [...nodes.values()];
  return {
    revision: catalog.snapshotRevision,
    files: values.filter(node => node.kind === 'file').map(node => ({
      id: node.id, path: node.path, supported: node.supported !== false,
    })),
    packages: values.filter(node => node.kind === 'package').map(node => ({
      id: node.id, path: node.path, fileIds: node.fileIds ?? [],
    })),
    components: values.filter(node => node.kind === 'component').map(node => ({
      id: node.id, path: node.path, fileIds: node.fileIds ?? [],
    })),
    edges: [],
  };
}

function rulePathStatus(snapshot, rule, paths) {
  if (!paths.length) return 'uncertain';
  const statuses = paths.map(path => ruleScopeForPath(snapshot, rule, path).status);
  if (statuses.includes('applies')) return 'applies';
  if (statuses.includes('uncertain')) return 'uncertain';
  return statuses.every(status => status === 'excluded') ? 'excluded' : 'not-applicable';
}

function governanceAssessment(design, catalog, nodes, reconciliation, results) {
  const snapshot = catalogSnapshot(catalog, nodes);
  const exceptions = new Map((design.governance?.exceptions ?? []).map(item => [item.ruleId, item.reason]));
  const resultById = new Map(results.map(item => [item.id, item]));
  const assessments = [];
  const changes = design.changes.flatMap(change => ['redirect', 'remove'].includes(change.kind) && change.refIds.length
    ? change.refIds.map(refId => ({ ...change, refIds: [refId], reviewedRefId: refId }))
    : [change]);
  for (const rule of catalog.rules ?? []) {
    if (rule.check?.kind !== 'forbid-import') continue;
    const ruleEvidenceCurrent = !rule.stale &&
      (!rule.evaluation?.evaluatedRevision || rule.evaluation.evaluatedRevision === catalog.snapshotRevision);
    const targetRule = { ...rule, include: rule.check.targets, exclude: [] };
    const findings = (rule.evaluation?.findings ?? []).filter(finding => finding.status === 'violation-found');
    for (const change of changes) {
      const selected = selectedBaseline(change, design).map(item => item.reference).filter(Boolean);
      const effectiveTypes = change.type ? [change.type] : selected.map(reference => reference.type);
      const importCertainty = effectiveTypes.includes('import')
        ? 'uncertain'
        : effectiveTypes.includes('runtime-import') ? 'runtime' : 'not-runtime';
      if (change.kind === 'remove') {
        const runtime = selected.filter(reference => RUNTIME_TYPES.has(reference.type));
        const applicable = runtime.some(reference => {
          const source = resolveNode(design, nodes, reference.sourceId, reconciliation);
          const target = resolveNode(design, nodes, reference.targetId, reconciliation);
          return source.status === 'matched' && target.status === 'matched' &&
            rulePathStatus(snapshot, rule, endpointPaths(source.node, nodes)) === 'applies' &&
            rulePathStatus(snapshot, targetRule, endpointPaths(target.node, nodes)) === 'applies';
        });
        if (applicable) {
          const currentId = reconciliation.refs?.[change.reviewedRefId]?.id;
          const affected = findings.filter(finding =>
            finding.edgeId === dependencySourceReferenceId(currentId));
          assessments.push({
            ruleId: rule.id,
            changeId: change.id, refId: change.reviewedRefId,
            status: !ruleEvidenceCurrent || importCertainty === 'uncertain'
              ? REVIEW
              : affected.length ? 'current-violation' : resultById.get(change.id)?.status === IMPLEMENTED ? 'addressed' : REVIEW,
            ...(!ruleEvidenceCurrent ? { reason: 'The last valid Poteto rule or its evaluation is stale.' } : {}),
            ...(importCertainty === 'uncertain' ? { reason: 'The dependency may be type-only; runtime import status requires review.' } : {}),
            findingIds: affected.map(finding => finding.edgeId).filter(Boolean),
            exception: exceptions.get(rule.id) ?? null,
          });
        }
        continue;
      }
      if (!['add', 'redirect'].includes(change.kind) || importCertainty === 'not-runtime') continue;
      const original = selected[0] ?? {};
      if (change.kind === 'redirect' && selected.length) {
        const oldSource = resolveNode(design, nodes, original.sourceId, reconciliation);
        const oldTarget = resolveNode(design, nodes, original.targetId, reconciliation);
        if (oldSource.status === 'matched' && oldTarget.status === 'matched' &&
            rulePathStatus(snapshot, rule, endpointPaths(oldSource.node, nodes)) === 'applies' &&
            rulePathStatus(snapshot, targetRule, endpointPaths(oldTarget.node, nodes)) === 'applies') {
          const verification = resultById.get(change.id);
          const detail = verification?.details?.find(item => item.refId === original.id);
          const confirmed = findings.some(finding => detail?.originalIds?.some(id =>
            dependencySourceReferenceId(id) === finding.edgeId));
          assessments.push({
            ruleId: rule.id, changeId: change.id, refId: original.id, phase: 'removed-route',
            status: !ruleEvidenceCurrent || importCertainty === 'uncertain'
              ? REVIEW
              : confirmed ? 'current-violation' : verification?.status === IMPLEMENTED ? 'addressed' : REVIEW,
            ...(!ruleEvidenceCurrent ? { reason: 'The last valid Poteto rule or its evaluation is stale.' } : {}),
            ...(importCertainty === 'uncertain' ? { reason: 'The dependency may be type-only; runtime import status requires review.' } : {}),
            exception: exceptions.get(rule.id) ?? null,
          });
        }
      }
      const sourceId = endpointValue(change, 'sourceId', original.sourceId);
      const targetId = endpointValue(change, 'targetId', original.targetId);
      const source = resolveNode(design, nodes, sourceId, reconciliation);
      const target = resolveNode(design, nodes, targetId, reconciliation);
      const plannedPath = id => design.modules.find(module => module.id === id)?.path;
      const sourcePaths = source.status === 'matched' ? endpointPaths(source.node, nodes) : [plannedPath(sourceId)].filter(Boolean);
      const targetPaths = target.status === 'matched' ? endpointPaths(target.node, nodes) : [plannedPath(targetId)].filter(Boolean);
      if (!sourcePaths.length || !targetPaths.length) {
        assessments.push({ ruleId: rule.id, changeId: change.id, status: 'requires-review',
          reason: 'Rule scope cannot be resolved until both endpoints are matched.',
          exception: exceptions.get(rule.id) ?? null });
        continue;
      }
      const sourceStatus = rulePathStatus(snapshot, rule, sourcePaths);
      const targetStatus = rulePathStatus(snapshot, targetRule, targetPaths);
      let status = 'not-applicable';
      if (sourceStatus === 'uncertain' || targetStatus === 'uncertain') status = 'requires-review';
      else if (sourceStatus === 'applies' && targetStatus === 'applies') {
        const result = resultById.get(change.id);
        const evidenceIds = result?.evidence?.referenceIds ??
          result?.details?.find(detail => detail.refId === change.reviewedRefId)?.expectedIds ?? [];
        if (!ruleEvidenceCurrent || importCertainty === 'uncertain') status = REVIEW;
        else status = findings.some(finding => evidenceIds.some(id =>
          dependencySourceReferenceId(id) === finding.edgeId))
            ? 'current-violation'
            : 'potential-violation';
      }
      assessments.push({
        ruleId: rule.id, changeId: change.id, refId: change.reviewedRefId, phase: 'desired-route', status, sourceStatus, targetStatus,
        ...(!ruleEvidenceCurrent && status === REVIEW ? { reason: 'The last valid Poteto rule or its evaluation is stale.' } : {}),
        ...(importCertainty === 'uncertain' && status === REVIEW ? { reason: 'The proposed dependency may be type-only; runtime import status requires review.' } : {}),
        exception: exceptions.get(rule.id) ?? null,
      });
    }
  }
  return assessments;
}

function plannedRuleScopes(design, catalog, nodes) {
  const snapshot = catalogSnapshot(catalog, nodes);
  const priority = new Map([['applies', 4], ['uncertain', 3], ['excluded', 2], ['not-applicable', 1]]);
  return (design.modules ?? []).flatMap(module => {
    if (!module.path) return [];
    const filePath = /\.[^/]+$/.test(module.path);
    const paths = filePath ? [module.path] : [module.path.replace(/\/$/, '') + '/index.ts'];
    return (catalog.rules ?? []).filter(rule => Array.isArray(rule.include) && Array.isArray(rule.exclude)).map(rule => {
      const outcomes = paths.map(path => ({ ...ruleScopeForPath(snapshot, rule, path), probePath: path }));
      const outcome = outcomes.sort((left, right) =>
        (priority.get(right.status) ?? 0) - (priority.get(left.status) ?? 0))[0];
      return {
        moduleId: module.id,
        path: module.path,
        ruleId: rule.id,
        status: outcome.status,
        reason: outcome.reason,
        probePath: outcome.probePath,
        scopeKind: outcome.probePath === module.path ? 'exact-path' : 'prospective-file',
        matchedBy: outcome.matchedBy ?? [],
        excludedBy: outcome.excludedBy ?? [],
      };
    }).filter(item => item.status !== 'not-applicable');
  });
}

function designWarnings(design, catalog) {
  const warnings = [];
  const owners = new Map();
  for (const change of design.changes ?? []) {
    for (const refId of change.refIds ?? []) {
      const prior = owners.get(refId);
      if (prior && (prior.kind !== change.kind || ['remove', 'redirect'].includes(change.kind)))
        warnings.push(`Reference ${refId} has potentially contradictory changes ${prior.id} and ${change.id}.`);
      owners.set(refId, change);
    }
  }
  const absorbed = new Map((design.changes ?? []).filter(change => change.kind === 'combine-modules')
    .flatMap(change => (change.moduleIds ?? []).filter(id => id !== change.targetId)
      .map(id => [id, change.targetId])));
  for (const change of design.changes ?? []) {
    if (change.kind === 'combine-modules') continue;
    for (const [side, id] of [['source', change.sourceId], ['target', change.targetId], ['module', change.nodeId]]) {
      if (absorbed.has(id)) warnings.push(
        `Change ${change.id} still uses absorbed ${side} ${id}. Refine it to the combined destination ${absorbed.get(id)}.`);
    }
  }
  const proposedRoutes = (design.changes ?? []).filter(change => ['add', 'redirect'].includes(change.kind))
    .flatMap(change => {
      const originals = change.kind === 'redirect' ? change.refIds.map(id => design.baseline.refs[id]) : [{}];
      return originals.filter(Boolean).map(ref => ({ ...change,
        sourceId: endpointValue(change, 'sourceId', ref.sourceId),
        targetId: endpointValue(change, 'targetId', ref.targetId),
        type: change.type ?? ref.type,
      }));
    }).filter(change => change.sourceId && change.targetId);
  const routeKeys = new Map();
  for (const change of proposedRoutes) {
    const key = `${change.sourceId}\0${change.targetId}\0${change.type ?? ''}\0${change.operation ?? ''}`;
    if (routeKeys.has(key) && routeKeys.get(key) !== change.id) warnings.push(`Changes ${routeKeys.get(key)} and ${change.id} propose the same route.`);
    else routeKeys.set(key, change.id);
  }
  const changedRefIds = new Set(
    (design.changes ?? []).filter(change => ['remove', 'redirect'].includes(change.kind))
      .flatMap(change => change.refIds ?? [])
  );
  const bound = id => design.bindings?.[id] ?? id;
  const routes = (catalog.refs ?? [])
    .filter(ref => ref.targetId && !changedRefIds.has(ref.id) && !['type-import','stylesheet'].includes(ref.type))
    .map(ref => [ref.sourceId, ref.targetId]);
  const intended = proposedRoutes.filter(change => !['type-import','stylesheet'].includes(change.type)).map(change => ({
    id: change.id, source: bound(change.sourceId), target: bound(change.targetId),
  }));
  routes.push(...intended.map(route => [route.source, route.target]));
  const adjacency = new Map();
  for (const [source, target] of routes) {
    const targets = adjacency.get(source) ?? new Set();
    targets.add(target);
    adjacency.set(source, targets);
  }
  const reaches = (start, goal) => {
    const pending = [start];
    const seen = new Set();
    while (pending.length) {
      const node = pending.pop();
      if (node === goal) return true;
      if (seen.has(node)) continue;
      seen.add(node);
      pending.push(...(adjacency.get(node) ?? []));
    }
    return false;
  };
  for (const route of intended) {
    const targets = adjacency.get(route.source);
    targets?.delete(route.target);
    if (reaches(route.target, route.source))
      warnings.push(`Change ${route.id} would introduce or complete a dependency cycle.`);
    targets?.add(route.target);
  }
  if (design?.baseline?.snapshotRevision !== catalog?.snapshotRevision)
    warnings.push('The repository has changed since the design baseline; results use the current snapshot.');
  if (design?.status !== 'draft') {
    for (const issue of designReadinessIssues(design)) warnings.push(`Readiness: ${issue}`);
  }
  return warnings;
}

function selectedBaseline(change, design) {
  return (change.refIds ?? []).map(id => ({
    // Keep the original ID as the reconciliation key while using an explicitly
    // approved current signature for identity and redirect verification.
    id,
    reference: design.referenceApprovals?.[id] ?? design.baseline?.refs?.[id] ?? null,
  }));
}

function desiredReference(change, baseline = {}) {
  return {
    ...baseline,
    type: change.type ?? baseline.type ?? 'unknown',
    operation: change.operation ?? baseline.operation,
    specifier: change.specifier ?? baseline.specifier,
    bindings: change.bindings ?? baseline.bindings,
  };
}

function verifyAdd(change, design, nodes, refs, reconciliation) {
  if (!change.sourceId || !change.targetId || !change.type || change.type === 'unknown')
    return result(change, REVIEW, 'Choose the endpoints and relationship type before verifying this design intention.');
  if (SEMANTIC_TYPES.has(change.type) && !change.operation)
    return result(change, REVIEW,
      'Name the API endpoint, function, event, or data operation before Cthru can identify this proposed relationship reliably.');
  const source = resolveNode(design, nodes, change.sourceId, reconciliation);
  const target = resolveNode(design, nodes, change.targetId, reconciliation);
  if (source.status !== 'matched' || target.status !== 'matched') {
    const unresolved = [source, target].filter(item => item.status !== 'matched');
    return result(
      change,
      unresolved.some(item => item.status === 'ambiguous') ? REVIEW : OUTSTANDING,
      'The proposed dependency endpoints are not both matched in the current repository.',
      { nodes: { source, target } }
    );
  }
  const desired = desiredReference(change, { sourceId: source.id, targetId: target.id });
  const matches = referenceMatches(desired, refs, { sourceId: source.id, targetId: target.id })
    .filter(usableReference);
  if (matches.length === 1) {
    const method = SEMANTIC_TYPES.has(desired.type) ? 'agent' : 'deterministic';
    if (requestedContract(change).length && !contractMatches(change, matches[0]))
      return result(change, PARTIAL, 'The relationship exists, but its requested purpose or contract details are not fully supported by current evidence.', {
        method,
        assessmentEligible: true,
        evidence: { referenceIds: [matches[0].id], nodeIds: [source.id, target.id] },
      });
    return result(change, IMPLEMENTED, 'One current dependency matches the proposed endpoints and identifying details.', {
      method,
      evidence: { referenceIds: [matches[0].id], nodeIds: [source.id, target.id] },
    });
  }
  if (matches.length > 1)
    return result(change, REVIEW, 'Several current dependencies match this proposal; record an operation, binding, or explicit reference.', {
      evidence: { referenceIds: matches.map(item => item.id), nodeIds: [source.id, target.id] },
    });
  return result(change, OUTSTANDING, 'No current dependency matches the proposed endpoints and identifying details.', {
    evidence: { referenceIds: [], nodeIds: [source.id, target.id] },
  });
}

function verifyRemove(change, design, catalog, nodes, refs, reconciliation) {
  const selected = selectedBaseline(change, design);
  if (!selected.length) return result(change, REVIEW, 'Choose the underlying dependency references that should be removed.');
  const unknown = selected.filter(item => !item.reference);
  if (unknown.length)
    return result(change, REVIEW, 'The design lacks baseline details for selected dependency references.', {
      evidence: { referenceIds: unknown.map(item => item.id) },
    });
  const uncertain = selected.filter(item =>
    ['requires-review', 'conflicting'].includes(reconciliation?.refs?.[item.id]?.status)
  );
  if (uncertain.length)
    return result(change, REVIEW, 'One or more selected baseline dependencies reconcile ambiguously or conflict with a reused identity.', {
      evidence: { referenceIds: uncertain.map(item => item.id) },
    });
  const remaining = selected.flatMap(item =>
    referenceMatches(item.reference, refs, null, reconciliation).filter(usableReference));
  if (!remaining.length) {
    const semantic = selected.some(item => SEMANTIC_TYPES.has(item.reference.type));
    const incomplete = selected.some(item => {
      const resolved = resolveNode(design, nodes, item.reference.sourceId, reconciliation);
      return resolved.status !== 'matched' || !sourceComplete(catalog, nodes, resolved.id);
    });
    if (semantic && !incomplete)
      return result(change, UNVERIFIABLE, 'The interpreted relationship is absent, but absence requires a current design-specific agent assessment.', {
        method: 'agent',
        assessmentEligible: true,
      });
    if (incomplete)
      return result(change, UNVERIFIABLE, 'The selected dependency is absent from an incomplete structural source scope.', {
        method: 'deterministic',
      });
  }
  return remaining.length
    ? result(change, OUTSTANDING, 'One or more selected baseline dependencies still exist.', {
      evidence: { referenceIds: [...new Set(remaining.map(item => item.id))] },
    })
    : result(change, IMPLEMENTED, 'Every selected baseline dependency is absent from the complete current source scope.', {
      method: 'deterministic',
      evidence: { baselineReferenceIds: selected.map(item => item.id) },
    });
}

function companionReferences(change, design, refs, reconciliation) {
  const selectedIds = new Set(change.refIds ?? []);
  const changedElsewhere = new Set(
    (design.changes ?? [])
      .filter(candidate => candidate.id !== change.id && ['redirect', 'remove'].includes(candidate.kind))
      .flatMap(candidate => candidate.refIds ?? [])
  );
  const selected = [...selectedIds].map(id => design.baseline?.refs?.[id]).filter(Boolean);
  const pairs = new Set(selected.map(ref => `${ref.sourceId}\0${ref.targetId}`));
  return Object.values(design.baseline?.refs ?? {})
    .filter(ref => !selectedIds.has(ref.id) && !changedElsewhere.has(ref.id) &&
      pairs.has(`${ref.sourceId}\0${ref.targetId}`))
    .map(reference => {
      const matches = referenceMatches(reference, refs, null, reconciliation);
      return {
        reference,
        uncertain: ['requires-review', 'conflicting'].includes(reconciliation?.refs?.[reference.id]?.status) ||
          matches.some(match => !usableReference(match)),
        present: matches.some(usableReference),
      };
    });
}

function verifyRedirect(change, design, catalog, nodes, refs, reconciliation) {
  const selected = selectedBaseline(change, design);
  if (!selected.length) return result(change, REVIEW, 'Choose the underlying dependency references that should be redirected.');
  if (selected.some(item => !item.reference))
    return result(change, REVIEW, 'The design lacks baseline details for selected dependency references.');
  if (selected.some(item => ['requires-review', 'conflicting'].includes(reconciliation?.refs?.[item.id]?.status)))
    return result(change, REVIEW, 'A selected baseline dependency reconciles ambiguously or conflicts with a reused identity.');
  const details = selected.map(item => {
    const source = resolveNode(design, nodes, endpointValue(change, 'sourceId', item.reference.sourceId), reconciliation);
    const target = resolveNode(design, nodes, endpointValue(change, 'targetId', item.reference.targetId), reconciliation);
    const originalIds = referenceMatches(item.reference, refs, null, reconciliation)
      .filter(usableReference).map(ref => ref.id);
    if (source.status !== 'matched' || target.status !== 'matched')
      return { refId: item.id, source, target, originalIds, incomplete: true };
    const desired = desiredReference(change, {
      ...item.reference,
      // A redirect commonly changes the import specifier. Only constrain it when
      // the design explicitly chose the replacement specifier.
      specifier: change.specifier,
    });
    const expected = referenceMatches(desired, refs, { sourceId: source.id, targetId: target.id }).filter(usableReference);
    const expectedIds = expected.map(ref => ref.id);
    return {
      refId: item.id, source, target, originalIds, expectedIds,
      implemented: expectedIds.length === 1 && originalIds.length === 0 &&
        (!requestedContract(change).length || contractMatches(change, expected[0])),
      contractIncomplete: expectedIds.length === 1 && requestedContract(change).length &&
        !contractMatches(change, expected[0]),
      ambiguous: expectedIds.length > 1,
      duplicated: expectedIds.length > 0 && originalIds.length > 0,
    };
  });
  const companions = companionReferences(change, design, refs, reconciliation);
  const uncertainCompanions = companions.filter(item => item.uncertain);
  if (uncertainCompanions.length)
    return result(change, REVIEW, 'An unaffected parallel dependency cannot be identified reliably in the current repository.', {
      details,
      evidence: { referenceIds: uncertainCompanions.map(item => item.reference.id) },
    });
  const removedCompanions = companions.filter(item => !item.present);
  if (removedCompanions.length)
    return result(change, CONFLICTING, 'An unaffected parallel dependency is missing.', {
      details,
      evidence: { missingPreservedReferenceIds: removedCompanions.map(item => item.reference.id) },
    });
  if (details.some(item => item.incomplete)) {
    const ambiguous = details.some(item => item.source?.status === 'ambiguous' || item.target?.status === 'ambiguous');
    return result(change, ambiguous ? REVIEW : OUTSTANDING, 'The redirect destination is incomplete or does not match a current module.', { details });
  }
  if (details.some(item => item.ambiguous))
    return result(change, REVIEW, 'Several current dependencies could satisfy the redirect.', { details });
  if (details.some(item => item.duplicated))
    return result(change, CONFLICTING, 'The redirected dependency exists, but its original route also remains.', { details });
  if (details.some(item => item.contractIncomplete))
    return result(change, PARTIAL, 'The redirected relationship exists, but its requested purpose or contract details are not fully supported.', {
      method: SEMANTIC_TYPES.has(change.type ?? selected[0]?.reference?.type) ? 'agent' : 'deterministic',
      assessmentEligible: true,
      details,
    });
  const semantic = selected.some(item => SEMANTIC_TYPES.has(item.reference.type));
  const incompleteSource = selected.some(item => {
    const source = resolveNode(design, nodes, item.reference.sourceId, reconciliation);
    return source.status !== 'matched' || !sourceComplete(catalog, nodes, source.id);
  });
  const complete = details.filter(item => item.implemented).length;
  if (complete === details.length && (semantic || incompleteSource))
    return result(change, PARTIAL,
      semantic
        ? 'The requested relationship exists, but absence of the prior interpreted route still requires an agent assessment.'
        : 'The requested relationship exists, but the prior route came from an incomplete source scope.',
      { method: semantic ? 'agent' : 'deterministic', assessmentEligible: semantic, details });
  if (complete === details.length)
    return result(change, IMPLEMENTED, 'Every selected dependency follows the requested route and parallel dependencies remain.', {
      method: 'deterministic', details,
    });
  if (complete) return result(change, PARTIAL, 'Some selected dependencies follow the requested route and others remain outstanding.', { details });
  return result(change, OUTSTANDING, 'The selected dependencies have not been redirected to the requested route.', { details });
}

function verifyPreserve(change, design, catalog, nodes, refs, reconciliation) {
  const selected = selectedBaseline(change, design);
  if (!selected.length)
    return result(change, UNVERIFIABLE, 'This preservation requirement has no structural reference to compare.');
  if (selected.some(item => !item.reference))
    return result(change, REVIEW, 'The preservation requirement is missing baseline reference details.');
  const uncertain = selected.filter(item =>
    ['requires-review', 'conflicting'].includes(reconciliation?.refs?.[item.id]?.status)
  );
  if (uncertain.length) {
    const candidates = uncertain.flatMap(item => reconciliation.refs[item.id]?.candidates ?? []);
    const reconciliationDetail = reconciliation?.refs?.[uncertain[0].id]?.detail;
    return result(change, REVIEW,
      `${referenceIdentityLabel(uncertain[0].reference)} could not be identified reliably in the current repository. ${reconciliationDetail ?? 'Review the candidate operation and its source evidence before confirming preservation.'}`,
      { evidence: { referenceIds: [...new Set(candidates)] } });
  }
  const matches = new Map(selected.map(item => [
    item.id,
    referenceMatches(item.reference, refs, null, reconciliation).filter(usableReference),
  ]));
  const missing = selected.filter(item => !matches.get(item.id).length);
  const contractIncomplete = requestedContract(change).length
    ? selected.filter(item => matches.get(item.id).length &&
        !matches.get(item.id).some(reference => contractMatches(change, reference)))
    : [];
  if (!missing.length && contractIncomplete.length)
    return result(change, PARTIAL,
      `The dependency is still present, but its requested ${requestedContract(change).join(', ')} contract is not fully supported by current evidence.`, {
        method: 'agent',
        assessmentEligible: true,
        evidence: { referenceIds: selected.flatMap(item => matches.get(item.id).map(ref => ref.id)) },
      });
  if (!missing.length)
    return result(change, IMPLEMENTED, 'Every selected dependency that must remain is still present.', {
      method: selected.some(item => SEMANTIC_TYPES.has(item.reference.type)) ? 'agent' : 'deterministic',
      evidence: { referenceIds: selected.flatMap(item => matches.get(item.id).map(ref => ref.id)) },
    });
  const semantic = missing.some(item => SEMANTIC_TYPES.has(item.reference.type));
  const incomplete = missing.some(item => {
    const source = resolveNode(design, nodes, item.reference.sourceId, reconciliation);
    return source.status !== 'matched' || !sourceComplete(catalog, nodes, source.id);
  });
  if (semantic || incomplete)
    return result(change, UNVERIFIABLE,
      semantic
        ? 'The interpreted dependency to preserve lacks current evidence and requires a design-specific assessment.'
        : 'The dependency to preserve is absent from an incomplete structural source scope.',
      {
        method: semantic ? 'agent' : 'deterministic',
        assessmentEligible: semantic && !incomplete,
        evidence: { missingReferenceIds: missing.map(item => item.id) },
      });
  return result(change, CONFLICTING, 'A dependency marked for preservation is missing or changed incompatibly.', {
    method: 'deterministic',
    evidence: { missingReferenceIds: missing.map(item => item.id) },
  });
}

function verifyResponsibility(change, design, nodes, reconciliation) {
  const node = resolveNode(design, nodes, change.nodeId ?? change.sourceId ?? change.targetId, reconciliation);
  if (node.status !== 'matched')
    return result(change, OUTSTANDING, 'The module whose responsibility should change is not matched.', { node });
  const expected = change.description ?? change.responsibility;
  if (!node.node.roleStale && node.node.responsibility &&
      normalized(node.node.responsibility) === normalized(expected))
    return result(change, IMPLEMENTED, 'The current source-backed responsibility matches the requested text.', {
      method: 'agent',
      evidence: { nodeIds: [node.id], citations: node.node.responsibilityEvidence ?? [] },
    });
  return result(change, UNVERIFIABLE, 'The module exists, but responsibility requires a current source-backed agent assessment.', {
    assessmentEligible: true,
    evidence: { nodeIds: [node.id] },
  });
}

function verifyRetiredModule(change, design, catalog, nodes, reconciliation) {
  if (!change.nodeId)
    return result(change, OUTSTANDING, 'Choose the observed module that should stop existing as an independent boundary.');
  const node = resolveNode(design, nodes, change.nodeId, reconciliation);
  if (node.status === 'matched')
    return result(change, OUTSTANDING, 'The module still exists as an independent architectural boundary.', {
      method: 'deterministic', evidence: { nodeIds: [node.id] },
    });
  if (node.status === 'ambiguous')
    return result(change, REVIEW, 'The retired module has ambiguous current matches.', { node });
  if (design.baseline?.nodes?.[change.nodeId]?.kind === 'group')
    return result(change, UNVERIFIABLE,
      'The semantic group is absent, but retracting an interpretation does not prove its responsibilities were eliminated.', {
        method: 'agent', assessmentEligible: true, evidence: { missingNodeIds: [change.nodeId] },
      });
  if (!sourceComplete(catalog, nodes, change.nodeId))
    return result(change, REVIEW, 'The module is absent from the current map, but scan coverage is incomplete.', { node });
  return result(change, IMPLEMENTED, 'The captured module is absent from a complete current structural scope.', {
    method: 'deterministic', evidence: { missingNodeIds: [change.nodeId] },
  });
}

function verifyCombinedModules(change, design, catalog, nodes, reconciliation) {
  if (!change.targetId || (change.moduleIds?.length ?? 0) < 2)
    return result(change, OUTSTANDING, 'Choose at least two input modules and the module that should own their combined boundary.');
  const target = resolveNode(design, nodes, change.targetId, reconciliation);
  if (target.status !== 'matched')
    return result(change, target.status === 'ambiguous' ? REVIEW : OUTSTANDING,
      'The destination for the combined module is not matched in the current repository.', { target });
  const sources = change.moduleIds.filter(id => id !== change.targetId).map(id => ({
    requestedId: id,
    match: resolveNode(design, nodes, id, reconciliation),
  }));
  const ambiguous = sources.filter(item => item.match.status === 'ambiguous');
  if (ambiguous.length)
    return result(change, REVIEW, 'One or more input module boundaries have ambiguous current matches.', {
      target, sources: ambiguous,
    });
  const independent = sources.filter(item => item.match.status === 'matched' && item.match.id !== target.id);
  if (independent.length)
    return result(change, OUTSTANDING, 'One or more input modules still exist as independent boundaries.', {
      method: 'deterministic', target,
      evidence: { nodeIds: [target.id, ...independent.map(item => item.match.id)] },
    });
  const uncertain = sources.filter(item => item.match.status !== 'matched' &&
    !sourceComplete(catalog, nodes, item.requestedId));
  if (uncertain.length)
    return result(change, REVIEW, 'Some input modules are absent, but scan coverage is incomplete.', {
      target, sources: uncertain,
    });
  return result(change, PARTIAL,
    'The destination exists and the absorbed boundaries are gone, but responsibility and behavior transfer need current source-backed assessment.', {
      method: 'agent', assessmentEligible: true,
      evidence: { nodeIds: [target.id], missingNodeIds: sources.map(item => item.requestedId) },
    });
}

function verifyModule(module, design, nodes, reconciliation) {
  const node = resolveNode(design, nodes, module.id, reconciliation);
  if (node.status !== 'matched')
    return { id: module.id, kind: 'module', status: node.status === 'ambiguous' ? REVIEW : OUTSTANDING,
      reason: 'The proposed module is not conservatively matched in the current repository.', node };
  if (module.parentId) {
    const parent = resolveNode(design, nodes, module.parentId, reconciliation);
    if (parent.status !== 'matched')
      return { id: module.id, kind: 'module', status: PARTIAL,
        reason: 'The module exists, but its requested parent area is not matched in the current repository.',
        node, parent };
    if (!PARENT_KINDS.has(parent.node.kind) || node.id === parent.id)
      return { id: module.id, kind: 'module', status: REVIEW,
        reason: 'The requested parent must identify a distinct repository, application, package, directory, or feature area.',
        node, parent };
    const withinParent = (() => {
      for (let current = node.node; current?.parentId && nodes.has(current.parentId); current = nodes.get(current.parentId)) {
        if (current.parentId === parent.id) return true;
      }
      if (node.node.path && parent.node.path &&
          (node.node.path === parent.node.path || node.node.path.startsWith(parent.node.path + '/'))) return true;
      const children = node.node.fileIds ?? (node.node.fileId ? [node.node.fileId] : []);
      const members = new Set(parent.node.fileIds ?? (parent.node.fileId ? [parent.node.fileId] : []));
      return children.length > 0 && children.every(id => members.has(id));
    })();
    if (!withinParent)
      return { id: module.id, kind: 'module', status: PARTIAL,
        reason: 'The module exists, but it is not contained by the requested parent area.',
        node, parent };
  }
  if (module.responsibility) {
    if (node.node.roleStale || normalized(node.node.responsibility) !== normalized(module.responsibility))
      return { id: module.id, kind: 'module', status: PARTIAL,
        reason: 'The module exists, but its requested responsibility lacks matching current source-backed analysis.',
        method: 'agent', assessmentEligible: true, evidence: { nodeIds: [node.id] } };
  }
  if (module.responsibility) return { id: module.id, kind: 'module', status: IMPLEMENTED,
    reason: 'The proposed location and a current agent responsibility both match.',
    method: 'agent', evidence: { nodeIds: [node.id], citations: node.node.responsibilityEvidence ?? [] } };
  return { id: module.id, kind: 'module', status: IMPLEMENTED,
    reason: 'The proposed module exists at its bound or exact repository-relative path.',
    method: 'deterministic', evidence: { nodeIds: [node.id] } };
}

const citationFiles = new WeakMap();
export function exactCitation(catalog, citation) {
  let files = citationFiles.get(catalog);
  if (!files) {
    files = new Map((catalog.nodes ?? []).filter(node => node.kind === 'file').map(node => [node.id, node]));
    citationFiles.set(catalog, files);
  }
  const file = files.get(citation?.fileId);
  return Boolean(file && Number.isSafeInteger(file.lineCount) &&
    Number.isSafeInteger(citation.startLine) && Number.isSafeInteger(citation.endLine) &&
    citation.startLine >= 1 && citation.endLine >= citation.startLine && citation.endLine <= file.lineCount);
}

function currentAssessments(options, design, catalog, requirementId) {
  return (options.currentAssessments ?? []).filter(assessment =>
    assessment?.kind === 'assessment' &&
    assessment.requirementId === requirementId &&
    assessment.stale !== true &&
    (assessment.assessmentFingerprint || (
      assessment.designRevision === design.revision &&
      assessment.snapshotRevision === catalog.snapshotRevision &&
      (catalog.stateRevision == null || assessment.stateRevision === catalog.stateRevision) &&
      (!options.designFingerprint || assessment.designFingerprint === options.designFingerprint)
    )) &&
    ['supported', 'contradicted', 'inconclusive'].includes(assessment.outcome) &&
    Array.isArray(assessment.evidence) && assessment.evidence.length &&
    assessment.evidence.every(citation => exactCitation(catalog, citation))
  );
}

function applyAssessment(current, options, design, catalog) {
  if (![PARTIAL, UNVERIFIABLE].includes(current.status) || !current.assessmentEligible) return current;
  const matches = currentAssessments(options, design, catalog, current.id);
  const conclusions = new Set(matches.map(item => item.outcome));
  if (conclusions.has('supported') && conclusions.has('contradicted')) return {
    ...current, status: REVIEW, method: 'agent',
    reason: 'Current agent assessments disagree. Review their citations before resolving this requirement.',
    assessmentIds: matches.map(item => item.id),
  };
  const assessment = matches.find(item => item.outcome !== 'inconclusive') ?? matches[0];
  if (!assessment || assessment.outcome === 'inconclusive')
    return assessment ? {
      ...current,
      assessment: { id: assessment.id, outcome: assessment.outcome, evidence: assessment.evidence },
    } : current;
  return {
    ...current,
    status: assessment.outcome === 'supported' ? IMPLEMENTED : CONFLICTING,
    method: 'agent',
    reason: assessment.outcome === 'supported'
      ? 'A current source-backed agent assessment supports this requirement. Runtime behavior still depends on recorded execution evidence.'
      : 'A current source-backed agent assessment contradicts this requirement.',
    assessment: { id: assessment.id, outcome: assessment.outcome, evidence: assessment.evidence },
  };
}

function highLevelChangeRequirement(current, change) {
  const fields = HIGH_LEVEL_CHANGE_FIELDS.filter(field => normalized(change[field]));
  if (current.status !== IMPLEMENTED || !fields.length) return current;
  return {
    ...current,
    status: PARTIAL,
    method: 'agent',
    assessmentEligible: true,
    reason: `The structural change matches, but its high-level ${fields.join(' and ')} requirement${fields.length === 1 ? '' : 's'} still need a current source-backed assessment.`,
    structuralStatus: IMPLEMENTED,
  };
}

function intentRequirements(design, options, catalog, incompatible = false) {
  const requirements = [];
  const semantic = (field, reason) => {
    if (!normalized(design.intent?.[field])) return;
    let current = {
      id: `intent:${field}`,
      kind: 'intent',
      intentField: field,
      status: incompatible ? REVIEW : UNVERIFIABLE,
      reason: incompatible
        ? 'Repository compatibility must be resolved before assessing this high-level intent.'
        : reason,
      method: 'agent',
      assessmentEligible: !incompatible,
    };
    if (!incompatible) current = applyAssessment(current, options, design, catalog);
    requirements.push(current);
  };
  semantic('objective', 'The design objective is user intent, not a conclusion established by structural matching; it needs a current source-backed assessment.');
  semantic('constraints', 'High-level constraints are not established by structural matching and need a current source-backed assessment.');
  semantic('preserve', 'High-level preserved behavior is not established by structural matching and needs a current source-backed assessment.');
  if (normalized(design.intent?.questions)) {
    requirements.push({
      id: 'intent:questions', kind: 'intent', intentField: 'questions', status: REVIEW,
      reason: 'The design still records an outstanding architectural question.',
    });
  }
  return requirements;
}

function markRegression(current, design, options, directReconciliation) {
  const sameDesign = !directReconciliation && options.designFingerprint &&
    design.verification?.designFingerprint === options.designFingerprint &&
    (!design.verification?.designRevision || design.verification.designRevision === design.revision);
  const wasImplemented = sameDesign && (design.verification?.implementedIds ?? []).includes(current.id);
  if (!wasImplemented || current.status === IMPLEMENTED) return current;
  if (current.status === REVIEW || current.status === UNVERIFIABLE ||
      (current.status === PARTIAL && current.assessmentEligible))
    return { ...current, needsReassessment: true, previousStatus: IMPLEMENTED };
  return { ...current, regressed: true, previousStatus: IMPLEMENTED };
}

function summary(results) {
  const statuses = [IMPLEMENTED, PARTIAL, OUTSTANDING, CONFLICTING, REVIEW, UNVERIFIABLE];
  const counts = Object.fromEntries(statuses.map(status => [status, results.filter(item => item.status === status).length]));
  return {
    total: results.length,
    ...counts,
    verified: counts[IMPLEMENTED],
    percent: results.length ? Math.round(counts[IMPLEMENTED] / results.length * 100) : 0,
    regressed: results.filter(item => item.regressed).length,
    needsReassessment: results.filter(item => item.needsReassessment).length,
  };
}

/** Compare desired architecture with a fresh observed catalog. */
export function verifyDesign(design, catalog, options = {}) {
  const nodes = mapById(catalog?.nodes);
  const refs = mapById(catalog?.refs);
  const absorbedModuleIds = new Set((design.changes ?? [])
    .filter(change => change.kind === 'combine-modules')
    .flatMap(change => (change.moduleIds ?? []).filter(id => id !== change.targetId)));
  const directReconciliation = options && Object.hasOwn(options, 'compatible') &&
    Object.hasOwn(options, 'nodes') && Object.hasOwn(options, 'refs');
  const reconciliation = directReconciliation ? options : (options.reconciliation ?? reconcileDesign(design, catalog));
  if (!reconciliation.compatible) {
    const incompatible = [
      ...(design.modules ?? []).filter(module => !absorbedModuleIds.has(module.id)).map(module => ({
        id: module.id, kind: 'module', status: REVIEW,
        reason: 'Repository compatibility must be resolved before verifying this proposed module.',
      })),
      ...(design.changes ?? []).map(change => result(change, REVIEW,
        'Repository compatibility must be resolved before verifying this requirement.')),
      ...intentRequirements(design, options, catalog, true),
    ];
    return {
      designId: design?.id,
      designRevision: design?.revision,
      baselineRevision: design?.baseline?.snapshotRevision,
      observedRevision: catalog?.snapshotRevision,
      reconciliation,
      results: incompatible,
      summary: summary(incompatible),
      governance: { rules: [], assessments: [] },
      warnings: [...reconciliation.warnings],
      generatedAt: new Date().toISOString(),
    };
  }
  const activeModules = (design.modules ?? []).filter(module => !absorbedModuleIds.has(module.id));
  const modulesByPath = new Map();
  for (const module of activeModules) {
    if (!module.path) continue;
    const claims = modulesByPath.get(module.path) ?? [];
    claims.push(module.id);
    modulesByPath.set(module.path, claims);
  }
  const ambiguousModulePaths = new Set([...modulesByPath]
    .filter(([, ids]) => ids.length > 1).map(([modulePath]) => modulePath));
  const moduleResults = activeModules.map(module => {
    const current = ambiguousModulePaths.has(module.path)
      ? { id: module.id, kind: 'module', status: REVIEW,
        reason: `Several proposed modules claim the same repository path ${module.path}. Resolve their ownership before verifying either module.` }
      : verifyModule(module, design, nodes, reconciliation);
    return applyAssessment(current, options, design, catalog);
  });
  const changeResults = (design?.changes ?? []).map(change => {
    let current;
    if (change.kind === 'add') current = verifyAdd(change, design, nodes, refs, reconciliation);
    else if (change.kind === 'remove') current = verifyRemove(change, design, catalog, nodes, refs, reconciliation);
    else if (change.kind === 'redirect') current = verifyRedirect(change, design, catalog, nodes, refs, reconciliation);
    else if (change.kind === 'preserve') current = verifyPreserve(change, design, catalog, nodes, refs, reconciliation);
    else if (change.kind === 'responsibility') current = verifyResponsibility(change, design, nodes, reconciliation);
    else if (change.kind === 'retire-module') current = verifyRetiredModule(change, design, catalog, nodes, reconciliation);
    else if (change.kind === 'combine-modules') current = verifyCombinedModules(change, design, catalog, nodes, reconciliation);
    else current = result(change, REVIEW, 'This change kind is not supported by this Cthru version.');
    current = highLevelChangeRequirement(current, change);
    return applyAssessment(current, options, design, catalog);
  });
  const intentResults = intentRequirements(design, options, catalog);
  const results = [...moduleResults, ...changeResults, ...intentResults]
    .map(current => markRegression(current, design, options, directReconciliation));
  const rulesById = new Map((catalog?.rules ?? []).map(rule => [rule.id, rule]));
  const ruleIds = design?.governance?.ruleIds ?? [];
  const missingRules = ruleIds.filter(id => !rulesById.has(id));
  const warnings = [...reconciliation.warnings, ...designWarnings(design, catalog)];
  for (const exception of design.governance?.exceptions ?? []) {
    if (exception.reviewAfter && Date.parse(exception.reviewAfter) < Date.now())
      warnings.push(`The intentional exception for ${exception.ruleId} passed its review date. Review it before relying on the waiver.`);
  }
  if (design?.baseline?.repository?.name && catalog?.repository?.name &&
      normalized(design.baseline.repository.name) !== normalized(catalog.repository.name))
    warnings.push('The design and observed catalog name different repositories.');
  if (missingRules.length) warnings.push(`Referenced Poteto rules are unavailable: ${missingRules.join(', ')}.`);
  for (const id of new Set(ruleIds)) {
    const rule = rulesById.get(id);
    if (!rule) continue;
    const evaluationCurrent = !rule.evaluation ||
      rule.evaluation.evaluatedRevision === catalog.snapshotRevision;
    if (rule.stale || !evaluationCurrent) {
      warnings.push(`Referenced Poteto rule ${id} or its evaluation is stale; treat it as advisory until refreshed.`);
      continue;
    }
    const status = rule.evaluation?.status ?? rule.status ?? 'not-evaluated';
    const findingCount = rule.evaluation?.findingCount ?? rule.evaluation?.findings?.length ??
      rule.findings?.length ?? 0;
    if (status === 'violation-found')
      warnings.push(`Referenced Poteto rule ${id} currently reports ${findingCount} violation finding${findingCount === 1 ? '' : 's'}; review current rule debt separately from proposal-specific assessments.`);
    else if (['unresolved', 'not-evaluated'].includes(status))
      warnings.push(`Referenced Poteto rule ${id} is ${status}; it cannot provide a clean governance result.`);
    if (rule.evaluation?.findingsTruncated)
      warnings.push(`Referenced Poteto rule ${id} has additional findings outside this bounded report.`);
  }
  const assessments = governanceAssessment(design, catalog, nodes, reconciliation, results);
  const plannedScopes = plannedRuleScopes(design, catalog, nodes);
  return {
    designId: design?.id,
    designRevision: design?.revision,
    baselineRevision: design?.baseline?.snapshotRevision,
    observedRevision: catalog?.snapshotRevision,
    reconciliation,
    results,
    summary: summary(results),
    governance: {
      rules: ruleIds.map(id => {
        const rule = rulesById.get(id);
        return rule
          ? { id, title: rule.title, requirement: rule.requirement, stale: Boolean(rule.stale),
            status: rule.stale || (rule.evaluation?.evaluatedRevision &&
              rule.evaluation.evaluatedRevision !== catalog.snapshotRevision)
              ? REVIEW
              : (rule.evaluation?.status ?? rule.status ?? 'available'),
            findings: rule.evaluation?.findings ?? rule.findings ?? [] }
          : { id, status: 'missing', findings: [] };
      }),
      assessments,
      plannedScopes,
    },
    warnings,
    generatedAt: new Date().toISOString(),
  };
}

export const DESIGN_VERIFICATION_STATUSES = Object.freeze([
  IMPLEMENTED, PARTIAL, OUTSTANDING, CONFLICTING, REVIEW, UNVERIFIABLE,
]);
