import { createHash, randomUUID } from 'node:crypto';
import { encodeCursor, pageSourceText } from './source-navigation.js';
import {
  createFilesForNode,
  evidenceLinkRelevant,
  orderedSymbols,
  recordRelevantToSelection,
  selectionFiles,
} from '../selection.js';
import { packageSpecifier } from '../dependency-description.js';
import { diagramKinds } from '../diagram-sources.js';

export const AGENT_ANALYSIS_SCHEMA_VERSION = 1;

const BASES = new Set(['documented', 'inferred', 'unresolved']);
const RELATIONSHIP_TYPES = new Set(['import', 'call', 'api', 'event', 'data-access']);
const ASSESSMENTS = new Set(['violation-found', 'no-violation-found', 'not-evaluated', 'unresolved']);
const GROUP_ID = /^group:[a-z][a-z0-9._-]*$/;
const RELATIONSHIP_ID = /^relationship:[a-z][a-z0-9._-]*$/;
const EVIDENCE_LINK_ID = /^evidence:[a-z][a-z0-9._-]*$/;
const DIAGRAM_ID = /^diagram:[a-z][a-z0-9._-]*$/;
const DIAGRAM_MEMBER_ID = /^[a-z][a-z0-9._-]*$/;
const DIAGRAM_KINDS = new Set(diagramKinds);
const EVIDENCE_LINK_KINDS = new Set(['test-assertion', 'guidance']);
const GUIDANCE_CLASSIFICATIONS = new Set([
  'current-requirement',
  'proposal',
  'historical',
  'unclassified',
]);
const STALE_REASON = {
  previous: 'Previously marked stale; resubmit this interpretation after review.',
  source: 'Supporting source changed or disappeared.',
  missing: 'Referenced node is missing from the current snapshot.',
  membership: 'Selected area membership changed.',
  structure: 'Resolved dependencies or contracts changed.',
  parent: 'A containing semantic group needs refresh.',
  rule: 'The rule is missing or its definition or scope changed.',
  snapshot: 'The structural snapshot changed since this assessment.',
  ambiguous:
    'This structural ID was ambiguous in the prior snapshot; select the corrected declaration and resubmit.',
  incomplete: 'Repository inventory is incomplete, so broad area membership cannot be certified.',
};

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const unique = (values) => [...new Set(values)];
const sort = (values) => [...values].sort();

function compactDefined(value) {
  if (Array.isArray(value)) return value.map(compactDefined);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== null && item !== undefined)
      .map(([key, item]) => [key, compactDefined(item)])
  );
}

function staleReasons(record, reasons) {
  return unique([
    ...(Array.isArray(record.staleReasons) ? record.staleReasons : []),
    ...(record.stale === true && !record.staleReasons?.length ? [STALE_REASON.previous] : []),
    ...reasons.filter(Boolean),
  ]);
}

function markRecordStale(record, reason) {
  return { ...record, stale: true, staleReasons: staleReasons(record, [reason]) };
}

export class AgentAnalysisError extends Error {
  constructor(message, code = 'ANALYSIS_INVALID', details = []) {
    super(message);
    this.name = 'AgentAnalysisError';
    this.code = code;
    this.details = details;
    this.status = code.includes('STALE') || code.includes('CONFLICT') ? 409 : 422;
  }
}

export function emptyAgentAnalysis() {
  return { groups: [], roles: [], relationships: [], assessments: [], evidenceLinks: [], diagrams: [] };
}

export function repositoryId(snapshot) {
  return `repository:${hash(snapshot.root).slice(0, 24)}`;
}

export function nextStateRevision() {
  return `state:${randomUUID()}`;
}

function requiredString(value, field, maximum = 4_000) {
  if (typeof value !== 'string' || value.trim() === '' || value.length > maximum) {
    throw new AgentAnalysisError(`${field} must be a non-empty string under ${maximum} characters.`);
  }
  return value.trim();
}

function optionalString(value, field, maximum = 4_000) {
  if (value === undefined || value === null || value === '') return '';
  return requiredString(value, field, maximum);
}

function stringList(value, field, maximumItems = 100) {
  if (!Array.isArray(value) || value.length > maximumItems) {
    throw new AgentAnalysisError(`${field} must be an array with at most ${maximumItems} entries.`);
  }
  return value.map((item, index) => requiredString(item, `${field}[${index}]`, 1_000));
}

function directoryPathFromId(id) {
  if (typeof id !== 'string' || !id.startsWith('directory:')) return '';
  let directory;
  try {
    directory = decodeURIComponent(id.slice('directory:'.length));
  } catch {
    return '';
  }
  const parts = directory.split('/');
  return directory &&
    id === `directory:${encodeURIComponent(directory)}` &&
    directory !== '.' &&
    !directory.startsWith('/') &&
    !directory.includes('\\') &&
    parts.every((part) => part && part !== '.' && part !== '..')
    ? directory
    : '';
}

function directoryIds(snapshot) {
  const ids = new Set();
  for (const file of snapshot.files) {
    const parts = file.path.split('/').slice(0, -1);
    for (let index = 1; index <= parts.length; index++)
      ids.add(`directory:${encodeURIComponent(parts.slice(0, index).join('/'))}`);
  }
  return ids;
}

function directoryDependencyState(snapshot) {
  const members = new Map();
  for (const file of snapshot.files.filter(analysisRelevantFile)) {
    const parts = file.path.split('/').slice(0, -1);
    for (let index = 1; index <= parts.length; index++) {
      const id = `directory:${encodeURIComponent(parts.slice(0, index).join('/'))}`;
      const fileIds = members.get(id) ?? [];
      fileIds.push(file.id);
      members.set(id, fileIds);
    }
  }
  return new Map(
    [...members].map(([id, fileIds]) => [id, { semanticFingerprint: hash(sort(fileIds)), stale: false }])
  );
}

function directoryFiles(snapshot, id) {
  const directory = directoryPathFromId(id);
  return directory ? snapshot.files.filter((file) => file.path.startsWith(directory + '/')) : [];
}

function knownStructuralIds(snapshot) {
  const ids = new Set(['repository']);
  for (const id of directoryIds(snapshot)) ids.add(id);
  for (const component of snapshot.components) ids.add(component.id);
  for (const pkg of snapshot.packages ?? []) ids.add(pkg.id);
  for (const file of snapshot.files) {
    ids.add(file.id);
    for (const symbol of file.symbols ?? []) {
      ids.add(symbol.id);
      for (const alias of symbol.aliases ?? []) ids.add(alias);
    }
  }
  for (const edge of snapshot.edges) ids.add(edge.id);
  return ids;
}

function knownEndpointIds(snapshot, analysis) {
  const ids = new Set(['repository']);
  for (const id of directoryIds(snapshot)) ids.add(id);
  for (const component of snapshot.components) ids.add(component.id);
  for (const pkg of snapshot.packages ?? []) ids.add(pkg.id);
  for (const file of snapshot.files) {
    ids.add(file.id);
    for (const symbol of file.symbols ?? []) {
      ids.add(symbol.id);
      for (const alias of symbol.aliases ?? []) ids.add(alias);
    }
  }
  for (const group of analysis.groups.filter((record) => !record.stale)) ids.add(group.id);
  for (const edge of snapshot.edges ?? []) {
    if (edge.resolution !== 'external' || !edge.specifier) continue;
    ids.add('external:' + edge.specifier);
    ids.add('external:' + packageSpecifier(edge.specifier));
  }
  return ids;
}

function ambiguousSymbolIds(snapshot) {
  const counts = new Map();
  for (const file of snapshot?.files ?? []) {
    for (const symbol of file.symbols ?? []) counts.set(symbol.id, (counts.get(symbol.id) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, count]) => count > 1).map(([id]) => id));
}

function broadStructuralIds(snapshot) {
  return new Set([
    'repository',
    ...directoryIds(snapshot),
    ...snapshot.components.map((component) => component.id),
    ...(snapshot.packages ?? []).map((pkg) => pkg.id),
  ]);
}

function incompleteInventory(snapshot) {
  return snapshot.coverage?.inventoryTruncated === true;
}

function fileForNode(snapshot, nodeId) {
  for (const file of snapshot.files) {
    if (file.id === nodeId || file.symbols?.some((symbol) =>
      symbol.id === nodeId || symbol.aliases?.includes(nodeId)
    )) return file;
  }
  return null;
}

function validateEvidence(value, snapshot, field, required = true) {
  if (!Array.isArray(value) || value.length > 100) {
    throw new AgentAnalysisError(`${field} must be an array with at most 100 source references.`);
  }
  if (required && value.length === 0) {
    throw new AgentAnalysisError(`${field} needs at least one source reference.`);
  }
  const files = new Map(snapshot.files.map((file) => [file.id, file]));
  return value.map((reference, index) => {
    if (!isRecord(reference)) throw new AgentAnalysisError(`${field}[${index}] must be an object.`);
    const fileId = requiredString(reference.fileId, `${field}[${index}].fileId`, 1_000);
    const file = files.get(fileId);
    if (!file) throw new AgentAnalysisError(`${field}[${index}] names an unknown file ID.`);
    if (file.readable === false) {
      throw new AgentAnalysisError(
        `${field}[${index}] must cite a readable source. Use "cthru query files" to find a supporting file with readable:true or omit the unsupported claim.`,
        'EVIDENCE_SOURCE_UNAVAILABLE'
      );
    }
    const startLine = Number(reference.startLine);
    const endLine = Number(reference.endLine);
    if (!Number.isInteger(startLine) || startLine < 1 || !Number.isInteger(endLine) || endLine < startLine) {
      throw new AgentAnalysisError(`${field}[${index}] must contain a valid positive line range.`);
    }
    if (Number.isInteger(file.lineCount) && endLine > file.lineCount) {
      throw new AgentAnalysisError(`${field}[${index}] extends beyond ${file.path}.`);
    }
    return { fileId, startLine, endLine };
  });
}

function validateReference(value, snapshot, field) {
  return validateEvidence([value], snapshot, field)[0];
}

const sameReference = (left, right) =>
  left.fileId === right.fileId &&
  left.startLine === right.startLine &&
  left.endLine === right.endLine;

function evidenceContains(evidence, reference) {
  return evidence.some((candidate) => sameReference(candidate, reference));
}

function normalizeContractSides(value, evidence, snapshot, field) {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new AgentAnalysisError(`${field} must be an object.`);
  const unknown = Object.keys(value).filter((key) => !['source', 'target'].includes(key));
  if (unknown.length) throw new AgentAnalysisError(`${field} contains unsupported field ${unknown[0]}.`);
  const sides = {};
  for (const side of ['source', 'target']) {
    if (value[side] === undefined || value[side] === null) continue;
    if (!isRecord(value[side])) throw new AgentAnalysisError(`${field}.${side} must be an object.`);
    const unsupported = Object.keys(value[side]).filter(
      (key) => !['summary', 'evidence'].includes(key)
    );
    if (unsupported.length) {
      throw new AgentAnalysisError(
        `${field}.${side} contains unsupported field ${unsupported[0]}.`
      );
    }
    const sideEvidence = validateEvidence(
      value[side].evidence,
      snapshot,
      `${field}.${side}.evidence`
    );
    const absent = sideEvidence.find((reference) => !evidenceContains(evidence, reference));
    if (absent) {
      throw new AgentAnalysisError(
        `${field}.${side}.evidence must also appear in the relationship evidence.`
      );
    }
    sides[side] = {
      summary: requiredString(value[side].summary, `${field}.${side}.summary`),
      evidence: sideEvidence,
    };
  }
  if (!sides.source && !sides.target)
    throw new AgentAnalysisError(`${field} must define source or target evidence.`);
  return sides;
}

function evidenceHashes(evidence, snapshot) {
  const files = new Map(snapshot.files.map((file) => [file.id, file]));
  return Object.fromEntries(
    unique(evidence.map((reference) => reference.fileId)).map((id) => [id, files.get(id).hash])
  );
}

function groupSemanticFingerprint(group) {
  const evidence = (Array.isArray(group.evidence) ? group.evidence : [])
    .map((reference) => [reference.fileId, reference.startLine, reference.endLine])
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  return hash([
    group.title,
    group.parentId,
    sort(Array.isArray(group.fileIds) ? group.fileIds : []),
    sort(Array.isArray(group.supportingFileIds) ? group.supportingFileIds : []),
    evidence,
  ]);
}

function membershipDependencyState(analysis, snapshot) {
  const state = directoryDependencyState(snapshot);
  const relevantIds = new Set(snapshot.files.filter(analysisRelevantFile).map(file => file.id));
  state.set('repository', {
    semanticFingerprint: hash(sort([...relevantIds])),
    stale: false,
  });
  for (const component of snapshot.components) {
    state.set(component.id, {
      semanticFingerprint: hash(sort((component.fileIds ?? []).filter(id => relevantIds.has(id)))),
      stale: false,
    });
  }
  for (const pkg of snapshot.packages ?? []) {
    state.set(pkg.id, {
      semanticFingerprint: hash(sort((pkg.fileIds ?? []).filter(id => relevantIds.has(id)))),
      stale: false,
    });
  }
  for (const group of analysis.groups ?? []) {
    state.set(group.id, {
      semanticFingerprint: groupSemanticFingerprint(group),
      stale: Boolean(group.stale),
    });
  }
  return state;
}

function analysisRelevantFile(file) {
  return Boolean(file && (file.supported || file.readable));
}

function normalizeGroup(value, index, snapshot) {
  if (!isRecord(value)) throw new AgentAnalysisError(`groups[${index}] must be an object.`);
  const id = requiredString(value.id, `groups[${index}].id`, 120);
  if (!GROUP_ID.test(id)) throw new AgentAnalysisError(`groups[${index}].id must use group:<stable-slug>.`);
  const parentId = requiredString(value.parentId, `groups[${index}].parentId`, 120);
  const fileIds = unique(stringList(value.fileIds, `groups[${index}].fileIds`, 20_000));
  const supportingFileIds = unique(stringList(
    value.supportingFileIds ?? [],
    `groups[${index}].supportingFileIds`,
    20_000
  ));
  const filesById = new Map(snapshot.files.map((file) => [file.id, file]));
  if ([...fileIds, ...supportingFileIds].some((fileId) => !filesById.has(fileId))) {
    throw new AgentAnalysisError(`groups[${index}] contains an unknown file ID.`);
  }
  if (supportingFileIds.some((fileId) => fileIds.includes(fileId)))
    throw new AgentAnalysisError(`groups[${index}] lists the same file as both a member and supporting file.`);
  const evidence = validateEvidence(value.evidence, snapshot, `groups[${index}].evidence`);
  const group = {
    id,
    title: requiredString(value.title, `groups[${index}].title`, 300),
    parentId,
    fileIds,
    supportingFileIds,
    evidence,
    sourceHashes: {
      ...Object.fromEntries(fileIds.map((fileId) => [fileId, filesById.get(fileId).hash])),
      ...Object.fromEntries(supportingFileIds.map((fileId) => [fileId, filesById.get(fileId).hash])),
      ...evidenceHashes(evidence, snapshot),
    },
    snapshotRevision: snapshot.revision,
    stale: false,
    staleReasons: [],
    updatedAt: new Date().toISOString(),
  };
  return { ...group, semanticFingerprint: groupSemanticFingerprint(group) };
}

function normalizeRole(value, index, snapshot) {
  if (!isRecord(value)) throw new AgentAnalysisError(`roles[${index}] must be an object.`);
  const basis = requiredString(value.basis, `roles[${index}].basis`, 30);
  if (!BASES.has(basis)) throw new AgentAnalysisError(`roles[${index}].basis is unsupported.`);
  const evidence = validateEvidence(
    value.evidence,
    snapshot,
    `roles[${index}].evidence`,
    basis !== 'unresolved'
  );
  return {
    nodeId: requiredString(value.nodeId, `roles[${index}].nodeId`, 1_000),
    title: requiredString(value.title, `roles[${index}].title`, 300),
    responsibility: requiredString(value.responsibility, `roles[${index}].responsibility`),
    basis,
    inputs: stringList(value.inputs ?? [], `roles[${index}].inputs`),
    outputs: stringList(value.outputs ?? [], `roles[${index}].outputs`),
    effects: stringList(value.effects ?? [], `roles[${index}].effects`),
    dependencies: stringList(value.dependencies ?? [], `roles[${index}].dependencies`),
    consumers: stringList(value.consumers ?? [], `roles[${index}].consumers`),
    evidence,
    sourceHashes: evidenceHashes(evidence, snapshot),
    snapshotRevision: snapshot.revision,
    stale: false,
    staleReasons: [],
    updatedAt: new Date().toISOString(),
  };
}

function normalizeRelationship(value, index, snapshot) {
  if (!isRecord(value)) throw new AgentAnalysisError(`relationships[${index}] must be an object.`);
  const id = requiredString(value.id, `relationships[${index}].id`, 160);
  if (!RELATIONSHIP_ID.test(id)) {
    throw new AgentAnalysisError(`relationships[${index}].id must use relationship:<stable-slug>.`);
  }
  const type = requiredString(value.type, `relationships[${index}].type`, 30);
  if (!RELATIONSHIP_TYPES.has(type))
    throw new AgentAnalysisError(`relationships[${index}].type is unsupported.`);
  const basis = requiredString(value.basis, `relationships[${index}].basis`, 30);
  if (!BASES.has(basis)) throw new AgentAnalysisError(`relationships[${index}].basis is unsupported.`);
  const evidence = validateEvidence(
    value.evidence,
    snapshot,
    `relationships[${index}].evidence`,
    basis !== 'unresolved'
  );
  const contractSides = normalizeContractSides(
    value.contractSides,
    evidence,
    snapshot,
    `relationships[${index}].contractSides`
  );
  if (contractSides && type === 'import') {
    throw new AgentAnalysisError(
      `relationships[${index}].contractSides describes a communication contract and cannot qualify an import relationship.`
    );
  }
  const sourceId = requiredString(value.sourceId, `relationships[${index}].sourceId`, 1_000);
  const targetId =
    value.targetId === undefined || value.targetId === null
      ? null
      : requiredString(value.targetId, `relationships[${index}].targetId`, 1_000);
  const targetStatus = value.targetStatus === undefined
    ? (targetId ? '' : 'unresolved')
    : requiredString(value.targetStatus, `relationships[${index}].targetStatus`, 30);
  if (targetId && targetStatus)
    throw new AgentAnalysisError(`relationships[${index}].targetStatus is only valid without targetId.`);
  if (!targetId && targetStatus !== 'unresolved')
    throw new AgentAnalysisError(`relationships[${index}].targetStatus must be unresolved without targetId.`);
  if (!targetId) {
    const clientExpectation = type === 'api' && contractSides?.source && !contractSides.target;
    const unresolvedProducer = ['event', 'data-access'].includes(type) && targetStatus === 'unresolved' &&
      evidence.length > 0 && contractSides?.source && !contractSides.target;
    if (!clientExpectation && !unresolvedProducer) {
      throw new AgentAnalysisError(
        `relationships[${index}] without targetId must be a source-backed client, event, or data-access expectation with no target claim.`
      );
    }
  }
  return {
    id,
    sourceId,
    targetId,
    ...(!targetId ? { targetStatus } : {}),
    type,
    operation: optionalString(value.operation, `relationships[${index}].operation`, 500),
    mechanism: optionalString(value.mechanism, `relationships[${index}].mechanism`, 300),
    description: requiredString(value.description, `relationships[${index}].description`),
    basis,
    inputs: stringList(value.inputs ?? [], `relationships[${index}].inputs`),
    outputs: stringList(value.outputs ?? [], `relationships[${index}].outputs`),
    effects: stringList(value.effects ?? [], `relationships[${index}].effects`),
    errors: stringList(value.errors ?? [], `relationships[${index}].errors`),
    ...(contractSides ? { contractSides } : {}),
    evidence,
    sourceHashes: evidenceHashes(evidence, snapshot),
    snapshotRevision: snapshot.revision,
    stale: false,
    staleReasons: [],
    updatedAt: new Date().toISOString(),
  };
}

function diagramEvidenceIndex(value, field, evidence) {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value < 0 || value >= evidence.length)
    throw new AgentAnalysisError(`${field} must identify one diagram evidence reference.`);
  return value;
}

function normalizeDiagramMember(value, field, evidence, node = false) {
  if (!isRecord(value)) throw new AgentAnalysisError(`${field} must be an object.`);
  const id = requiredString(value.id, `${field}.id`, 120);
  if (!DIAGRAM_MEMBER_ID.test(id))
    throw new AgentAnalysisError(`${field}.id must be a stable lowercase slug.`);
  return {
    id,
    label:requiredString(value.label, `${field}.label`, 300),
    ...(!node ? { source:requiredString(value.source, `${field}.source`, 120),
      target:requiredString(value.target, `${field}.target`, 120) } : {}),
    ...(value.kind ? {kind:requiredString(value.kind, `${field}.kind`, 80)} : {}),
    ...(value.detail ? {detail:requiredString(value.detail, `${field}.detail`, 2_000)} : {}),
    ...(node && value.members !== undefined
      ? {members:stringList(value.members, `${field}.members`, 30)} : {}),
    ...(value.evidenceIndex !== undefined
      ? {evidenceIndex:diagramEvidenceIndex(value.evidenceIndex, `${field}.evidenceIndex`, evidence)} : {}),
  };
}

function normalizeDiagram(value, index, snapshot) {
  const field = `diagrams[${index}]`;
  if (!isRecord(value)) throw new AgentAnalysisError(`${field} must be an object.`);
  if (Buffer.byteLength(JSON.stringify(value)) > 128 * 1024)
    throw new AgentAnalysisError(`${field} exceeds 128 KiB. Split it into smaller diagrams.`);
  const id = requiredString(value.id, `${field}.id`, 160);
  if (!DIAGRAM_ID.test(id)) throw new AgentAnalysisError(`${field}.id must use diagram:<stable-slug>.`);
  const kind = requiredString(value.kind, `${field}.kind`, 40);
  if (!DIAGRAM_KINDS.has(kind)) throw new AgentAnalysisError(`${field}.kind is unsupported.`);
  const basis = requiredString(value.basis, `${field}.basis`, 30);
  if (!['documented', 'inferred'].includes(basis))
    throw new AgentAnalysisError(`${field}.basis must be documented or inferred.`);
  const evidence = validateEvidence(value.evidence, snapshot, `${field}.evidence`);
  if (evidence.length > 30) throw new AgentAnalysisError(`${field}.evidence has at most 30 references.`);
  if (!Array.isArray(value.nodes) || value.nodes.length === 0 || value.nodes.length > 40)
    throw new AgentAnalysisError(`${field}.nodes must contain 1 to 40 nodes.`);
  if (!Array.isArray(value.edges) || value.edges.length > 80)
    throw new AgentAnalysisError(`${field}.edges must contain at most 80 edges.`);
  const nodes = value.nodes.map((item, itemIndex) =>
    normalizeDiagramMember(item, `${field}.nodes[${itemIndex}]`, evidence, true));
  const edges = value.edges.map((item, itemIndex) =>
    normalizeDiagramMember(item, `${field}.edges[${itemIndex}]`, evidence));
  const ids = new Set();
  for (const item of [...nodes, ...edges]) {
    if (ids.has(item.id)) throw new AgentAnalysisError(`${field} contains duplicate local ID ${item.id}.`);
    ids.add(item.id);
  }
  const nodeIds = new Set(nodes.map(item => item.id));
  const missing = edges.find(edge => !nodeIds.has(edge.source) || !nodeIds.has(edge.target));
  if (missing) throw new AgentAnalysisError(`${field}.edges must connect diagram-local node IDs.`);
  return {
    id, kind, title:requiredString(value.title, `${field}.title`, 300), basis,
    nodes, edges, notes:stringList(value.notes ?? [], `${field}.notes`, 20), evidence,
    sourceHashes:evidenceHashes(evidence, snapshot), snapshotRevision:snapshot.revision,
    stale:false, staleReasons:[], updatedAt:new Date().toISOString(),
  };
}

function relationshipSemanticFingerprint(record) {
  return hash(
    compactDefined({
      sourceId: record.sourceId,
      targetId: record.targetId,
      targetStatus: record.targetStatus,
      type: record.type,
      operation: record.operation,
      mechanism: record.mechanism,
      description: record.description,
      basis: record.basis,
      inputs: record.inputs,
      outputs: record.outputs,
      effects: record.effects,
      errors: record.errors,
      contractSides: record.contractSides,
      evidence: record.evidence,
    })
  );
}

function ruleFingerprint(entry, partial = false) {
  return hash([entry.rule, ...(partial ? [] : [entry.evaluation.included, entry.evaluation.excluded]),
    ...(entry.authorityReview?.length ? [entry.authorityReview] : [])]);
}

function assessmentId(value) {
  return value.scope === 'files'
    ? 'partial:' + hash([value.ruleId.trim(), sort(unique(value.fileIds.map(id => id.trim())))])
    : value.ruleId.trim();
}

export function assessedFiles(assessments, ruleId) {
  return new Set(assessments.filter(item => item.ruleId === ruleId && !item.stale &&
    ['violation-found', 'no-violation-found'].includes(item.assessment)).flatMap(item => item.fileIds));
}

export function selectedExclusion(entry, ids) {
  const item = entry.evaluation.scope?.find(row => row.status === 'excluded' && ids.has(row.fileId));
  return item && {fileId:item.fileId, reason:item.reason};
}

function normalizeAssessment(value, index, snapshot, rules, structure) {
  if (!isRecord(value)) throw new AgentAnalysisError(`assessments[${index}] must be an object.`);
  const ruleId = requiredString(value.ruleId, `assessments[${index}].ruleId`, 200);
  const entry = rules.find((candidate) => candidate.rule.id === ruleId);
  if (!entry) throw new AgentAnalysisError(`assessments[${index}] names an unknown rule ID.`);
  if (entry.stale) {
    throw new AgentAnalysisError(
      `assessments[${index}] cannot evaluate a stale rule. Refresh or repair the rule first.`
    );
  }
  const fileIds = sort(unique(stringList(value.fileIds, `assessments[${index}].fileIds`, 20_000)));
  const partial = value.scope === 'files';
  if (partial) {
    const included = new Set(entry.evaluation.included);
    if (!fileIds.length || !fileIds.every(id => included.has(id)))
      throw new AgentAnalysisError('A partial assessment requires files inside the governed scope.');
  } else if (value.scope !== undefined && !['rule','repository'].includes(value.scope)) {
    throw new AgentAnalysisError('Assessment scope must be files, rule or repository.');
  } else if (JSON.stringify(fileIds) !== JSON.stringify(sort(entry.evaluation.included))) {
    throw new AgentAnalysisError(
      `assessments[${index}].fileIds must exactly match the rule's resolved included scope.`
    );
  }
  const assessment = requiredString(value.assessment, `assessments[${index}].assessment`, 80);
  if (!ASSESSMENTS.has(assessment)) {
    throw new AgentAnalysisError(`assessments[${index}].assessment is unsupported.`);
  }
  const evidence = validateEvidence(
    value.evidence,
    snapshot,
    `assessments[${index}].evidence`,
    !['not-evaluated', 'unresolved'].includes(assessment)
  );
  return {
    id: assessmentId({ruleId, fileIds, scope:value.scope}),
    scope: value.scope ?? 'rule',
    ...(value.scope !== 'repository' && {
      assessmentFingerprint: structure.fingerprint(structuralDependencyIds({evidence}, fileIds)),
    }),
    ruleId,
    fileIds,
    assessment,
    reasoning: requiredString(value.reasoning, `assessments[${index}].reasoning`),
    uncertainty: optionalString(value.uncertainty, `assessments[${index}].uncertainty`),
    evidence,
    sourceHashes: evidenceHashes(evidence, snapshot),
    ruleFingerprint: ruleFingerprint(entry, partial),
    snapshotRevision: snapshot.revision,
    stale: false,
    staleReasons: [],
    updatedAt: new Date().toISOString(),
  };
}

function normalizeEvidenceLink(value, index, snapshot, rules) {
  const field = `evidenceLinks[${index}]`;
  if (!isRecord(value)) throw new AgentAnalysisError(`${field} must be an object.`);
  const id = requiredString(value.id, `${field}.id`, 160);
  if (!EVIDENCE_LINK_ID.test(id))
    throw new AgentAnalysisError(`${field}.id must use evidence:<stable-slug>.`);
  const kind = requiredString(value.kind, `${field}.kind`, 40);
  if (!EVIDENCE_LINK_KINDS.has(kind))
    throw new AgentAnalysisError(`${field}.kind is unsupported.`);
  const nodeId = requiredString(value.nodeId, `${field}.nodeId`, 1_000);
  const ruleIds = unique(stringList(value.ruleIds ?? [], `${field}.ruleIds`, 100));
  const knownRules = new Set(rules.map((entry) => entry.rule.id));
  const unknownRule = ruleIds.find((ruleId) => !knownRules.has(ruleId));
  if (unknownRule)
    throw new AgentAnalysisError(`${field}.ruleIds names an unknown rule ID: ${unknownRule}.`);
  const staleRule = ruleIds.find(
    (ruleId) => rules.find((entry) => entry.rule.id === ruleId)?.stale
  );
  if (staleRule)
    throw new AgentAnalysisError(
      `${field}.ruleIds cannot cite stale rule ${staleRule}. Refresh or repair the rule first.`
    );
  const evidence = validateEvidence(value.evidence, snapshot, `${field}.evidence`);
  const common = {
    id,
    kind,
    nodeId,
    ruleIds,
    title: requiredString(value.title, `${field}.title`, 300),
    description: requiredString(value.description, `${field}.description`),
    evidence,
    sourceHashes: evidenceHashes(evidence, snapshot),
    ruleFingerprints: Object.fromEntries(
      ruleIds.map((ruleId) => {
        const entry = rules.find((candidate) => candidate.rule.id === ruleId);
        return [ruleId, ruleFingerprint(entry)];
      })
    ),
    snapshotRevision: snapshot.revision,
    stale: false,
    staleReasons: [],
    updatedAt: new Date().toISOString(),
  };
  if (kind === 'test-assertion') {
    const assertionRef = validateReference(value.assertionRef, snapshot, `${field}.assertionRef`);
    const implementationRef = validateReference(
      value.implementationRef,
      snapshot,
      `${field}.implementationRef`
    );
    if (!evidenceContains(evidence, assertionRef) || !evidenceContains(evidence, implementationRef))
      throw new AgentAnalysisError(
        `${field}.evidence must include the exact assertionRef and implementationRef ranges.`
      );
    return {
      ...common,
      testCase: requiredString(value.testCase, `${field}.testCase`, 500),
      assertionRef,
      implementationRef,
    };
  }
  const classification = requiredString(value.classification, `${field}.classification`, 40);
  if (!GUIDANCE_CLASSIFICATIONS.has(classification))
    throw new AgentAnalysisError(`${field}.classification is unsupported.`);
  const passageRef = validateReference(value.passageRef, snapshot, `${field}.passageRef`);
  const authorityRef =
    value.authorityRef === undefined
      ? undefined
      : validateReference(value.authorityRef, snapshot, `${field}.authorityRef`);
  const implementationRef =
    value.implementationRef === undefined
      ? undefined
      : validateReference(value.implementationRef, snapshot, `${field}.implementationRef`);
  const disagreement = optionalString(value.disagreement, `${field}.disagreement`);
  if (!evidenceContains(evidence, passageRef))
    throw new AgentAnalysisError(`${field}.evidence must include the exact passageRef range.`);
  if (classification === 'current-requirement' && !authorityRef)
    throw new AgentAnalysisError(
      `${field}.authorityRef is required for current-requirement guidance.`
    );
  for (const [name, reference] of [
    ['authorityRef', authorityRef],
    ['implementationRef', implementationRef],
  ]) {
    if (reference && !evidenceContains(evidence, reference))
      throw new AgentAnalysisError(`${field}.evidence must include the exact ${name} range.`);
  }
  if (disagreement && !implementationRef)
    throw new AgentAnalysisError(
      `${field}.implementationRef is required when disagreement is recorded.`
    );
  return {
    ...common,
    classification,
    passageRef,
    ...(authorityRef && { authorityRef }),
    ...(implementationRef && { implementationRef }),
    ...(disagreement && { disagreement }),
  };
}

function mergeBy(records, updates, key) {
  if (!Array.isArray(updates) || updates.length === 0) return records;
  const merged = new Map(records.map((record) => [record[key], record]));
  const keys = new Set();
  for (const update of updates) {
    if (keys.has(update[key])) throw new AgentAnalysisError(`Duplicate update for ${update[key]}.`);
    keys.add(update[key]);
    merged.set(update[key], update);
  }
  return [...merged.values()];
}

const REMOVAL_KEYS = {
  groups: 'id',
  roles: 'nodeId',
  relationships: 'id',
  assessments: 'id',
  evidenceLinks: 'id',
  diagrams: 'id',
};

function normalizeRemovals(value, current) {
  const removals = Object.fromEntries(Object.keys(REMOVAL_KEYS).map((key) => [key, new Set()]));
  if (value === undefined) return removals;
  if (!isRecord(value)) throw new AgentAnalysisError('remove must be an object when supplied.');
  const unknown = Object.keys(value).filter((key) => !Object.hasOwn(REMOVAL_KEYS, key));
  if (unknown.length) throw new AgentAnalysisError(`remove contains unsupported field ${unknown[0]}.`);
  for (const [collection, key] of Object.entries(REMOVAL_KEYS)) {
    if (!(collection in value)) continue;
    const ids = unique(stringList(value[collection], `remove.${collection}`, 1_000));
    const known = new Set((current[collection] ?? []).map((record) => record[key]));
    const missing = ids.find((id) => !known.has(id));
    if (missing) throw new AgentAnalysisError(`remove.${collection} names unknown stored ID ${missing}.`);
    removals[collection] = new Set(ids);
  }
  return removals;
}

function withoutRemoved(records, removed, key) {
  return (records ?? []).filter((record) => !removed.has(record[key]));
}

function validateRemovedGroupReferences(analysis, removedGroupIds) {
  const finalGroups = new Set(analysis.groups.map((group) => group.id));
  for (const groupId of removedGroupIds) {
    if (finalGroups.has(groupId)) continue;
    const child = analysis.groups.find((group) => group.parentId === groupId);
    const role = analysis.roles.find((record) => record.nodeId === groupId);
    const relationship = analysis.relationships.find(
      (record) => record.sourceId === groupId || record.targetId === groupId
    );
    const evidenceLink = analysis.evidenceLinks.find((record) => record.nodeId === groupId);
    const reference = child?.id ?? role?.nodeId ?? relationship?.id ?? evidenceLink?.id;
    if (reference) {
      throw new AgentAnalysisError(
        `Group ${groupId} is still referenced by ${reference}. Remove or replace every typed reference in the same update.`
      );
    }
  }
}

function validateRemovedRelationshipReferences(analysis, removedRelationshipIds) {
  const finalRelationships = new Set(analysis.relationships.map((record) => record.id));
  for (const relationshipId of removedRelationshipIds) {
    if (finalRelationships.has(relationshipId)) continue;
    const relationship = analysis.relationships.find(
      (record) => record.sourceId === relationshipId || record.targetId === relationshipId
    );
    const evidenceLink = analysis.evidenceLinks.find(
      (record) => record.nodeId === relationshipId
    );
    const reference = relationship?.id ?? evidenceLink?.id;
    if (reference)
      throw new AgentAnalysisError(
        `Relationship ${relationshipId} is still referenced by ${reference}. Remove or replace every typed reference in the same update.`
      );
  }
}

function validateGroupHierarchy(groups) {
  const byId = new Map();
  for (const group of groups) {
    if (byId.has(group.id)) throw new AgentAnalysisError(`Duplicate semantic group ID ${group.id}.`);
    byId.set(group.id, group);
  }
  for (const group of groups) {
    if (group.parentId !== 'repository' && !byId.has(group.parentId)) {
      throw new AgentAnalysisError(`Group ${group.id} has an unknown parent ${group.parentId}.`);
    }
    const visited = new Set([group.id]);
    let parentId = group.parentId;
    while (parentId !== 'repository') {
      if (visited.has(parentId))
        throw new AgentAnalysisError(`Group ${group.id} creates a containment cycle.`);
      visited.add(parentId);
      const parent = byId.get(parentId);
      if (!parent) throw new AgentAnalysisError(`Group ${group.id} has an unknown ancestor ${parentId}.`);
      parentId = parent.parentId;
    }
    if (group.parentId !== 'repository') {
      const parentFiles = new Set(byId.get(group.parentId).fileIds);
      if (group.fileIds.some((fileId) => !parentFiles.has(fileId))) {
        throw new AgentAnalysisError(`Group ${group.id} contains files outside its parent group.`);
      }
    }
  }
  const siblings = new Map();
  for (const group of groups) {
    const claimed = siblings.get(group.parentId) ?? new Map();
    for (const fileId of group.fileIds) {
      const owner = claimed.get(fileId);
      if (owner) {
        throw new AgentAnalysisError(
          `Groups ${owner} and ${group.id} ambiguously assign the same file under ${group.parentId}.`
        );
      }
      claimed.set(fileId, group.id);
    }
    siblings.set(group.parentId, claimed);
  }
}

function validateEndpoints(analysis, snapshot) {
  const ids = knownStructuralIds(snapshot);
  const endpoints = knownEndpointIds(snapshot, analysis);
  const ambiguous = ambiguousSymbolIds(snapshot);
  const uncertifiable = incompleteInventory(snapshot) ? broadStructuralIds(snapshot) : new Set();
  for (const group of analysis.groups.filter((record) => !record.stale)) ids.add(group.id);
  for (const relationship of analysis.relationships.filter((record) => !record.stale))
    ids.add(relationship.id);
  for (const role of analysis.roles.filter((record) => !record.stale)) {
    if (!ids.has(role.nodeId)) throw new AgentAnalysisError(`Role names an unknown node ${role.nodeId}.`);
    if (ambiguous.has(role.nodeId)) {
      throw new AgentAnalysisError(`Role names ambiguous structural node ${role.nodeId}. Rescan and select its stable ID.`);
    }
    if (uncertifiable.has(role.nodeId)) {
      throw new AgentAnalysisError(
        `Role ${role.nodeId} describes a broad area whose membership is incomplete. Narrow the scan or select an inventoried file, symbol, or semantic group.`
      );
    }
  }
  for (const relationship of analysis.relationships.filter((record) => !record.stale)) {
    if (!endpoints.has(relationship.sourceId) || (relationship.targetId && !endpoints.has(relationship.targetId))) {
      throw new AgentAnalysisError(`Relationship ${relationship.id} names an unknown endpoint.`);
    }
    if (relationship.targetId && relationship.sourceId === relationship.targetId) {
      throw new AgentAnalysisError(`Relationship ${relationship.id} must connect two different nodes.`);
    }
    if (
      ambiguous.has(relationship.sourceId) ||
      (relationship.targetId && ambiguous.has(relationship.targetId))
    ) {
      throw new AgentAnalysisError(
        `Relationship ${relationship.id} names an ambiguous structural endpoint. Rescan and select stable IDs.`
      );
    }
    if (
      uncertifiable.has(relationship.sourceId) ||
      (relationship.targetId && uncertifiable.has(relationship.targetId))
    ) {
      throw new AgentAnalysisError(
        `Relationship ${relationship.id} uses a broad area whose membership is incomplete. Narrow the scan or use inventoried endpoints.`
      );
    }
  }
  for (const link of analysis.evidenceLinks.filter((record) => !record.stale)) {
    if (!ids.has(link.nodeId))
      throw new AgentAnalysisError(`Evidence link ${link.id} names an unknown node ${link.nodeId}.`);
    if (ambiguous.has(link.nodeId))
      throw new AgentAnalysisError(
        `Evidence link ${link.id} names an ambiguous structural node. Rescan and select its stable ID.`
      );
    if (uncertifiable.has(link.nodeId))
      throw new AgentAnalysisError(
        `Evidence link ${link.id} describes a broad area whose membership is incomplete. Narrow the scan or use an inventoried node.`
      );
  }
}

function supportingFiles(analysis, snapshot, nodeId) {
  if (nodeId === 'repository') return snapshot.files;
  const direct = fileForNode(snapshot, nodeId);
  if (direct) return [direct];
  const directoryMembers = directoryFiles(snapshot, nodeId);
  if (directoryMembers.length) return directoryMembers;
  const relationship = analysis.relationships.find((record) => record.id === nodeId);
  if (relationship) {
    const endpointIds = new Set(
      [relationship.sourceId, relationship.targetId].filter(Boolean).flatMap((endpointId) =>
        supportingFiles(analysis, snapshot, endpointId).map((file) => file.id)
      )
    );
    return snapshot.files.filter((file) => endpointIds.has(file.id));
  }
  const memberIds =
    analysis.groups.find((group) => group.id === nodeId)?.fileIds ??
    snapshot.components.find((component) => component.id === nodeId)?.fileIds ??
    snapshot.packages?.find((pkg) => pkg.id === nodeId)?.fileIds ??
    [];
  const members = new Set(memberIds);
  return snapshot.files.filter((file) => members.has(file.id));
}

function structuralEdgeFacts(edge) {
  const { moduleLoad, bindings, ...facts } = edge;
  delete facts.moduleLoadReason;
  const legacyLoad = edge.typeOnly === true ? 'erased' : 'runtime';
  return compactDefined({
    ...facts,
    ...(moduleLoad && moduleLoad !== legacyLoad ? { moduleLoad } : {}),
    ...(Array.isArray(bindings)
      ? {
          bindings: bindings.map(({ explicitTypeOnly, ...binding }) => compactDefined(binding)),
        }
      : {}),
  });
}

function symbolDependencyState(snapshot) {
  const symbols = new Map();
  const ambiguous = ambiguousSymbolIds(snapshot);
  for (const file of snapshot.files) {
    for (const symbol of file.symbols ?? []) {
      if (ambiguous.has(symbol.id)) continue;
      symbols.set(
        symbol.id,
        hash(
          compactDefined({
            id: symbol.id,
            name: symbol.name,
            qualifiedName: symbol.qualifiedName,
            kind: symbol.kind,
            parentId: symbol.parentId,
            signature: symbol.signature,
            inputs: symbol.inputs,
            parameters: symbol.parameters,
            output: symbol.output,
            returnType: symbol.returnType,
            declaredCallableType: symbol.declaredCallableType,
            line: symbol.line,
            startLine: symbol.startLine,
            endLine: symbol.endLine,
          })
        )
      );
      for (const alias of symbol.aliases ?? []) symbols.set(alias, symbols.get(symbol.id));
    }
  }
  return {
    ambiguous,
    stamp: (endpointIds) =>
      Object.fromEntries(
        unique(endpointIds)
          .filter((id) => symbols.has(id))
          .sort()
          .map((id) => [id, symbols.get(id)])
      ),
  };
}

function createStructuralDependencyState(analysis, snapshot, legacy = false) {
  const filesById = new Map(snapshot.files.map(file => [file.id, file]));
  const edges = new Map(snapshot.edges.map((edge) => [edge.id, edge]));
  const relationships = legacy
    ? null
    : new Map(
        (analysis.relationships ?? []).map((relationship) => [relationship.id, relationship])
      );
  const packageFacts = new Map(
    (snapshot.packages ?? []).map((pkg) => {
      const { fileIds, ...applicableFacts } = pkg;
      return [pkg.id, legacy ? applicableFacts : compactDefined(applicableFacts)];
    })
  );
  const incident = new Map();
  for (const edge of snapshot.edges) {
    for (const fileId of unique([edge.sourceId, edge.targetId].filter(Boolean))) {
      const records = incident.get(fileId) ?? [];
      records.push(legacy ? edge : structuralEdgeFacts(edge));
      incident.set(fileId, records);
    }
  }
  const fileFingerprints = new Map();
  const fileFingerprint = (file) => {
    if (fileFingerprints.has(file.id)) return fileFingerprints.get(file.id);
    const fingerprint = hash([
      file.id,
      file.supported,
      file.analysisStatus,
      file.analysisComplete,
      file.dependenciesConfigComplete,
      file.configContext,
      file.exports,
      file.parseDiagnostics,
      [...(incident.get(file.id) ?? [])].sort((left, right) => left.id.localeCompare(right.id)),
    ]);
    fileFingerprints.set(file.id, fingerprint);
    return fingerprint;
  };
  const nodeFingerprints = new Map();
  const nodeFingerprint = (nodeId) => {
    if (nodeFingerprints.has(nodeId)) return nodeFingerprints.get(nodeId);
    const edge = edges.get(nodeId);
    const relationship = relationships?.get(nodeId);
    const applicablePackageFacts =
      nodeId === 'repository'
        ? [...packageFacts].sort(([left], [right]) => left.localeCompare(right))
        : (packageFacts.get(nodeId) ?? null);
    const fingerprint = edge
      ? hash(['edge', legacy ? edge : structuralEdgeFacts(edge)])
      : relationship
        ? hash([
            'relationship',
            compactDefined({
              id: relationship.id,
              sourceId: relationship.sourceId,
              targetId: relationship.targetId,
              targetStatus: relationship.targetStatus,
              type: relationship.type,
              operation: relationship.operation,
              mechanism: relationship.mechanism,
              description: relationship.description,
              basis: relationship.basis,
              inputs: relationship.inputs,
              outputs: relationship.outputs,
              effects: relationship.effects,
              errors: relationship.errors,
              contractSides: relationship.contractSides,
              evidence: relationship.evidence,
              stale: relationship.stale,
            }),
            supportingFiles(analysis, snapshot, nodeId)
              .filter(file => legacy || analysisRelevantFile(file))
              .map((file) => [file.id, fileFingerprint(file)])
              .sort((left, right) => left[0].localeCompare(right[0])),
          ])
      : hash([
          'node',
          nodeId,
          applicablePackageFacts,
          (filesById.has(nodeId) ? [filesById.get(nodeId)] : supportingFiles(analysis, snapshot, nodeId))
            .filter(file => legacy || analysisRelevantFile(file))
            .map((file) => [file.id, fileFingerprint(file)])
            .sort((left, right) => left[0].localeCompare(right[0])),
        ]);
    nodeFingerprints.set(nodeId, fingerprint);
    return fingerprint;
  };
  return {
    fingerprint: ids => hash(unique(ids).sort().map(id => [id, filesById.get(id)?.hash, nodeFingerprint(id)])),
    stamp: (endpointIds) =>
      Object.fromEntries(
        unique(endpointIds)
          .sort()
          .map((nodeId) => [nodeId, nodeFingerprint(nodeId)])
      ),
  };
}

// Citations can depend on their own resolved imports. They do not extend endpoint membership.
function structuralDependencyIds(record, endpointIds) {
  return [...endpointIds, ...(record.evidence ?? []).map(reference => reference.fileId)];
}

function attachEndpointProvenance(
  analysis,
  snapshot,
  updatedRoleIds,
  updatedRelationshipIds,
  updatedEvidenceLinkIds
) {
  if (
    updatedRoleIds.size === 0 &&
    updatedRelationshipIds.size === 0 &&
    updatedEvidenceLinkIds.size === 0
  ) return analysis;
  const semanticNodes = membershipDependencyState(analysis, snapshot);
  const structuralNodes = createStructuralDependencyState(analysis, snapshot);
  const symbolNodes = symbolDependencyState(snapshot);
  const addFiles = (record, files, endpointIds) => ({
    ...record,
    sourceHashes: {
      ...(record.sourceHashes ?? {}),
      ...Object.fromEntries(files.filter(analysisRelevantFile).map((file) => [file.id, file.hash])),
    },
    semanticDependencies: Object.fromEntries(
      endpointIds
        .filter((id) => semanticNodes.has(id))
        .map((id) => [id, semanticNodes.get(id).semanticFingerprint])
    ),
    structuralDependencies: structuralNodes.stamp(structuralDependencyIds(record, endpointIds)),
    symbolDependencies: symbolNodes.stamp(endpointIds),
  });
  return {
    ...analysis,
    roles: analysis.roles.map((role) =>
      role.stale || !updatedRoleIds.has(role.nodeId)
        ? role
        : addFiles(role, supportingFiles(analysis, snapshot, role.nodeId), [role.nodeId])
    ),
    relationships: analysis.relationships.map((relationship) =>
      relationship.stale || !updatedRelationshipIds.has(relationship.id)
        ? relationship
        : addFiles(
            relationship,
            [
              ...supportingFiles(analysis, snapshot, relationship.sourceId),
              ...(relationship.targetId
                ? supportingFiles(analysis, snapshot, relationship.targetId)
                : []),
            ],
            [relationship.sourceId, relationship.targetId].filter(Boolean)
          )
    ),
    evidenceLinks: analysis.evidenceLinks.map((link) =>
      link.stale || !updatedEvidenceLinkIds.has(link.id)
        ? link
        : addFiles(link, supportingFiles(analysis, snapshot, link.nodeId), [link.nodeId])
    ),
  };
}

export function validateAndMergeAgentAnalysis({ snapshot, rules, current, update, expected }) {
  if (!isRecord(update)) throw new AgentAnalysisError('update must be an object.');
  if (update.schemaVersion !== AGENT_ANALYSIS_SCHEMA_VERSION) {
    throw new AgentAnalysisError('Unsupported agent analysis schemaVersion.');
  }
  if (update.repositoryId !== expected.repositoryId) {
    throw new AgentAnalysisError('The update belongs to a different repository.', 'ANALYSIS_CONFLICT');
  }
  if (update.snapshotRevision !== snapshot.revision) {
    throw new AgentAnalysisError(
      'The structural snapshot changed. Refresh context and resubmit.',
      'SNAPSHOT_STALE'
    );
  }
  if (update.stateRevision !== expected.stateRevision) {
    throw new AgentAnalysisError(
      'Workspace state changed. Read current context and resubmit.',
      'STATE_STALE'
    );
  }
  for (const field of ['groups', 'roles', 'relationships', 'assessments', 'evidenceLinks', 'diagrams']) {
    if (field in update && !Array.isArray(update[field])) {
      throw new AgentAnalysisError(`${field} must be an array when supplied.`);
    }
  }
  // Original whole-rule assessments used ruleId as their storage key.
  const stored = (current.assessments ?? []).map(item => item.id ? item : {...item, id:item.ruleId});
  const removals = normalizeRemovals(update.remove, {...current, assessments:stored});
  const groups = update.groups?.map((item, index) => normalizeGroup(item, index, snapshot));
  const roles = update.roles?.map((item, index) => normalizeRole(item, index, snapshot));
  const relationships = update.relationships?.map((item, index) =>
    normalizeRelationship(item, index, snapshot)
  );
  const structure = update.assessments?.some(item => item?.scope !== 'repository')
    ? createStructuralDependencyState(current, snapshot) : null;
  const assessments = update.assessments?.map((item, index) =>
    normalizeAssessment(item, index, snapshot, rules, structure)
  );
  const evidenceLinks = update.evidenceLinks?.map((item, index) =>
    normalizeEvidenceLink(item, index, snapshot, rules)
  );
  const diagrams = update.diagrams?.map((item, index) => normalizeDiagram(item, index, snapshot));
  if ((diagrams?.length ?? 0) > 20)
    throw new AgentAnalysisError('diagrams must contain at most 20 records per update.');
  const updatedRoleIds = new Set((roles ?? []).map((role) => role.nodeId));
  const updatedRelationshipIds = new Set((relationships ?? []).map((relationship) => relationship.id));
  const updatedEvidenceLinkIds = new Set((evidenceLinks ?? []).map((link) => link.id));
  const previousGroups = new Map((current.groups ?? []).map((group) => [group.id, group]));
  const changedGroupIds = new Set(
    (groups ?? [])
      .filter((group) => {
        const previous = previousGroups.get(group.id);
        return previous && groupSemanticFingerprint(previous) !== group.semanticFingerprint;
      })
      .map((group) => group.id)
  );
  const previousRelationships = new Map(
    (current.relationships ?? []).map((relationship) => [relationship.id, relationship])
  );
  const changedRelationshipIds = new Set(
    (relationships ?? [])
      .filter((relationship) => {
        const previous = previousRelationships.get(relationship.id);
        return (
          previous &&
          relationshipSemanticFingerprint(previous) !==
            relationshipSemanticFingerprint(relationship)
        );
      })
      .map((relationship) => relationship.id)
  );
  let analysis = {
    groups: mergeBy(withoutRemoved(current.groups, removals.groups, 'id'), groups, 'id'),
    roles: mergeBy(withoutRemoved(current.roles, removals.roles, 'nodeId'), roles, 'nodeId'),
    relationships: mergeBy(
      withoutRemoved(current.relationships, removals.relationships, 'id'),
      relationships,
      'id'
    ),
    assessments: mergeBy(
      withoutRemoved(stored, removals.assessments, 'id'),
      assessments,
      'id'
    ),
    evidenceLinks: mergeBy(
      withoutRemoved(current.evidenceLinks ?? [], removals.evidenceLinks, 'id'),
      evidenceLinks,
      'id'
    ),
    diagrams: mergeBy(withoutRemoved(current.diagrams ?? [], removals.diagrams, 'id'), diagrams, 'id'),
  };
  if (analysis.diagrams.length > 20)
    throw new AgentAnalysisError('Stored analysis can contain at most 20 diagrams.');
  analysis.roles = analysis.roles.map((role) =>
    !updatedRoleIds.has(role.nodeId) && changedGroupIds.has(role.nodeId)
      ? markRecordStale(role, STALE_REASON.membership)
      : role
  );
  analysis.relationships = analysis.relationships.map((relationship) =>
    !updatedRelationshipIds.has(relationship.id) &&
    (changedGroupIds.has(relationship.sourceId) || changedGroupIds.has(relationship.targetId))
      ? markRecordStale(relationship, STALE_REASON.membership)
      : relationship
  );
  analysis.evidenceLinks = analysis.evidenceLinks.map((link) => {
    if (updatedEvidenceLinkIds.has(link.id)) return link;
    if (changedGroupIds.has(link.nodeId)) return markRecordStale(link, STALE_REASON.membership);
    if (changedRelationshipIds.has(link.nodeId))
      return markRecordStale(link, STALE_REASON.structure);
    return link;
  });
  validateRemovedGroupReferences(analysis, removals.groups);
  validateRemovedRelationshipReferences(analysis, removals.relationships);
  validateGroupHierarchy(analysis.groups.filter((record) => !record.stale));
  validateEndpoints(analysis, snapshot);
  analysis = attachEndpointProvenance(
    analysis,
    snapshot,
    updatedRoleIds,
    updatedRelationshipIds,
    updatedEvidenceLinkIds
  );
  return analysis;
}

export async function verifyAgentAnalysisEvidence(analysis, snapshot, source, update) {
  const selected = update
    ? [
        ...(update.groups ?? []).map((record) => analysis.groups.find((item) => item.id === record.id)),
        ...(update.roles ?? []).map((record) => analysis.roles.find((item) => item.nodeId === record.nodeId)),
        ...(update.relationships ?? []).map((record) =>
          analysis.relationships.find((item) => item.id === record.id)
        ),
        ...(update.assessments ?? []).map((record) =>
          analysis.assessments.find((item) => item.id === assessmentId(record))
        ),
        ...(update.evidenceLinks ?? []).map((record) =>
          analysis.evidenceLinks.find((item) => item.id === record.id)
        ),
        ...(update.diagrams ?? []).map((record) =>
          analysis.diagrams.find((item) => item.id === record.id)
        ),
      ].filter(Boolean)
    : [
        ...analysis.groups,
        ...analysis.roles,
        ...analysis.relationships,
        ...analysis.assessments,
        ...(analysis.evidenceLinks ?? []),
        ...(analysis.diagrams ?? []),
      ];
  const references = [];
  for (const record of selected) {
    if (!record.stale) references.push(...record.evidence);
  }
  const checked = new Set();
  for (const reference of references) {
    const key = `${reference.fileId}:${reference.startLine}:${reference.endLine}`;
    if (checked.has(key)) continue;
    checked.add(key);
    let excerpt;
    try {
      excerpt = await source(reference.fileId, reference.startLine, reference.endLine);
    } catch (error) {
      if (error instanceof AgentAnalysisError) throw error;
      throw new AgentAnalysisError(
        `Evidence ${key} cannot be read from the current snapshot: ${error.message}`
      );
    }
    if (excerpt.startLine !== reference.startLine || excerpt.endLine < reference.endLine) {
      throw new AgentAnalysisError(`Evidence ${key} extends beyond the current source file.`);
    }
  }
}

function hashesCurrent(record, snapshot) {
  if (!isRecord(record.sourceHashes)) return false;
  const files = new Map(snapshot.files.map((file) => [file.id, file]));
  return Object.entries(record.sourceHashes).every(([fileId, value]) => files.get(fileId)?.hash === value);
}

function membershipStamp(state, endpointIds) {
  return Object.fromEntries(
    unique(endpointIds)
      .filter((id) => state.has(id))
      .sort()
      .map((id) => [id, state.get(id).semanticFingerprint])
  );
}

function stampsEqual(left, right) {
  const canonical = (value) =>
    Array.isArray(value)
      ? value
      : Object.fromEntries(
          Object.entries(value ?? {}).sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
        );
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

function originalSnapshotIsProven(record, previousSnapshot) {
  if (!previousSnapshot || !hashesCurrent(record, previousSnapshot)) return false;
  if (record.snapshotRevision) return record.snapshotRevision === previousSnapshot.revision;
  const updatedAt = Date.parse(record.updatedAt);
  const scannedAt = Date.parse(previousSnapshot.scannedAt);
  return (
    Number.isFinite(updatedAt) &&
    Number.isFinite(scannedAt) &&
    updatedAt >= scannedAt &&
    updatedAt <= Date.now() + 5 * 60 * 1_000
  );
}

function dependencyStatus(record, field, currentStamp, previousStamp, canMigrate) {
  const stored = isRecord(record[field]) ? record[field] : null;
  const expectedKeys = Object.keys(currentStamp).sort();
  const storedKeys = stored ? Object.keys(stored).sort() : [];
  if (stored && stampsEqual(storedKeys, expectedKeys)) {
    return { current: stampsEqual(stored, currentStamp), stamp: stored, migrated: false };
  }
  if (expectedKeys.length === 0) return { current: true, stamp: {}, migrated: false };
  if (previousStamp && canMigrate()) {
    const prior = previousStamp();
    return {
      current: stampsEqual(prior, currentStamp),
      stamp: prior,
      migrated: true,
    };
  }
  return { current: false, stamp: stored, migrated: false };
}

function structuralDependencyStatus(
  record,
  currentStamp,
  previousStamp,
  previousLegacyStamp,
  canMigrate
) {
  const stored = isRecord(record.structuralDependencies) ? record.structuralDependencies : null;
  const expectedKeys = Object.keys(currentStamp).sort();
  const storedKeys = stored ? Object.keys(stored).sort() : [];
  if (stored && stampsEqual(storedKeys, expectedKeys)) {
    if (stampsEqual(stored, currentStamp)) {
      return { current: true, stamp: stored, migrated: false };
    }
    if (previousStamp && previousLegacyStamp && canMigrate()) {
      const legacy = previousLegacyStamp();
      if (stampsEqual(stored, legacy)) {
        const prior = previousStamp();
        if (stampsEqual(prior, currentStamp)) {
          return { current: true, stamp: currentStamp, migrated: true };
        }
      }
    }
    return { current: false, stamp: stored, migrated: false };
  }
  return dependencyStatus(
    record,
    'structuralDependencies',
    currentStamp,
    previousStamp,
    canMigrate
  );
}

export function markAgentAnalysisStale(
  analysis = emptyAgentAnalysis(),
  snapshot,
  rules,
  previousSnapshot = null
) {
  const groups = analysis.groups ?? [];
  const roles = analysis.roles ?? [];
  const relationships = analysis.relationships ?? [];
  const assessments = analysis.assessments ?? [];
  const evidenceLinks = analysis.evidenceLinks ?? [];
  const diagrams = analysis.diagrams ?? [];
  if (
    groups.length === 0 &&
    roles.length === 0 &&
    relationships.length === 0 &&
    assessments.length === 0 &&
    evidenceLinks.length === 0 && diagrams.length === 0
  ) {
    return { groups, roles, relationships, assessments, evidenceLinks, diagrams };
  }
  const structuralIds = knownStructuralIds(snapshot);
  const broadIds = incompleteInventory(snapshot) ? broadStructuralIds(snapshot) : new Set();
  const currentSymbols = symbolDependencyState(snapshot);
  const priorAmbiguousSymbols = previousSnapshot ? ambiguousSymbolIds(previousSnapshot) : new Set();
  const refreshedGroups = groups.map((group) => {
    const semanticFingerprint = groupSemanticFingerprint(group);
    const sourceCurrent = hashesCurrent(group, snapshot);
    const membershipCurrent =
      Array.isArray(group.fileIds) && group.fileIds.every((fileId) => structuralIds.has(fileId));
    const reasons = staleReasons(group, [
      !sourceCurrent && STALE_REASON.source,
      !membershipCurrent && STALE_REASON.membership,
    ]);
    return {
      ...group,
      semanticFingerprint,
      stale: reasons.length > 0,
      staleReasons: reasons,
    };
  });
  const groupState = new Map(refreshedGroups.map((group) => [group.id, group]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const group of refreshedGroups) {
      if (
        !group.stale &&
        group.parentId !== 'repository' &&
        (groupState.get(group.parentId)?.stale ?? true)
      ) {
        Object.assign(group, markRecordStale(group, STALE_REASON.parent));
        changed = true;
      }
    }
  }
  const currentAnalysis = { ...analysis, groups: refreshedGroups };
  const hasEndpointRecords =
    (analysis.roles?.length ?? 0) +
      (analysis.relationships?.length ?? 0) +
      (analysis.evidenceLinks?.length ?? 0) >
    0;
  const semanticState = hasEndpointRecords ? membershipDependencyState(currentAnalysis, snapshot) : null;
  const structuralState = hasEndpointRecords || assessments.some(item => item.assessmentFingerprint)
    ? createStructuralDependencyState(currentAnalysis, snapshot)
    : null;
  let previousSemanticState;
  let previousStructuralState;
  let previousLegacyStructuralState;
  let previousSymbolState;
  const previousSemanticStamp = (endpointIds) => {
    previousSemanticState ??= membershipDependencyState(analysis, previousSnapshot);
    return membershipStamp(previousSemanticState, endpointIds);
  };
  const previousStructuralStamp = (endpointIds) => {
    previousStructuralState ??= createStructuralDependencyState(analysis, previousSnapshot);
    return previousStructuralState.stamp(endpointIds);
  };
  const previousLegacyStructuralStamp = (endpointIds) => {
    // Reproduce the pre-normalization stamp exactly before accepting a legacy migration.
    previousLegacyStructuralState ??= createStructuralDependencyState(
      analysis,
      previousSnapshot,
      true
    );
    return previousLegacyStructuralState.stamp(endpointIds);
  };
  const previousSymbolStamp = (endpointIds) => {
    previousSymbolState ??= symbolDependencyState(previousSnapshot);
    return previousSymbolState.stamp(endpointIds);
  };
  const knownIds = new Set([...structuralIds, ...refreshedGroups.map((group) => group.id)]);
  const endpointIds = knownEndpointIds(snapshot, currentAnalysis);
  const refreshRecord = (record, endpointIds, endpointMissing, endpointStale) => {
    let migrationProven;
    const canMigrate = () => {
      migrationProven ??= originalSnapshotIsProven(record, previousSnapshot);
      return migrationProven;
    };
    const semantic = dependencyStatus(
      record,
      'semanticDependencies',
      membershipStamp(semanticState, endpointIds),
      previousSnapshot ? () => previousSemanticStamp(endpointIds) : null,
      canMigrate
    );
    const dependencyIds = structuralDependencyIds(record, endpointIds);
    const structural = structuralDependencyStatus(
      record,
      structuralState.stamp(dependencyIds),
      previousSnapshot ? () => previousStructuralStamp(dependencyIds) : null,
      previousSnapshot ? () => previousLegacyStructuralStamp(dependencyIds) : null,
      canMigrate
    );
    const symbol = dependencyStatus(
      record,
      'symbolDependencies',
      currentSymbols.stamp(endpointIds),
      previousSnapshot ? () => previousSymbolStamp(endpointIds) : null,
      canMigrate
    );
    const migrated = semantic.migrated || structural.migrated || symbol.migrated;
    const endpointAmbiguous = endpointIds.some(
      (id) => currentSymbols.ambiguous.has(id) || priorAmbiguousSymbols.has(id)
    );
    const broadMembershipIncomplete = endpointIds.some((id) => broadIds.has(id));
    const reasons = staleReasons(record, [
      !hashesCurrent(record, snapshot) && STALE_REASON.source,
      endpointMissing && STALE_REASON.missing,
      !semantic.current && STALE_REASON.membership,
      !structural.current && STALE_REASON.structure,
      !symbol.current && STALE_REASON.structure,
      endpointStale && STALE_REASON.parent,
      endpointAmbiguous && STALE_REASON.ambiguous,
      broadMembershipIncomplete && STALE_REASON.incomplete,
    ]);
    return {
      ...record,
      ...(semantic.migrated ? { semanticDependencies: semantic.stamp } : {}),
      ...(structural.migrated ? { structuralDependencies: structural.stamp } : {}),
      ...(symbol.migrated ? { symbolDependencies: symbol.stamp } : {}),
      ...(!record.snapshotRevision && migrated && canMigrate()
        ? { snapshotRevision: previousSnapshot.revision }
        : {}),
      stale: reasons.length > 0,
      staleReasons: reasons,
    };
  };
  const refreshedRoles = roles.map((role) =>
    refreshRecord(
      role,
      [role.nodeId],
      !knownIds.has(role.nodeId),
      Boolean(groupState.get(role.nodeId)?.stale)
    )
  );
  const refreshedRelationships = relationships.map((relationship) =>
    refreshRecord(
      relationship,
      [relationship.sourceId, relationship.targetId].filter(Boolean),
      !endpointIds.has(relationship.sourceId) ||
        (relationship.targetId && !endpointIds.has(relationship.targetId)),
      Boolean(groupState.get(relationship.sourceId)?.stale) ||
        Boolean(relationship.targetId && groupState.get(relationship.targetId)?.stale)
    )
  );
  const relationshipState = new Map(
    refreshedRelationships.map((relationship) => [relationship.id, relationship])
  );
  const ruleMap = new Map(rules.map((entry) => [entry.rule.id, entry]));
  const refreshedAssessments = assessments.map((assessment) => {
    const entry = ruleMap.get(assessment.ruleId);
    const partial = assessment.scope === 'files';
    const included = partial && entry && new Set(entry.evaluation.included);
    const ruleCurrent = entry && !entry.stale && assessment.ruleFingerprint === ruleFingerprint(entry, partial)
      && (!partial || assessment.fileIds.every(id => included.has(id)));
    const snapshotCurrent = assessment.assessmentFingerprint
      ? assessment.assessmentFingerprint === structuralState.fingerprint(structuralDependencyIds(assessment, assessment.fileIds))
      : assessment.snapshotRevision === snapshot.revision;
    const sourceCurrent = hashesCurrent(assessment, snapshot);
    const reasons = staleReasons(assessment, [
      !ruleCurrent && STALE_REASON.rule,
      !snapshotCurrent && STALE_REASON.snapshot,
      !sourceCurrent && STALE_REASON.source,
    ]);
    return {
      ...assessment,
      stale: reasons.length > 0,
      staleReasons: reasons,
    };
  });
  const refreshedEvidenceLinks = evidenceLinks.map((link) => {
    const refreshed = refreshRecord(
      link,
      [link.nodeId],
      !knownIds.has(link.nodeId) && !relationshipState.has(link.nodeId),
      Boolean(groupState.get(link.nodeId)?.stale)
    );
    const ruleCurrent = (link.ruleIds ?? []).every((ruleId) => {
      const entry = ruleMap.get(ruleId);
      return (
        entry &&
        !entry.stale &&
        link.ruleFingerprints?.[ruleId] === ruleFingerprint(entry)
      );
    });
    const reasons = staleReasons(refreshed, [
      relationshipState.get(link.nodeId)?.stale && STALE_REASON.structure,
      !ruleCurrent && STALE_REASON.rule,
    ]);
    return { ...refreshed, stale: reasons.length > 0, staleReasons: reasons };
  });
  const refreshedDiagrams = diagrams.map((diagram) => {
    const reasons = staleReasons(diagram, [
      !hashesCurrent(diagram, snapshot) && STALE_REASON.source,
    ]);
    return {...diagram, stale:reasons.length > 0, staleReasons:reasons};
  });
  return {
    groups: refreshedGroups,
    roles: refreshedRoles,
    relationships: refreshedRelationships,
    assessments: refreshedAssessments,
    evidenceLinks: refreshedEvidenceLinks,
    diagrams: refreshedDiagrams,
  };
}

export function resolveAgentSelection(snapshot, analysis, selection) {
  if (!isRecord(selection)) throw new AgentAnalysisError('selection must be an object.');
  let kind = requiredString(selection.kind, 'selection.kind', 40);
  const id = requiredString(selection.id, 'selection.id', 1_000);
  if (kind === 'auto') {
    if (id === 'repository') kind = 'repository';
    else if (id.startsWith('group:')) kind = 'group';
    else if (id.startsWith('directory:')) kind = 'directory';
    else if (id.startsWith('component:')) kind = 'component';
    else if (id.startsWith('package:')) kind = 'package';
    else if (id.startsWith('file:')) kind = 'file';
    else if (id.startsWith('symbol:')) kind = 'symbol';
    else if (id.startsWith('edge:')) kind = 'edge';
    else if (id.startsWith('relationship:')) kind = 'relationship';
    else if (id.startsWith('external:')) kind = 'external';
  }
  if (kind === 'repository' && id === 'repository') {
    return {
      kind,
      id,
      title: snapshot.name,
      fileIds: snapshot.files.map((file) => file.id),
    };
  }
  if (kind === 'group') {
    const group = analysis.groups.find((candidate) => candidate.id === id);
    if (group) return { kind, id, title: group.title, fileIds: group.fileIds };
  }
  if (kind === 'directory' && id.startsWith('directory:')) {
    const directory = directoryPathFromId(id);
    const parts = directory.split('/');
    const fileIds = directoryFiles(snapshot, id).map((file) => file.id);
    if (fileIds.length) {
      return {
        kind,
        id,
        title: parts.at(-1),
        path: directory,
        fileIds,
      };
    }
  }
  if (kind === 'component') {
    const component = snapshot.components.find((candidate) => candidate.id === id);
    if (component) return { kind, id, title: component.name, fileIds: component.fileIds };
  }
  if (kind === 'package') {
    const pkg = snapshot.packages?.find((candidate) => candidate.id === id);
    if (pkg) return { kind, id, title: pkg.name, fileIds: pkg.fileIds };
  }
  if (kind === 'file') {
    const file = snapshot.files.find((candidate) => candidate.id === id);
    if (file) return { kind, id, title: file.path, fileIds: [file.id] };
  }
  if (kind === 'symbol') {
    const file = fileForNode(snapshot, id);
    const symbol = file?.symbols?.find((candidate) =>
      candidate.id === id || candidate.aliases?.includes(id)
    );
    if (symbol) return { kind, id, title: symbol.name, fileIds: [file.id], symbol };
  }
  if (kind === 'edge') {
    const edge = snapshot.edges.find((candidate) => candidate.id === id);
    if (edge) {
      return {
        kind,
        id,
        title: edge.specifier,
        fileIds: unique([edge.sourceId, edge.targetId].filter(Boolean)),
        edge,
      };
    }
  }
  if (kind === 'relationship') {
    const relationship = analysis.relationships.find((candidate) => candidate.id === id);
    if (relationship) {
      const endpointFiles = [relationship.sourceId, relationship.targetId].filter(Boolean).flatMap((nodeId) =>
        supportingFiles(analysis, snapshot, nodeId).map((file) => file.id)
      );
      return {
        kind,
        id,
        title: relationship.operation || relationship.description,
        fileIds: unique([...endpointFiles, ...relationship.evidence.map((reference) => reference.fileId)]),
        relationship,
      };
    }
  }
  if (kind === 'external' && id.startsWith('external:') && knownEndpointIds(snapshot, analysis).has(id)) {
    return { kind, id, title: id.slice('external:'.length), fileIds: [] };
  }
  throw new AgentAnalysisError('Selection is missing from the current workspace.');
}

function compactSymbol(symbol, selectedSymbolId) {
  const parameters = (symbol.parameters ?? []).slice(0, 12);
  const overloads = (symbol.overloads ?? []).slice(0, 20).map((overload) => ({
    signature: String(overload.signature ?? '').slice(0, 1_500),
    line: overload.line,
    endLine: overload.endLine,
  }));
  return {
    id: symbol.id,
    name: symbol.name,
    qualifiedName: symbol.qualifiedName,
    kind: symbol.kind,
    signature: String(symbol.signature ?? '').slice(0, 1_500),
    overloads,
    overloadCount: symbol.overloads?.length ?? 0,
    overloadsTruncated: overloads.length < (symbol.overloads?.length ?? 0),
    parameters: parameters.map((parameter) => ({
      name: String(parameter.name ?? '').slice(0, 200),
      type: parameter.type === null ? null : String(parameter.type ?? '').slice(0, 500),
      optional: Boolean(parameter.optional),
      rest: Boolean(parameter.rest),
      default: parameter.default === null ? null : String(parameter.default ?? '').slice(0, 500),
    })),
    parameterCount: symbol.parameters?.length ?? 0,
    parametersReturned: parameters.length,
    parametersTruncated: parameters.length < (symbol.parameters?.length ?? 0),
    returnType: symbol.returnType === null ? null : String(symbol.returnType ?? '').slice(0, 1_000),
    ...(symbol.declaredCallableType && { declaredCallableType: symbol.declaredCallableType.slice(0, 1_000) }),
    documentation: String(symbol.documentation ?? '').slice(0, 2_000),
    startLine: symbol.startLine,
    endLine: symbol.endLine,
    selected: symbol.id === selectedSymbolId,
  };
}

function compactFile(file, includedSymbols = [], selectedSymbolId = null) {
  const compactExports = (file.exports ?? []).map((record) => ({
    name: String(record.name ?? '').slice(0, 500),
    localName: record.localName === null ? null : String(record.localName ?? '').slice(0, 500),
    typeOnly: Boolean(record.typeOnly),
    line: record.line,
    source: record.source === null ? null : String(record.source ?? '').slice(0, 1_000),
  }));
  const exports = boundedRecords(compactExports, 100, 24_000);
  return {
    id: file.id,
    path: file.path,
    componentId: file.componentId,
    hash: file.hash,
    supported: file.supported,
    analysisStatus: file.analysisStatus,
    analysisComplete: file.analysisComplete,
    dependenciesConfigComplete: file.dependenciesConfigComplete,
    configContext: file.configContext,
    exports: exports.items,
    exportCount: file.exports?.length ?? 0,
    exportsReturned: exports.items.length,
    exportsTruncated: exports.truncated,
    symbols: includedSymbols.map((symbol) => compactSymbol(symbol, selectedSymbolId)),
    symbolCount: file.symbols?.length ?? 0,
    symbolsReturned: includedSymbols.length,
    symbolsTruncated: includedSymbols.length < (file.symbols?.length ?? 0),
  };
}

function boundedRecords(records, maximumItems, maximumCharacters) {
  const items = [];
  let characters = 2;
  let byteTruncated = false;
  for (const record of records) {
    if (items.length >= maximumItems) break;
    const size = Buffer.byteLength(JSON.stringify(record)) + 1;
    if (characters + size > maximumCharacters) {
      byteTruncated = true;
      break;
    }
    items.push(record);
    characters += size;
  }
  return {
    items,
    total: records.length,
    truncated: items.length < records.length,
    byteTruncated,
  };
}

function boundedStrings(values, maximumItems = 30, maximumCharacters = 20_000) {
  const items = [];
  let characters = 2;
  for (const raw of values ?? []) {
    if (items.length >= maximumItems) break;
    const value = String(raw).slice(0, 1_000);
    const size = Buffer.byteLength(JSON.stringify(value)) + 1;
    if (characters + size > maximumCharacters) break;
    items.push(value);
    characters += size;
  }
  return { items, truncated: items.length < (values?.length ?? 0) };
}

function publicAnalysisRecord(record) {
  const {
    assessmentFingerprint,
    sourceHashes,
    ruleFingerprint,
    ruleFingerprints,
    semanticFingerprint,
    semanticDependencies,
    structuralDependencies,
    symbolDependencies,
    ...value
  } = record;
  const result = { ...value };
  if (value.contractSides) {
    result.contractSides = Object.fromEntries(
      ['source', 'target']
        .filter((side) => value.contractSides[side])
        .map((side) => {
          const evidence = value.contractSides[side].evidence ?? [];
          const returnedEvidence = evidence.slice(0, 100);
          return [
            side,
            {
              summary: String(value.contractSides[side].summary ?? '').slice(0, 4_000),
              evidence: returnedEvidence,
              ...(returnedEvidence.length < evidence.length
                ? { evidenceCount: evidence.length, evidenceTruncated: true }
                : {}),
            },
          ];
        })
    );
  }
  if (Array.isArray(value.evidence)) {
    result.evidence = value.evidence.slice(0, 100);
    if (result.evidence.length < value.evidence.length) {
      result.evidenceCount = value.evidence.length;
      result.evidenceTruncated = true;
    }
  }
  if (Array.isArray(value.fileIds)) {
    const bounded = boundedStrings(value.fileIds, 250, 40_000);
    result.fileIds = bounded.items;
    if (bounded.truncated) {
      result.fileCount = value.fileIds.length;
      result.fileIdsTruncated = true;
    }
  }
  if (Array.isArray(value.supportingFileIds)) {
    const bounded = boundedStrings(value.supportingFileIds, 250, 40_000);
    result.supportingFileIds = bounded.items;
    result.supportingFileCount = value.supportingFileIds.length;
    result.supportingFileIdsTruncated = bounded.truncated;
  }
  for (const field of ['inputs', 'outputs', 'effects', 'dependencies', 'consumers', 'errors']) {
    if (!Array.isArray(value[field])) continue;
    const bounded = boundedStrings(value[field]);
    result[field] = bounded.items;
    if (bounded.truncated) {
      result[`${field}Count`] = value[field].length;
      result[`${field}Truncated`] = true;
    }
  }
  return result;
}

export function verificationScope(nodeId, fileIds) {
  const ids = sort(unique(fileIds));
  if (nodeId === 'repository' || ids.length <= 500) return {};
  return {verificationScope:{nodeId, memberCount:ids.length, membershipFingerprint:'sha256:' + hash(ids)}};
}

function compactSelection(selected, files) {
  const subjectFileIds = boundedStrings(files.subjectFileIds, 250, 40_000);
  const contextFileIds = boundedStrings(files.contextFileIds, 250, 40_000);
  const common = {
    kind: selected.kind,
    id: selected.id,
    title: String(selected.title ?? '').slice(0, 1_000),
    fileIds: subjectFileIds.items,
    fileCount: files.subjectFileIds.length,
    ...verificationScope(selected.id, files.subjectFileIds),
    fileIdsTruncated: subjectFileIds.truncated,
    subjectFileIds: subjectFileIds.items,
    subjectFileCount: files.subjectFileIds.length,
    subjectFileIdsTruncated: subjectFileIds.truncated,
    contextFileIds: contextFileIds.items,
    contextFileCount: files.contextFileIds.length,
    contextFileIdsTruncated: contextFileIds.truncated,
  };
  if (selected.symbol) {
    return {
      ...common,
      symbol: {
        id: selected.symbol.id,
        name: String(selected.symbol.name ?? '').slice(0, 500),
        qualifiedName: String(selected.symbol.qualifiedName ?? '').slice(0, 1_000),
        kind: selected.symbol.kind,
        signature: String(selected.symbol.signature ?? '').slice(0, 1_500),
        overloads: (selected.symbol.overloads ?? []).slice(0, 20).map((overload) => ({
          signature: String(overload.signature ?? '').slice(0, 1_500),
          line: overload.line,
          endLine: overload.endLine,
        })),
        overloadCount: selected.symbol.overloads?.length ?? 0,
        overloadsTruncated: (selected.symbol.overloads?.length ?? 0) > 20,
        startLine: selected.symbol.startLine,
        endLine: selected.symbol.endLine,
      },
    };
  }
  if (selected.edge) {
    return {
      ...common,
      edge: {
        id: selected.edge.id,
        sourceId: selected.edge.sourceId,
        targetId: selected.edge.targetId,
        type: selected.edge.type,
        specifier: String(selected.edge.specifier ?? '').slice(0, 1_000),
        resolution: selected.edge.resolution,
        externalKind: selected.edge.externalKind ?? null,
        typeOnly: Boolean(selected.edge.typeOnly),
        moduleLoad: selected.edge.moduleLoad,
        moduleLoadReason: selected.edge.moduleLoadReason,
        ...(selected.edge.resolutionMode && {
          resolutionMode: selected.edge.resolutionMode,
          resolutionBase: selected.edge.resolutionBase ?? null,
          resolutionBaseReason: selected.edge.resolutionBaseReason,
        }),
      },
    };
  }
  if (selected.relationship) {
    const relationship = publicAnalysisRecord(selected.relationship);
    return {
      ...common,
      relationship: {
        ...relationship,
        description: String(relationship.description ?? '').slice(0, 4_000),
        evidence: (relationship.evidence ?? []).slice(0, 100),
      },
    };
  }
  return common;
}

export async function buildAgentContext({
  snapshot,
  rules,
  analysis,
  selection,
  repositoryId: id,
  stateRevision,
  source,
}) {
  const selected = resolveAgentSelection(snapshot, analysis, selection);
  const filesForNode = createFilesForNode(snapshot, analysis);
  const selectedFiles = selectionFiles(selected, filesForNode, snapshot, analysis);
  const fileSet = new Set(selectedFiles.subjectFileIds);
  const contextFileSet = new Set(selectedFiles.contextFileIds);
  const fileById = new Map(snapshot.files.map((file) => [file.id, file]));
  const incidentEdges = snapshot.edges.filter(
    (edge) => fileSet.has(edge.sourceId) || fileSet.has(edge.targetId)
  );
  const neighbors = unique(
    incidentEdges.flatMap((edge) => [edge.sourceId, edge.targetId].flatMap((id) => filesForNode(id)))
  );
  const subjectIds = snapshot.files.filter((file) => fileSet.has(file.id)).map((file) => file.id);
  const supportingIds = snapshot.files
    .filter((file) => contextFileSet.has(file.id) && !fileSet.has(file.id))
    .map((file) => file.id);
  const allContextIds = unique([...subjectIds, ...supportingIds, ...neighbors]);
  const contextIds = allContextIds.slice(0, 30);
  const orderedSymbolRecords = orderedSymbols(snapshot, fileSet, selected.symbol?.id);
  const symbolRecords = orderedSymbolRecords.slice(0, 30).map(({ file, symbol }) => ({
    fileId: file.id,
    symbol,
    compact: compactSymbol(symbol, selected.symbol?.id),
  }));
  const boundedSymbols = boundedRecords(
    symbolRecords.map((record) => record.compact),
    30,
    40_000
  );
  const includedSymbols = new Map();
  for (const record of symbolRecords.slice(0, boundedSymbols.items.length)) {
    const records = includedSymbols.get(record.fileId) ?? [];
    records.push(record.symbol);
    includedSymbols.set(record.fileId, records);
  }
  const files = contextIds
    .map((fileId) => fileById.get(fileId))
    .filter(Boolean)
    .map((file) => compactFile(file, includedSymbols.get(file.id) ?? [], selected.symbol?.id));
  const excerpts = [];
  for (const fileId of contextIds.slice(0, 3)) {
    const file = fileById.get(fileId);
    if (!file?.readable) continue;
    const isSelectedSymbolFile = selected.symbol && fileSet.has(fileId);
    const startLine = isSelectedSymbolFile ? Math.max(1, selected.symbol.startLine - 12) : 1;
    const requestedEnd = isSelectedSymbolFile ? selected.symbol.endLine + 12 : 120;
    const endLine = Math.min(requestedEnd, startLine + 119);
    try {
      const excerpt = await source(fileId, startLine, endLine);
      const page = pageSourceText(excerpt, 0, 16_384);
      const nextCursor = page.nextPosition ? encodeCursor({
        mode: 'source', repositoryId: id, snapshotRevision: snapshot.revision, fileId,
        path: file.path, line: page.nextPosition.line, byteOffset: page.nextPosition.byteOffset,
        endLine: page.requestedEndLine,
      }) : null;
      excerpts.push({
        ...excerpt,
        ...page,
        textTruncated: page.byteTruncated,
        nextCursor,
        ...(nextCursor && { continuation: ['source', fileId, '--cursor', nextCursor] }),
        fileId,
        hash: file.hash,
      });
    } catch (error) {
      excerpts.push({ fileId, error: error.message });
    }
  }
  const exceptions = rules.flatMap(entry => {
    const match = selectedExclusion(entry, fileSet);
    return match ? [{id:entry.rule.id, title:entry.rule.title, ...match}] : [];
  });
  const excludedRules = boundedRecords(exceptions, 100, 16_384);
  const applicableRules = rules
    .filter((entry) => entry.evaluation.included.some((fileId) => fileSet.has(fileId)))
    .map((entry) => {
      const findings = entry.evaluation.findings.filter((finding) => fileSet.has(finding.fileId));
      return {
        id: entry.rule.id,
        title: entry.rule.title,
        requirement: entry.rule.requirement,
        categories: entry.rule.categories,
        included: entry.evaluation.included.slice(0, 250),
        includedCount: entry.evaluation.included.length,
        includedTruncated: entry.evaluation.included.length > 250,
        excluded: entry.evaluation.excluded.slice(0, 250),
        excludedCount: entry.evaluation.excluded.length,
        excludedTruncated: entry.evaluation.excluded.length > 250,
        deterministicStatus: entry.evaluation.status,
        findings: findings.slice(0, 100),
        findingsCount: findings.length,
        findingsTruncated: findings.length > 100,
      };
    });
  const relevant = (record) => recordRelevantToSelection(record, selected, fileSet, filesForNode);
  const relevantGroups = analysis.groups.filter(relevant);
  const prioritize = (records, predicate) => [
    ...records.filter(predicate),
    ...records.filter((record) => !predicate(record)),
  ];
  const savedGroups = boundedRecords(relevantGroups.map(publicAnalysisRecord), 100, 80_000);
  const savedRoles = boundedRecords(
    prioritize(analysis.roles.filter(relevant), (role) => role.nodeId === selected.id).map(
      publicAnalysisRecord
    ),
    100,
    48_000
  );
  const savedRelationships = boundedRecords(
    prioritize(
      analysis.relationships.filter(relevant),
      (relationship) => relationship.id === selected.id
    ).map(publicAnalysisRecord),
    100,
    64_000
  );
  const savedAssessments = boundedRecords(
    analysis.assessments
      .filter(relevant)
      .filter((assessment) => applicableRules.some((rule) => rule.id === assessment.ruleId))
      .map(publicAnalysisRecord),
    100,
    48_000
  );
  const relevantEvidenceLinks = (analysis.evidenceLinks ?? []).filter((link) =>
    evidenceLinkRelevant(link, selected, fileSet, filesForNode)
  );
  const savedEvidenceLinks = boundedRecords(
    prioritize(
      relevantEvidenceLinks,
      (link) => link.nodeId === selected.id
    ).map(publicAnalysisRecord),
    100,
    64_000
  );
  const relevantDiagrams = (analysis.diagrams ?? []).filter(diagram =>
    diagram.evidence.some(reference => fileSet.has(reference.fileId))
  );
  const savedDiagrams = boundedRecords(
    relevantDiagrams.map(publicAnalysisRecord),
    20,
    96_000
  );
  const boundedEdges = boundedRecords(incidentEdges, 300, 48_000);
  const boundedRules = boundedRecords(applicableRules, 100, 48_000);
  const boundedFiles = boundedRecords(files, 30, 96_000);
  const publicSelection = compactSelection(selected, selectedFiles);
  const selectedSymbolCount = orderedSymbolRecords.length;
  const returnedFileIds = new Set(boundedFiles.items.map((file) => file.id));
  const returnedSymbolCount = boundedFiles.items
    .filter((file) => fileSet.has(file.id))
    .reduce((total, file) => total + (file.symbols?.length ?? 0), 0);
  const returnedSubjectFileCount = subjectIds.filter((fileId) => returnedFileIds.has(fileId)).length;
  const applicableFindingCount = applicableRules.reduce((total, rule) => total + rule.findingsCount, 0);
  const returnedFindingCount = boundedRules.items.reduce((total, rule) => total + rule.findings.length, 0);
  const page = (collection, total, returned) => ({
    collection,
    offset: 0,
    returned,
    total,
    nextOffset: returned < total ? returned : null,
    hasMore: returned < total,
  });
  const response = {
    schemaVersion: AGENT_ANALYSIS_SCHEMA_VERSION,
    repositoryId: id,
    repository: { name: snapshot.name, root: snapshot.root },
    snapshotRevision: snapshot.revision,
    inventoryRevision: snapshot.inventoryRevision ?? snapshot.revision,
    stateRevision,
    selection: publicSelection,
    files: boundedFiles.items,
    contextFileCount: allContextIds.length,
    contextFilesReturned: boundedFiles.items.length,
    contextFilesTruncated: allContextIds.length > contextIds.length || boundedFiles.truncated,
    sourceExcerpts: excerpts,
    incidentEdges: boundedEdges.items,
    incidentEdgeCount: incidentEdges.length,
    incidentEdgesTruncated: boundedEdges.truncated,
    applicableRules: boundedRules.items,
    excludedRules: excludedRules.items,
    excludedRuleCount: exceptions.length,
    excludedRulesTruncated: excludedRules.truncated,
    applicableRuleCount: applicableRules.length,
    applicableRulesTruncated: boundedRules.truncated,
    savedAnalysis: {
      groups: savedGroups.items,
      roles: savedRoles.items,
      relationships: savedRelationships.items,
      assessments: savedAssessments.items,
      evidenceLinks: savedEvidenceLinks.items,
      diagrams: savedDiagrams.items,
    },
    truncated: {
      groups: savedGroups.truncated,
      roles: savedRoles.truncated,
      relationships: savedRelationships.truncated,
      assessments: savedAssessments.truncated,
      evidenceLinks: savedEvidenceLinks.truncated,
      diagrams: savedDiagrams.truncated,
    },
    pages: {
      files: page('files', subjectIds.length, returnedSubjectFileCount),
      symbols: page('symbols', selectedSymbolCount, returnedSymbolCount),
      edges: page('edges', incidentEdges.length, boundedEdges.items.length),
      evidenceLinks: page(
        'evidence-links',
        relevantEvidenceLinks.length,
        savedEvidenceLinks.items.length
      ),
      diagrams: page('diagrams', relevantDiagrams.length, savedDiagrams.items.length),
      ruleFindings: {
        collection: 'findings',
        total: applicableFindingCount,
        returned: returnedFindingCount,
        byRule: boundedRules.items.map((rule) => ({
          ruleId: rule.id,
          offset: 0,
          limit: 100,
          total: rule.findingsCount,
          returned: rule.findings.length,
          nextOffset: rule.findings.length < rule.findingsCount ? rule.findings.length : null,
          hasMore: rule.findings.length < rule.findingsCount,
        })),
      },
    },
    limits: {
      contextFiles: 30,
      symbols: 30,
      symbolBytes: 40_000,
      sourceFiles: 3,
      sourceLinesPerFile: 120,
      sourceBytesPerFile: 16_384,
      incidentEdges: 300,
      responseBytes: 512 * 1024,
    },
    responseBytes: 0,
    responseByteLimit: 512 * 1024,
    byteTruncated:
      boundedSymbols.byteTruncated ||
      boundedFiles.byteTruncated ||
      boundedEdges.byteTruncated ||
      boundedRules.byteTruncated ||
      excludedRules.byteTruncated ||
      savedGroups.byteTruncated ||
      savedRoles.byteTruncated ||
      savedRelationships.byteTruncated ||
      savedAssessments.byteTruncated ||
      savedEvidenceLinks.byteTruncated ||
      savedDiagrams.byteTruncated ||
      excerpts.some((excerpt) => excerpt.textTruncated),
  };
  let measured = -1;
  while (response.responseBytes !== measured) {
    measured = response.responseBytes;
    response.responseBytes = Buffer.byteLength(JSON.stringify(response));
  }
  if (response.responseBytes > response.responseByteLimit) {
    throw new AgentAnalysisError('Context metadata could not be bounded under the response byte limit.');
  }
  return response;
}
