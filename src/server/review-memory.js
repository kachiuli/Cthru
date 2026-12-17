import { createHash, randomUUID } from 'node:crypto';
import {
  dependencyBindingLabel,
  dependencyBindingNames,
  dependencyTypeLabel,
  isNodeEntry,
  packageSpecifier,
} from '../dependency-description.js';
import { communicationTypes } from '../contract.js';
import { AgentAnalysisError, resolveAgentSelection } from './agent-analysis.js';
import { SCANNER_VERSION } from '../scanner-version.js';
import { createFilesForNode, recordRelevantToSelection, selectionFiles } from '../selection.js';
import { governanceRuleFingerprint } from './rule-fingerprint.js';
import { indexReferenceIdentities } from '../design/reference-identity.js';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = (message) => {
  throw new AgentAnalysisError(message, 'REVIEW_INVALID');
};
const now = () => new Date().toISOString();
const empty = { baseline: null, workflows: [], requests: [], endorsements: [] };
export const reviewRecordId = (record) => record.assessment
  ? 'assessment:' + (record.id ?? record.ruleId)
  : record.id || 'role:' + record.nodeId;
const records = (state) => Object.values(state.agentAnalysis).flat();

function label(value, name, max = 300) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    invalid('Enter a valid ' + name + ' (up to ' + max + ' characters).');
  return value.trim();
}

function strings(values, name, max = 50) {
  if (!Array.isArray(values) || values.length > max)
    invalid(name + ' must be an array of at most ' + max + ' entries.');
  return values.map((value) => label(value, name, 1000));
}

function fingerprint(record) {
  // A refresh can change the scan ID without changing what the reviewer inspected.
  const { updatedAt, snapshotRevision, stale, staleReasons, ...support } = record;
  return digest(support);
}

function evidenceStatus(record) {
  if (!record) return 'unavailable';
  if (record.basis === 'unresolved' || ['unresolved', 'not-evaluated'].includes(record.assessment))
    return 'unresolved';
  return record.evidence?.length ? 'supported' : 'missing-citations';
}

function edgeRow(edge) {
  const names = edge.bindings.map(dependencyBindingLabel).sort();
  const type = dependencyTypeLabel(edge);
  return {
    id: edge.id,
    from: edge.from,
    to: edge.to ?? edge.specifier,
    via: edge.specifier,
    type,
    names,
    exportNames: dependencyBindingNames(edge),
    resolution: edge.resolution,
    line: edge.line,
    bindingsKey: JSON.stringify([edge.kind, edge.typeOnly, edge.moduleLoad, names]),
  };
}

function reviewReference(record) {
  if (!record?.id || (!record.sourceId && !record.from)) return null;
  return {
    id: record.id,
    sourceId: record.sourceId ?? 'file:' + encodeURIComponent(record.from),
    targetId: record.targetId ??
      (record.resolution === 'internal' && record.to ? 'file:' + encodeURIComponent(record.to) : null),
    type: record.type ?? (record.moduleLoad === 'asset' ? 'stylesheet' :
      isNodeEntry(record.kind) ? record.kind : record.typeOnly ? 'type-import' : 'runtime-import'),
    kind: record.kind,
    operation: record.operation,
    specifier: record.specifier ?? record.via,
    bindings: record.bindings ?? record.names,
    basis: record.basis,
    description: record.description,
    inputs: record.inputs,
    outputs: record.outputs,
    effects: record.effects,
    errors: record.errors,
    evidence: record.evidence,
  };
}

const identityCache = new WeakMap();
function currentReferences(state) {
  const relationships = state.agentAnalysis.relationships;
  const cached = identityCache.get(state.snapshot);
  if (cached && cached.relationships === relationships) return cached.index;
  const records = [...state.snapshot.edges, ...relationships]
    .map(reviewReference)
    .filter(Boolean);
  const index = indexReferenceIdentities(records);
  identityCache.set(state.snapshot, {relationships, index});
  return index;
}

function selectionExists(state, id) {
  if (id === 'repository') return true;
  if (id?.startsWith('external:')) {
    const name = id.slice('external:'.length);
    return state.snapshot.edges.some((edge) => edge.resolution === 'external' &&
      [edge.specifier, packageSpecifier(edge.specifier)].includes(name));
  }
  try {
    resolveAgentSelection(state.snapshot, state.agentAnalysis, { kind: 'auto', id });
    return true;
  } catch {
    return false;
  }
}

function reconcileSelection(state, request, available = currentReferences(state)) {
  if (!request.selectionRefs?.length) {
    const missing = !selectionExists(state, request.selectionId);
    const legacyDependency = request.snapshotRevision !== state.snapshot.revision &&
      (request.selectionId?.startsWith('edge:') || request.selectionId?.startsWith('connection:') ||
        request.memberIds?.length);
    return {
      ...request,
      memberIds: request.memberIds ?? [],
      selectionStatus: missing || legacyDependency ? 'needs review' : 'current',
    };
  }
  const claimed = new Set(), memberIds = [];
  let uncertain = false;
  for (const saved of request.selectionRefs) {
    const match = available.resolve(saved, claimed);
    if (!match) {
      uncertain = true;
      continue;
    }
    claimed.add(match.id);
    memberIds.push(match.id);
  }
  return {
    ...request,
    memberIds,
    selectionId: memberIds.length === 1 ? memberIds[0] : request.selectionId,
    selectionStatus: uncertain ? 'needs review' : 'current',
  };
}

export function captureReview(state, gitCommit = null) {
  const filesForNode = createFilesForNode(state.snapshot, state.agentAnalysis);
  return {
    revision: state.snapshot.revision,
    at: now(),
    gitCommit,
    scannerVersion: SCANNER_VERSION,
    settings: state.snapshot.scanSettings,
    coverage: state.snapshot.coverage,
    files: state.snapshot.files.map((f) => ({
      id: f.id,
      path: f.path,
      hash: f.hash,
      status: f.analysisStatus,
    })),
    // Compare operations independently, retaining the statement ID for navigation.
    edges: state.snapshot.edges.flatMap(edge => edge.bindings.length > 1
      ? edge.bindings.map(binding => edgeRow({ ...edge, bindings: [binding],
          ...(binding.typeOnly && { typeOnly: true, moduleLoad: 'erased' }) }))
      : [edgeRow(edge)]),
    interpretations: records(state).map((r) => ({
      id: reviewRecordId(r),
      title: r.operation || r.title || r.description || r.testCase || r.ruleId || reviewRecordId(r),
      fileIds: [
        ...new Set([
          ...(r.fileIds ?? []),
          ...[r.nodeId, r.sourceId, r.targetId].filter(Boolean).flatMap(filesForNode),
        ]),
      ],
      fingerprint: fingerprint(r),
      stale: r.stale,
    })),
    rules: state.rules.map((entry) => ({
      id: entry.rule.id,
      title: entry.rule.title,
      fingerprint: governanceRuleFingerprint(entry) ?? digest(entry.rule),
      stale: entry.stale,
      included: entry.evaluation.included,
    })),
  };
}

export function compareReviews(base, current) {
  if (!base) return [];
  const differences = [];
  const add = (kind, status, title, detail, fileIds = [], id = null, previousRef = null, currentRef = null) =>
    differences.push({ kind, status, title, detail, fileIds, id,
      ...(previousRef && { previousRef }), ...(currentRef && { currentRef }) });
  const fileId = (path) => 'file:' + encodeURIComponent(path);
  const currentFiles = new Map(current.files.map((f) => [f.path, f]));
  const oldFiles = new Map(base.files.map((f) => [f.path, f]));
  const limited = current.coverage.inventoryTruncated || Boolean(current.coverage.skippedByError) ||
    Boolean(current.coverage.skippedByLimit) || Boolean(current.coverage.partialParsedFiles);
  const baseLimited = base.coverage.inventoryTruncated || Boolean(base.coverage.skippedByError) ||
    Boolean(base.coverage.skippedByLimit) || Boolean(base.coverage.partialParsedFiles);
  const settingsChanged = JSON.stringify(base.settings) !== JSON.stringify(current.settings);
  for (const path of new Set([...oldFiles.keys(), ...currentFiles.keys()])) {
    const before = oldFiles.get(path),
      after = currentFiles.get(path);
    if (!after || !before || before.hash !== after.hash || before.status !== after.status) {
      const coverageTransition = before && after && before.status !== after.status &&
        (before.status !== 'parsed' || after.status !== 'parsed');
      let status = 'changed';
      if (!before) status = settingsChanged || baseLimited ? 'unknown' : 'added';
      else if (!after) status = limited || settingsChanged ? 'unknown' : 'removed';
      else if (coverageTransition) status = 'unknown';
      add(
        'file',
        status,
        path,
        coverageTransition
          ? before.status + ' → ' + after.status + '; coverage changed, so no source edit is established.'
          : before && after && before.status !== after.status
            ? before.status + ' → ' + after.status
            : settingsChanged && status === 'unknown'
              ? 'Coverage changed; the source change is not established.'
              : 'File ' + status,
        [fileId(path)],
        after?.id
      );
    }
  }
  const byBindings = (edges) => {
    const groups = new Map();
    // Older baselines stored one row for a whole import. Normalize their
    // display labels without inventing a source binding for a side-effect import.
    const members = edges.flatMap(edge => {
      if (edge.names.length < 2) return [edge];
      const [kind, typeOnly, load] = JSON.parse(edge.bindingsKey);
      return edge.names.map(name => ({
        ...edge, names: [name], exportNames: edge.exportNames?.filter(value =>
          name === value || name.startsWith(value + ' as ') || name.startsWith(value + ' (')),
        bindingsKey: JSON.stringify([kind, typeOnly, load, [name]]),
      }));
    });
    for (const e of members) {
      const key = JSON.stringify([e.from, e.bindingsKey]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    return groups;
  };
  const oldGroups = byBindings(base.edges),
    newGroups = byBindings(current.edges);
  const describe = (edge) => edge.from + ' → ' + edge.to;
  for (const key of new Set([...oldGroups.keys(), ...newGroups.keys()])) {
    const before = oldGroups.get(key) ?? [],
      after = newGroups.get(key) ?? [];
    const signature = (edge) => JSON.stringify([edge.via, edge.to, edge.resolution]);
    const buckets = new Map();
    for (const edge of after) {
      const route = signature(edge);
      if (!buckets.has(route)) buckets.set(route, []);
      buckets.get(route).push(edge);
    }
    const removed = before.filter((edge) => !buckets.get(signature(edge))?.pop());
    const added = [...buckets.values()].flat();
    const change = (status, a, b) => {
      const edge = b ?? a,
        files = [fileId(edge.from)];
      for (const ref of [a, b]) if (ref?.resolution === 'internal') files.push(fileId(ref.to));
      add(
        'dependency',
        status,
        (edge.names.join(', ') || edge.via) + ' · ' + edge.type,
        a && b ? describe(a) + ' became ' + describe(b) : describe(edge),
        files,
        b?.id,
        a
          ? {
              from: a.from,
              to: a.to,
              via: a.via,
              names: a.names,
              exportNames: a.exportNames,
              resolution: a.resolution,
            }
          : null,
        b && {to:b.to, exportNames:b.exportNames ?? b.names, resolution:b.resolution}
      );
    };
    if (
      removed.length === 1 &&
      added.length === 1 &&
      (removed[0].via === added[0].via ||
        (before.length === 1 && after.length === 1 && added[0].names.length))
    ) {
      change(added[0].resolution === 'unresolved' ? 'unknown' : 'changed', removed[0], added[0]);
    } else {
      for (const edge of removed) {
        const file = currentFiles.get(edge.from);
        change(
          (file ? file.status !== 'parsed' : limited) || base.scannerVersion !== current.scannerVersion
            ? 'unknown'
            : 'removed',
          edge,
          null
        );
      }
      for (const edge of added) {
        const sourceCoveredBefore = oldFiles.get(edge.from)?.status === 'parsed';
        const changedScanner = base.scannerVersion !== current.scannerVersion && oldFiles.has(edge.from);
        change(changedScanner || ((settingsChanged || baseLimited) && !sourceCoveredBefore) ? 'unknown' : 'added', null, edge);
      }
    }
  }
  const oldRules = new Map(base.rules.map((r) => [r.id, r]));
  const newRules = new Map(current.rules.map((r) => [r.id, r]));
  for (const id of new Set([...oldRules.keys(), ...newRules.keys()])) {
    const a = oldRules.get(id),
      b = newRules.get(id);
    if (a?.fingerprint !== b?.fingerprint || a?.stale !== b?.stale)
      add('rule', !a ? 'added' : !b ? 'removed' : 'changed', (b ?? a).title, id, [
        ...new Set([...(a?.included ?? []), ...(b?.included ?? [])]),
      ]);
    const old = new Set(a?.included ?? []),
      next = new Set(b?.included ?? []);
    for (const file of new Set([...old, ...next]))
      if (old.has(file) !== next.has(file))
        add(
          'applicability',
          b?.stale || limited || baseLimited || settingsChanged
            ? 'unknown' : next.has(file) ? 'added' : 'removed',
          (b ?? a).title,
          (next.has(file) ? 'Now applies to ' : 'Previously applied to ') + decodeURIComponent(file.slice(5)),
          [file],
          currentFiles.has(decodeURIComponent(file.slice(5))) ? file : null
        );
  }
  const oldRels = new Map(base.interpretations.map((r) => [r.id, r])),
    nextRels = new Map(current.interpretations.map((r) => [r.id, r]));
  for (const id of new Set([...oldRels.keys(), ...nextRels.keys()])) {
    const a = oldRels.get(id),
      b = nextRels.get(id);
    if (!a || !b || a.fingerprint !== b.fingerprint || a.stale !== b.stale)
      add(
        'interpretation',
        !b ? 'retracted' : b.stale ? 'needs review' : !a ? 'added' : 'changed',
        (b ?? a).title,
        'Agent ' + id.split(':')[0],
        (b ?? a).fileIds,
        b?.id ?? id
      );
  }
  return differences;
}

export function reviewNotes(state) {
  const memory = state.reviewMemory ?? empty,
    byId = new Map(records(state).map((record) => [reviewRecordId(record), record])),
    available = currentReferences(state);
  const validity = (step) => {
    const current = byId.get(step.id);
    return !current
      ? 'missing'
      : current.stale || step.fingerprint !== fingerprint(current)
        ? 'needs review'
        : 'current';
  };
  const currentResult = (step) => {
    const current = byId.get(step.id);
    return {
      ...step,
      status: validity(step),
      evidenceStatus: evidenceStatus(current),
      ...(current?.basis ? { basis: current.basis } : {}),
      ...(current?.assessment ? { assessment: current.assessment } : {}),
    };
  };
  const answerStatus = (request, results) => {
    if (!request.outcome || request.outcome === 'open') return 'open';
    const current = results.filter(result => result.status === 'current');
    if (request.outcome === 'supported')
      return current.some(result => result.evidenceStatus === 'supported') ? 'current' : 'needs review';
    if (request.outcome === 'no-supported-connection')
      return current.some(result => result.evidenceStatus === 'unresolved') ? 'current' : 'needs review';
    return current.length || !(request.results ?? []).length ? 'current' : 'needs review';
  };
  return {
    workflows: memory.workflows.map((flow) => ({
      ...flow,
      steps: flow.steps.map(currentResult),
    })),
    requests: memory.requests.map((saved) => {
      const item = reconcileSelection(state, saved, available);
      const results = (item.results ?? []).map(currentResult);
      return {
        ...item,
        results,
        answerStatus: answerStatus(item, results),
      };
    }),
    endorsements: memory.endorsements.map((item) => ({ ...item, status: validity(item) })),
  };
}

// All mutations return a replacement value. The workspace checks revisions and writes it atomically.
export function updateReviewMemory(state, input, gitCommit = null) {
  const memory = state.reviewMemory ?? empty;
  const select = (id) => {
    if (id.startsWith('external:')) {
      const name = id.slice('external:'.length);
      const fileIds = state.snapshot.edges.filter((edge) => edge.resolution === 'external' &&
        [edge.specifier, packageSpecifier(edge.specifier)].includes(name)).map((edge) => edge.sourceId);
      if (fileIds.length) return { kind: 'external', id, title: name, fileIds };
      invalid('Unknown external dependency ' + name);
    }
    return resolveAgentSelection(state.snapshot, state.agentAnalysis, { kind: 'auto', id });
  };
  const byId = new Map(records(state).map((record) => [reviewRecordId(record), record]));
  const recordRef = (id) => {
    const record = byId.get(id);
    if (!record) invalid('Unknown interpretation ' + id);
    return {
      id,
      title: record.operation || record.title || record.description || record.testCase || record.ruleId || id,
      fingerprint: fingerprint(record),
      evidenceStatus: evidenceStatus(record),
      ...(record.basis ? { basis: record.basis } : {}),
      ...(record.assessment ? { assessment: record.assessment } : {}),
    };
  };
  const at = now();
  const availableReferences = currentReferences(state);
  const referenceById = availableReferences.byId;
  const resolveRequestSelection = (request) => {
    const current = reconcileSelection(state, request, availableReferences);
    if (current.selectionStatus !== 'current')
      invalid('The investigated dependency changed. Reopen the current map and create a new request.');
    if (current.memberIds.length) {
      return {
        kind: 'connection',
        id: current.selectionId,
        title: 'Selected connection',
        record: { members: current.memberIds },
      };
    }
    return select(current.selectionId);
  };
  switch (input.action) {
    case 'mark-reviewed':
      return { ...memory, baseline: captureReview(state, gitCommit) };
    case 'save-workflow': {
      const ids = strings(input.steps, 'workflow steps');
      if (!ids.length || new Set(ids).size !== ids.length)
        invalid('Choose one or more distinct investigated steps.');
      const steps = ids.map((id) => {
        const record = byId.get(id),
          ref = recordRef(id);
        if (!communicationTypes.has(record.type))
          invalid('Each workflow step must be a communication relationship.');
        return {
          ...ref,
          description: record.description,
          sourceId: record.sourceId,
          targetId: record.targetId,
        };
      });
      const gaps = strings(input.gaps ?? [], 'open questions', 20);
      const uncertain = [];
      for (const [i, step] of steps.entries()) {
        const record = byId.get(step.id);
        if (!record.targetId || record.stale || record.basis === 'unresolved' || !record.evidence?.length ||
            (record.contractSides?.source && !record.contractSides.target)) uncertain.push('step ' + (i + 1));
        if (i && steps[i - 1].targetId !== record.sourceId) uncertain.push('transition ' + i + ' → ' + (i + 1));
      }
      if (uncertain.length) {
        if (!gaps.length) invalid('Describe the evidence gap for ' + uncertain.join(', ') + ' before saving.');
        if (gaps.length === 20) invalid('Combine open questions to leave room for the evidence gap summary.');
        gaps.push('Unverified ' + uncertain.join(', ') + '.');
      }
      if (memory.workflows.length >= 100) invalid('Remove a workflow before saving another (100 maximum).');
      const workflow = {
        id: 'workflow:' + randomUUID(),
        title: label(input.title, 'workflow title'),
        steps,
        gaps,
        at,
      };
      return { ...memory, workflows: [workflow, ...memory.workflows] };
    }
    case 'remove-workflow':
      if (!memory.workflows.some((w) => w.id === input.id)) invalid('Unknown saved workflow.');
      return { ...memory, workflows: memory.workflows.filter((w) => w.id !== input.id) };
    case 'ask': {
      const memberIds = strings(input.memberIds ?? [], 'selected connection members');
      if (new Set(memberIds).size !== memberIds.length)
        invalid('Choose each selected connection member once.');
      const selection = memberIds.length
        ? { id: input.selectionId || memberIds[0] }
        : select(input.selectionId || 'repository');
      const selectionRefs = memberIds.length
        ? memberIds.map((id) => referenceById.get(id) ?? invalid('Unknown selected connection member ' + id))
        : [referenceById.get(selection.id)].filter(Boolean);
      if (memory.requests.filter((request) => !request.archived).length >= 500)
        invalid('Archive an investigation before creating another.');
      const supersedes = input.supersedes?.trim();
      if (supersedes && !memory.requests.some(item => item.archived && item.id === supersedes))
        invalid('Choose an archived investigation in this checkout to replace.');
      const item = {
        id: 'request:' + randomUUID(),
        ...(supersedes ? {supersedes} : {}),
        selectionId: selection.id,
        memberIds,
        selectionRefs,
        question: label(input.question, 'question', 2000),
        at,
        snapshotRevision: state.snapshot.revision,
        outcome: 'open',
        results: [],
      };
      return { ...memory, requests: [item, ...memory.requests] };
    }
    case 'archive-request':
      if (!memory.requests.some((r) => r.id === input.id && !r.archived))
        invalid('Choose an active investigation.');
      return {
        ...memory,
        requests: memory.requests.map((r) => r.id === input.id ? { ...r, archived: true, archivedAt: at } : r),
      };
    case 'restore-request':
      if (!memory.requests.some((r) => r.id === input.id && r.archived))
        invalid('Choose an archived investigation.');
      if (memory.requests.filter((request) => !request.archived).length >= 500)
        invalid('Archive an active investigation before restoring another (500 maximum).');
      return {
        ...memory,
        requests: memory.requests.map((r) => r.id === input.id
          ? { ...r, archived: false, restoredAt: at }
          : r),
      };
    case 'answer': {
      const request = memory.requests.find((r) => r.id === input.id);
      if (!request) invalid('Unknown investigation request.');
      if (request.archived) invalid('Restore this archived investigation before answering.');
      if (!['supported', 'partial', 'no-supported-connection'].includes(input.outcome))
        invalid('Choose a supported investigation outcome.');
      const results = strings(input.recordIds ?? [], 'submitted records').map(recordRef);
      if (input.outcome === 'supported' && !results.length)
        invalid('Link at least one saved analysis record to a supported answer.');
      if (input.outcome === 'no-supported-connection' && !results.length)
        invalid('Link an unresolved record with citations documenting what you inspected.');
      const answer = label(input.answer, 'answer or evidence limit', 4000);
      const selection = resolveRequestSelection(request);
      const filesForNode = createFilesForNode(state.snapshot, state.agentAnalysis);
      const selectedFiles = new Set(
        selectionFiles(selection, filesForNode, state.snapshot, state.agentAnalysis).subjectFileIds
      );
      for (const ref of results) {
        const record = byId.get(ref.id);
        if (record.stale) invalid('Refresh stale supporting analysis before closing this investigation.');
        const relevant = record.id === selection.id ||
          recordRelevantToSelection(record, selection, selectedFiles, filesForNode);
        if (!relevant)
          invalid('Supporting analysis ' + ref.id + ' does not apply to the investigated selection.');
      }
      if (input.outcome === 'supported' && !results.some(({ id }) =>
        evidenceStatus(byId.get(id)) === 'supported'))
        invalid('Link current affirmative analysis with source citations to a supported answer. Unresolved or unevaluated evidence can support a partial answer.');
      if (input.outcome === 'no-supported-connection' && !results.some(({ id }) => {
        const record = byId.get(id);
        return (record.basis === 'unresolved' || record.assessment === 'unresolved') && record.evidence?.length;
      })) invalid('Link an unresolved record with citations documenting what you inspected.');
      return {
        ...memory,
        requests: memory.requests.map((r) =>
          r.id === input.id
            ? {
                ...r,
                outcome: input.outcome,
                results,
                answer,
                answeredAt: at,
                answeredRevision: state.snapshot.revision,
                archived: false,
              }
            : r
        ),
      };
    }
    case 'endorse': {
      const ref = recordRef(input.id);
      if (!['endorsed', 'disputed'].includes(input.decision)) invalid('Choose endorsed or disputed.');
      if (byId.get(input.id).stale && input.decision === 'endorsed')
        invalid('Refresh the supporting interpretation before endorsing it.');
      const entry = {
        ...ref,
        decision: input.decision,
        reviewer: label(input.reviewer, 'reviewer name', 100),
        reason: label(input.reason, 'review note', 1500),
        at,
      };
      return { ...memory, endorsements: [entry, ...memory.endorsements.filter((r) => r.id !== entry.id)] };
    }
    default:
      invalid('Unknown change review operation.');
  }
}
