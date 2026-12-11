import { createHash, randomUUID } from 'node:crypto';
import {
  dependencyBindingLabel,
  dependencyBindingNames,
  dependencyTypeLabel,
} from '../dependency-description.js';
import { communicationTypes } from '../contract.js';
import { AgentAnalysisError, resolveAgentSelection } from './agent-analysis.js';
import { SCANNER_VERSION } from '../scanner-version.js';
import { createFilesForNode } from '../selection.js';
import { governanceRuleFingerprint } from './rule-fingerprint.js';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = (message) => {
  throw new AgentAnalysisError(message, 'REVIEW_INVALID');
};
const now = () => new Date().toISOString();
const empty = { baseline: null, workflows: [], requests: [], endorsements: [] };
export const reviewRecordId = (record) =>
  record.id || (record.nodeId ? 'role:' + record.nodeId : 'assessment:' + record.ruleId);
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
    edges: state.snapshot.edges.map(edgeRow),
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
  const add = (kind, status, title, detail, fileIds = [], id = null, previousRef = null) =>
    differences.push({ kind, status, title, detail, fileIds, id, ...(previousRef && { previousRef }) });
  const fileId = (path) => 'file:' + encodeURIComponent(path);
  const currentFiles = new Map(current.files.map((f) => [f.path, f]));
  const oldFiles = new Map(base.files.map((f) => [f.path, f]));
  const limited = current.coverage.inventoryTruncated || Boolean(current.coverage.skippedByError);
  for (const path of new Set([...oldFiles.keys(), ...currentFiles.keys()])) {
    const before = oldFiles.get(path),
      after = currentFiles.get(path);
    if (!after || !before || before.hash !== after.hash || before.status !== after.status) {
      const status = !before ? 'added' : !after ? (limited ? 'unknown' : 'removed') : 'changed';
      add(
        'file',
        status,
        path,
        before && after && before.status !== after.status
          ? before.status + ' → ' + after.status
          : 'File ' + status,
        [fileId(path)],
        after?.id
      );
    }
  }
  const byBindings = (edges) => {
    const groups = new Map();
    for (const e of edges) {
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
          : null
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
      for (const edge of added) change('added', null, edge);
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
          b?.stale || limited ? 'unknown' : next.has(file) ? 'added' : 'removed',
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
    byId = new Map(records(state).map((record) => [reviewRecordId(record), record]));
  const validity = (step) => {
    const current = byId.get(step.id);
    return !current
      ? 'missing'
      : current.stale || step.fingerprint !== fingerprint(current)
        ? 'needs review'
        : 'current';
  };
  return {
    workflows: memory.workflows.map((flow) => ({
      ...flow,
      steps: flow.steps.map((step) => ({ ...step, status: validity(step) })),
    })),
    requests: memory.requests.map((item) => ({
      ...item,
      results: (item.results ?? []).map((r) => ({ ...r, status: validity(r) })),
    })),
    endorsements: memory.endorsements.map((item) => ({ ...item, status: validity(item) })),
  };
}

// All mutations return a replacement value. The workspace checks revisions and writes it atomically.
export function updateReviewMemory(state, input, gitCommit = null) {
  const memory = state.reviewMemory ?? empty;
  const select = (id) => resolveAgentSelection(state.snapshot, state.agentAnalysis, { kind: 'auto', id });
  const byId = new Map(records(state).map((record) => [reviewRecordId(record), record]));
  const recordRef = (id) => {
    const record = byId.get(id);
    if (!record) invalid('Unknown interpretation ' + id);
    return {
      id,
      title: record.operation || record.title || record.description || record.testCase || record.ruleId || id,
      fingerprint: fingerprint(record),
    };
  };
  const at = now();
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
      if (memory.workflows.length >= 100) invalid('Remove a workflow before saving another (100 maximum).');
      const workflow = {
        id: 'workflow:' + randomUUID(),
        title: label(input.title, 'workflow title'),
        steps,
        gaps: strings(input.gaps ?? [], 'open questions', 20),
        at,
      };
      return { ...memory, workflows: [workflow, ...memory.workflows] };
    }
    case 'remove-workflow':
      if (!memory.workflows.some((w) => w.id === input.id)) invalid('Unknown saved workflow.');
      return { ...memory, workflows: memory.workflows.filter((w) => w.id !== input.id) };
    case 'ask': {
      const selection = select(input.selectionId || 'repository');
      if (memory.requests.length >= 500)
        invalid('Archive a completed investigation before creating another.');
      const item = {
        id: 'request:' + randomUUID(),
        selectionId: selection.id,
        question: label(input.question, 'question', 2000),
        at,
        snapshotRevision: state.snapshot.revision,
        outcome: 'open',
        results: [],
      };
      return { ...memory, requests: [item, ...memory.requests] };
    }
    case 'archive-request':
      if (!memory.requests.some((r) => r.id === input.id && r.outcome !== 'open'))
        invalid('Choose a completed investigation.');
      return { ...memory, requests: memory.requests.filter((r) => r.id !== input.id) };
    case 'answer': {
      if (!memory.requests.some((r) => r.id === input.id)) invalid('Unknown investigation request.');
      if (!['supported', 'partial', 'no-supported-connection'].includes(input.outcome))
        invalid('Choose a supported investigation outcome.');
      const results = strings(input.recordIds ?? [], 'submitted records').map(recordRef);
      if (input.outcome === 'supported' && !results.length)
        invalid('Link at least one saved analysis record to a supported answer.');
      if (input.outcome === 'no-supported-connection' && !results.length)
        invalid('Link the unresolved role or another source-backed record documenting what you inspected.');
      const answer = label(input.answer, 'answer or evidence limit', 4000);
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
