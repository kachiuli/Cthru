import { createHash } from 'node:crypto';
import { validateDesign, reconcileValidatedDesign, repositoryCompatibility } from '../design/document.js';
import { exactCitation, verifyDesign } from '../design/verify.js';
import { designPrompt } from '../design/prompt.js';
import { acceptanceCheckResults, evidenceVerdict } from '../design/acceptance.js';
import { executionPage } from '../design/verification-presentation.js';
import { verificationRecordApplies } from '../verification-record.js';
import { cliCommand, isWindowsRepository } from '../agent-command.js';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}

export function designFingerprint(doc) {
  const content = ['id','name','baseline','intent','modules','changes','acceptanceChecks','governance','bindings','lineage']
    .map(key => doc[key]);
  // Normalizing an older v1 design adds an empty approvals map. Keep its
  // historical fingerprint stable until a user explicitly approves a record.
  if (Object.keys(doc.referenceApprovals ?? {}).length) content.push(doc.referenceApprovals);
  return 'sha256:' + createHash('sha256').update(JSON.stringify(canonical(content))).digest('hex');
}

function designRequirement(doc, id) {
  if (id?.startsWith('intent:')) {
    const field = id.slice('intent:'.length);
    return { id, value: doc.intent?.[field] ?? null };
  }
  const module = doc.modules?.find(item => item.id === id);
  if (module) return module;
  const change = doc.changes?.find(item => item.id === id);
  if (!change) return { id, missing: true };
  if (change.kind === 'combine-modules') {
    const definitions = [...(change.moduleIds ?? []), change.targetId].filter(Boolean).map(moduleId =>
      doc.modules?.find(item => item.id === moduleId) ?? doc.baseline?.nodes?.[moduleId] ?? { id: moduleId, missing: true });
    return { ...change, moduleDefinitions: definitions };
  }
  if (change.kind === 'retire-module')
    return { ...change, moduleDefinition: doc.modules?.find(item => item.id === change.nodeId) ??
      doc.baseline?.nodes?.[change.nodeId] ?? { id: change.nodeId, missing: true } };
  return change;
}

/** Fingerprint one requirement without invalidating unrelated design decisions. */
export function designRequirementFingerprint(doc, id) {
  const requirement = designRequirement(doc, id);
  const selectedReferences = (requirement.refIds ?? []).map(refId => ({
    id: refId,
    baseline: doc.baseline?.refs?.[refId] ?? null,
    approval: doc.referenceApprovals?.[refId] ?? null,
  }));
  return 'sha256:' + createHash('sha256').update(JSON.stringify(canonical({
    requirement,
    ...(selectedReferences.length ? { selectedReferences } : {}),
  }))).digest('hex');
}

const intentTitles = {
  objective: 'Architectural objective',
  reasoning: 'Architectural reasoning',
  constraints: 'Architectural constraints',
  preserve: 'Behavior to preserve',
  questions: 'Outstanding design decisions',
  scope: 'Design scope',
  notes: 'Design notes',
};

function requirementTitle(design, catalog, result) {
  if (result.kind === 'intent') return intentTitles[result.intentField] ?? 'Design intent';
  const module = design.modules.find(item => item.id === result.id);
  if (module) return module.name;
  const change = design.changes.find(item => item.id === result.id);
  if (!change) return result.id;
  const nodes = new Map([
    ...Object.values(design.baseline.nodes ?? {}),
    ...(catalog.nodes ?? []),
    ...design.modules,
  ].map(item => [item.id, item]));
  const label = id => {
    const item = nodes.get(id);
    return item?.name || item?.path || id || 'an unresolved endpoint';
  };
  const selected = (change.refIds ?? []).map(id => design.baseline.refs?.[id]).filter(Boolean);
  const identifying = change.operation || change.description ||
    selected.map(ref => ref.operation || ref.bindings?.map(binding =>
      typeof binding === 'string' ? binding : binding.imported || binding.name).filter(Boolean).join(', '))
      .filter(Boolean).join(', ');
  if (change.kind === 'responsibility') return `Responsibility of ${label(change.nodeId)}`;
  if (change.kind === 'retire-module') return `Retire ${label(change.nodeId)}`;
  if (change.kind === 'combine-modules')
    return `Combine ${(change.moduleIds ?? []).map(label).join(' + ') || 'undecided modules'} into ${label(change.targetId)}`;
  if (change.kind === 'preserve') return `Preserve ${identifying || 'the selected dependency behavior'}`;
  const route = change.sourceId || change.targetId
    ? `${label(change.sourceId ?? selected[0]?.sourceId)} → ${label(change.targetId ?? selected[0]?.targetId)}`
    : selected.length ? `${label(selected[0].sourceId)} → ${label(selected[0].targetId)}` : '';
  const action = { add: 'Add', remove: 'Remove', redirect: 'Redirect' }[change.kind] ?? 'Change';
  return [action, identifying, route && `(${route})`].filter(Boolean).join(' ');
}

function explainResults(design, catalog, results) {
  return results.map(result => ({
    ...result,
    title: requirementTitle(design, catalog, result),
    ...(result.assessment?.evidence?.length ? {
      evidence: { ...(result.evidence ?? {}), citations: result.assessment.evidence },
    } : {}),
  }));
}

const assessmentCatalogCache = new WeakMap();
const compareDependencies = (left, right) =>
  JSON.stringify(canonical(left)).localeCompare(JSON.stringify(canonical(right)));

function assessmentCatalogContext(catalog) {
  if (catalog && typeof catalog === 'object' && assessmentCatalogCache.has(catalog))
    return assessmentCatalogCache.get(catalog);
  const files = new Map((catalog.nodes ?? []).filter(node => node.kind === 'file').map(node => [node.id, node]));
  const fileIdsByPath = new Map([...files.values()].map(node => [node.path, node.id]));
  const sourceFiles = new Map();
  for (const node of catalog.nodes ?? []) {
    if (node.kind === 'file') sourceFiles.set(node.id, node.id);
    else if (node.fileId) sourceFiles.set(node.id, node.fileId);
    else if (node.filePath && fileIdsByPath.has(node.filePath)) sourceFiles.set(node.id, fileIdsByPath.get(node.filePath));
  }
  const outgoing = new Map();
  for (const ref of catalog.refs ?? []) {
    if (ref.basis !== 'extracted' || ref.aggregateOnly) continue;
    const fileId = sourceFiles.get(ref.sourceId);
    if (!fileId) continue;
    const dependency = {
      id: ref.id,
      sourceId: ref.sourceId,
      targetId: ref.targetId ?? null,
      type: ref.type ?? null,
      kind: ref.kind ?? null,
      specifier: ref.specifier ?? null,
      bindings: ref.bindings ?? [],
      resolution: ref.resolution ?? null,
      moduleLoad: ref.moduleLoad ?? null,
    };
    const entries = outgoing.get(fileId) ?? [];
    entries.push(dependency);
    outgoing.set(fileId, entries);
  }
  for (const entries of outgoing.values()) entries.sort(compareDependencies);
  const context = {
    files,
    rules: new Map((catalog.rules ?? []).map(rule => [rule.id, rule])),
    outgoing,
  };
  if (catalog && typeof catalog === 'object') assessmentCatalogCache.set(catalog, context);
  return context;
}

/** Fingerprint only the requirement, cited source files, their resolved dependencies and linked governance. */
export function assessmentContextFingerprint(doc, result, catalog, legacyBindings = false) {
  if (result?.kind !== 'assessment' || !result.requirementId || !result.evidence?.length) return null;
  const { files, rules, outgoing } = assessmentCatalogContext(catalog);
  const citations = result.evidence.map(citation => ({
    fileId: citation.fileId,
    startLine: citation.startLine,
    endLine: citation.endLine,
    hash: files.get(citation.fileId)?.hash ?? null,
    outgoingDependencies: outgoing.get(citation.fileId) ?? [],
  }));
  if (legacyBindings) {
    // v12 stored only local names. An exact source hash and simple unaliased
    // value bindings let us reproduce that fingerprint without guessing an API.
    for (const citation of citations) {
      if (!citation.hash) return null;
      for (const ref of citation.outgoingDependencies) {
        if (ref.bindings.some(b => typeof b !== 'string' &&
          (b.typeOnly || !b.name || b.imported && b.imported !== b.name))) return null;
      }
      citation.outgoingDependencies = citation.outgoingDependencies.map(ref => ({
        ...ref, bindings: ref.bindings.map(b => typeof b === 'string' ? b : b.name),
      })).sort(compareDependencies);
    }
  }
  const requirement = designRequirement(doc, result.requirementId);
  const approvals = (requirement.refIds ?? []).map(id => doc.referenceApprovals?.[id]).filter(Boolean);
  // Older saved assessments implicitly depended on every design-linked rule.
  // New assessments carry an explicit (possibly empty) list, so an unrelated
  // rule edit does not invalidate otherwise current source evidence.
  const governedRuleIds = Array.isArray(result.ruleIds) ? result.ruleIds : (doc.governance?.ruleIds ?? []);
  const governance = governedRuleIds.map(id => ({
    id,
    fingerprint: rules.get(id)?.fingerprint ?? null,
  }));
  return 'sha256:' + createHash('sha256').update(JSON.stringify(canonical({
    requirement, citations, governance, ...(approvals.length && { approvals }),
  }))).digest('hex');
}

function hasExactCurrentCitations(result, catalog) {
  if (result.kind !== 'assessment') return true;
  if (!Array.isArray(result.evidence) || !result.evidence.length) return false;
  return result.evidence.every(citation => exactCitation(catalog, citation));
}

export function designAction(input, catalog, purpose = null, filename = '', options = {}) {
  const design = validateDesign(input);
  const fingerprint = designFingerprint(design);
  const reconciliation = reconcileValidatedDesign(design, catalog, {
    confirmRepository: options.confirmRepository === true,
  });
  const stale = result => result.kind === 'assessment' && result.assessmentFingerprint
    ? (result.assessmentFingerprint !== assessmentContextFingerprint(design, result, catalog) &&
       result.assessmentFingerprint !== assessmentContextFingerprint(design, result, catalog, true)) ||
      !hasExactCurrentCitations(result, catalog)
    : result.designRevision !== design.revision ||
      result.designFingerprint !== fingerprint || result.snapshotRevision !== catalog.snapshotRevision ||
      Boolean(catalog.stateRevision != null && result.stateRevision !== catalog.stateRevision) ||
      !hasExactCurrentCitations(result, catalog);
  const agentResults = (design.agentResults || []).map(result => ({ ...result, stale: stale(result) }));
  const currentAssessments = agentResults.filter(result => result.kind === 'assessment' && !result.stale && result.evidence?.length);
  const report = verifyDesign(design, catalog, { reconciliation, designFingerprint: fingerprint, currentAssessments });
  report.results = explainResults(design, catalog, report.results).map(result => ({
    ...result,
    requirementFingerprint: designRequirementFingerprint(design, result.id),
  }));
  report.acceptanceChecks = acceptanceCheckResults(
    design,
    catalog,
    new Map(report.results.map(item => [item.id, item.requirementFingerprint]))
  );
  const changedLinkedRules = [];
  report.governance.rules = report.governance.rules.map(current => {
    const rule = (catalog.rules ?? []).find(candidate => candidate.id === current.id);
    const saved = design.governance.ruleFingerprints?.[current.id];
    if (!rule?.fingerprint || saved === rule.fingerprint) return current;
    const linkStatus = saved ? 'changed' : 'untracked';
    changedLinkedRules.push({ id: current.id, linkStatus });
    return {
      ...current,
      evaluationStatus: current.status,
      status: 'requires-review',
      linkStatus,
      reason: saved
        ? 'The linked rule definition or resolved membership changed. Review and accept the current rule before recording verification.'
        : 'This older rule link does not record which rule definition and membership were reviewed. Review and accept the current rule before recording verification.',
    };
  });
  report.evidenceVerdict = evidenceVerdict(report, report.acceptanceChecks);
  const coverage = catalog.coverage;
  if (coverage) {
    const skipped = (coverage.skippedByLimit ?? 0) + (coverage.skippedByError ?? 0);
    const incomplete = skipped || coverage.partialParsedFiles || coverage.inventoryTruncated;
    if (incomplete || coverage.excludedFiles) {
      report.scanNotice = `Limited scan · ${skipped} skipped, ${coverage.partialParsedFiles ?? 0} partial, ${coverage.excludedFiles ?? 0} outside scope` +
        (coverage.inventoryTruncated ? ', inventory truncated' : '') +
        '. Check the intended scope and rescan missing sources before drawing broader conclusions.';
      report.warnings.unshift(report.scanNotice);
      // Keep positive evidence about individual routes, even when unplanned
      // omissions prevent a clean overall verdict.
      if (incomplete && report.evidenceVerdict.status === 'verified') report.evidenceVerdict.status = 'requires-review';
    }
  }
  if (catalog.retainedMap) {
    report.warnings.push('Comparison uses the last valid map. Repair .poteto/project.yaml and rescan before verifying this checkout.');
    if (report.evidenceVerdict.status === 'verified') report.evidenceVerdict.status = 'requires-review';
  }
  if (agentResults.some(result => result.kind === 'assessment' && !result.assessmentFingerprint))
    report.warnings.push('An older agent assessment uses workspace-wide freshness. Reattach it from current source evidence to use targeted freshness tracking.');
  for (const { id, linkStatus } of changedLinkedRules)
    report.warnings.push(linkStatus === 'changed'
      ? 'Poteto rule ' + id + ' changed since it was linked. Review and accept its current requirements before recording verification.'
      : 'Poteto rule ' + id + ' was linked without a saved rule fingerprint. Review and accept its current requirements before recording verification.');
  const subjects = new Set(Object.values(reconciliation.nodes).map(match => match.id).filter(Boolean));
  const modulePaths = new Set(design.modules.map(module => module.path).filter(Boolean));
  const files = new Set();
  for (const node of catalog.nodes) if (subjects.has(node.id) || modulePaths.has(node.path)) {
    for (const file of node.fileIds ?? [node.fileId ?? node.id]) files.add(file);
  }
  const executionIds = new Set([
    ...(design.verification.executionIds ?? []),
    ...report.acceptanceChecks.flatMap(check => [check.executionId, check.conflictingExecutionId]).filter(Boolean),
  ]);
  const executionScopeFiles = new Map(catalog.nodes.map(node => [
    node.id,
    node.fileIds ?? (node.fileId ? [node.fileId] : node.kind === 'file' ? [node.id] : []),
  ]));
  const resolveExecutionScope = nodeId => executionScopeFiles.get(nodeId) ?? null;
  const executions = reconciliation.compatible ? (catalog.executions ?? []).filter(run =>
    executionIds.has(run.id) || verificationRecordApplies(run, files, false, new Set(), resolveExecutionScope) ||
    run.scope.ruleIds.some(rule => design.governance.ruleIds.includes(rule)))
    .map(({id,command,status,scope,snapshotRevision,stale,staleRuleIds,untrackedRuleIds,testCases,sourceUrl,sourceCommit,
      summary,counts,startedAt,completedAt,importedAt}) => ({
      id, command, status, scope: { kind: scope.kind, label: scope.label }, snapshotRevision,
      stale: Boolean(stale) || snapshotRevision !== catalog.snapshotRevision,
      staleRuleIds: staleRuleIds ?? [], untrackedRuleIds: untrackedRuleIds ?? [],
      testCases: testCases ?? [], sourceUrl, sourceCommit, summary, counts, startedAt, completedAt, importedAt,
    })) : [];
  const output = { ...report, reconciliation, executions, designId: design.id, designRevision: design.revision,
    designFingerprint: fingerprint, snapshotRevision: catalog.snapshotRevision, stateRevision: catalog.stateRevision,
    reproducibility: catalog.reproducibility, agentResults };
  if (purpose) {
    if (!['investigation','implementation','follow-up'].includes(purpose)) throw new Error('Unknown prompt purpose.');
    const identityBlocked = !reconciliation.compatible;
    const viewer = options.viewer ?? {};
    const cli = cliCommand(viewer, isWindowsRepository(viewer.root ?? ''));
    const handoff = identityBlocked ? [
      'Do not modify source code. Cthru could not establish that this design belongs to the current checkout.',
      reconciliation.repository.detail,
      'Open the intended checkout. If this portable design intentionally targets this checkout and the package layout matches, ask the user to confirm repository identity before generating implementation instructions.',
    ].join('\n') : [
      filename ? 'Read the attached .cthru.json design and inspect the current checkout with Cthru.' :
        'Ask for the exported .cthru.json at the requested revision if it is missing. Confirm its ID and revision before investigating.',
      `Run ${cli} design diff FILE --repo CHECKOUT. Investigate only the selected references, affected interfaces and applicable Poteto rules.`,
      ...(report.scanNotice ? [report.scanNotice] : []),
      'Return a refined implementation prompt with exact current source citations, migration steps, proposed acceptance checks and remaining decisions. Keep observed source evidence separate from any check you actually executed; a citation is not a passing test result. Wait for a separate implementation instruction before editing source.',
      `To save the refinement, use the revision fields from the diff in a result JSON and run ${cli} design attach FILE RESULT.json --repo CHECKOUT --out REVIEWED.cthru.json.`,
      'Requested design ' + design.id + ', revision ' + design.revision + ', source ' + catalog.snapshotRevision + '.',
    ].join('\n');
    const prompt = identityBlocked
      ? `# Cthru repository identity review\n\nDo not implement this design yet.\n\n${reconciliation.repository.detail}\n\nOpen the intended repository checkout. Confirm a matching package layout only after checking that this design belongs to it, then regenerate the ${purpose} prompt.`
      : designPrompt(design, output, purpose, filename);
    return { prompt, agentRequest: handoff, blocked: identityBlocked, reconciliation,
      requestedPurpose: purpose, designId: design.id, designRevision: design.revision,
      designFingerprint: fingerprint, snapshotRevision: catalog.snapshotRevision, stateRevision: catalog.stateRevision };
  }
  if (options.browser) {
    // Decide on complete evidence first. The editor needs all run identities
    // for checkpoints, but only one page of choices and the actual linked cases.
    output.evidencePage = executionPage(executions);
    output.executions = executions.map(({ id, stale }) => ({ id, stale }));
    output.acceptanceChecks = report.acceptanceChecks.map(check => {
      if (!check.execution) return check;
      const { id, command, status, summary, stale, completedAt, importedAt, scope } = check.execution;
      return { ...check, execution: { id, command, status, summary, stale, completedAt, importedAt,
        scope: scope && { kind: scope.kind, label: scope.label } },
        conflictingEvidence: check.conflictingEvidence ?? '' };
    });
  }
  return output;
}

export function compareDesigns(a, b) {
  const left = validateDesign(a), right = validateDesign(b);
  const { compatible } = repositoryCompatibility(left.baseline.repository, right.baseline.repository,
    left.baseline.snapshotRevision === right.baseline.snapshotRevision, false);
  if (!compatible) throw new Error('The two designs concern different repositories.');
  const deltas = {};
  for (const field of ['modules','changes','acceptanceChecks']) {
    const before = new Map(left[field].map(value => [value.id,value]));
    const after = new Map(right[field].map(value => [value.id,value]));
    deltas[field] = {
      added: right[field].filter(value => !before.has(value.id)), removed: left[field].filter(value => !after.has(value.id)),
      modified: right[field].filter(value => before.has(value.id) &&
        JSON.stringify(canonical(value)) !== JSON.stringify(canonical(before.get(value.id))))
        .map(value => ({ before: before.get(value.id), after: value })),
    };
  }
  const changedIntent = Object.keys(left.intent).filter(key => left.intent[key] !== right.intent[key]);
  const recordDelta = (before, after) => {
    const beforeKeys = new Set(Object.keys(before ?? {}));
    const afterKeys = new Set(Object.keys(after ?? {}));
    return {
      added: [...afterKeys].filter(key => !beforeKeys.has(key)).map(key => ({ id: key, value: after[key] })),
      removed: [...beforeKeys].filter(key => !afterKeys.has(key)).map(key => ({ id: key, value: before[key] })),
      modified: [...afterKeys].filter(key => beforeKeys.has(key) &&
        JSON.stringify(canonical(before[key])) !== JSON.stringify(canonical(after[key])))
        .map(key => ({ id: key, before: before[key], after: after[key] })),
    };
  };
  const governance = recordDelta(
    Object.fromEntries((left.governance?.ruleIds ?? []).map(id => [id, {
      fingerprint: left.governance.ruleFingerprints?.[id] ?? null,
      exception: left.governance.exceptions?.find(item => item.ruleId === id) ?? null,
    }])),
    Object.fromEntries((right.governance?.ruleIds ?? []).map(id => [id, {
      fingerprint: right.governance.ruleFingerprints?.[id] ?? null,
      exception: right.governance.exceptions?.find(item => item.ruleId === id) ?? null,
    }])),
  );
  const governanceChanged = governance.added.length > 0 || governance.removed.length > 0 ||
    governance.modified.length > 0;
  return {
    left: left.name,
    right: right.name,
    ...deltas,
    changedIntent,
    identity: {
      bindings: recordDelta(left.bindings, right.bindings),
      referenceApprovals: recordDelta(left.referenceApprovals, right.referenceApprovals),
    },
    governanceChanged,
    governance,
    lineageChanged: JSON.stringify(canonical(left.lineage ?? null)) !==
      JSON.stringify(canonical(right.lineage ?? null)),
  };
}
