import {
  referenceBindingIdentityStatus,
  referenceBaselineStatus,
  referenceIdentityLabel,
  referenceIdentityStatus,
  indexReferenceIdentities,
} from './reference-identity.js';
import { isNodeEntry } from '../dependency-description.js';
import { MAX_FILE_LIMIT } from '../scan-options.js';

export const MAX_DESIGN_BYTES = 2 * 1024 * 1024;
const MAX_TEXT = 20_000;
const MAX_ITEMS = 10_000;
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const STATUSES = new Set(['draft', 'ready', 'implementing', 'partial', 'verified']);
const CHANGE_KINDS = new Set([
  'add', 'remove', 'redirect', 'responsibility', 'preserve', 'retire-module', 'combine-modules',
]);
const REFERENCE_TYPES = new Set([
  'runtime-import', 'type-import', 'import', 'process', 'worker', 'stylesheet',
  'call', 'api', 'event', 'data-access', 'unknown',
]);
const RESULT_STATUSES = new Set([
  'implemented', 'partial', 'outstanding', 'conflicting', 'requires-review', 'unverifiable',
]);
const ACCEPTANCE_LEVELS = new Set(['required', 'advisory']);

export class DesignDocumentError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = 'DesignDocumentError';
    this.code = 'DESIGN_INVALID';
    this.details = details;
  }
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = message => { throw new DesignDocumentError(message); };
const field = (path, key) => path ? `${path}.${key}` : key;

function exactObject(value, path, allowed, required = []) {
  if (!isRecord(value)) fail(`${path} must be an object.`);
  const keys = Object.keys(value);
  const unsafe = keys.find(key => UNSAFE_KEYS.has(key));
  if (unsafe) fail(`${path} contains an unsafe field.`);
  const unknown = keys.find(key => !allowed.includes(key));
  if (unknown) fail(`${field(path, unknown)} is not supported by schema version 1.`);
  const missing = required.find(key => !Object.hasOwn(value, key));
  if (missing) fail(`${field(path, missing)} is required.`);
  return value;
}

function text(value, path, { required = false, maximum = MAX_TEXT, nullable = false } = {}) {
  if (nullable && value === null) return null;
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > maximum)
    fail(`${path} must be ${required ? 'a non-empty' : 'a'} string under ${maximum} characters.`);
  return value;
}

function identifier(value, path, options = {}) {
  const result = text(value, path, { required: true, maximum: 1_000, ...options });
  if (UNSAFE_KEYS.has(result)) fail(`${path} is unsafe.`);
  return result;
}

function relativePath(value, path, options = {}) {
  const result = text(value, path, options);
  if (result === undefined) return undefined;
  if (!result || result.includes('\\') || result.includes('\0') || result.startsWith('/') ||
      /^[A-Za-z]:/.test(result) || result.split('/').some(part => part === '..' || part === ''))
    fail(`${path} must be a repository-relative POSIX path.`);
  return result;
}

function portableRemote(value, path) {
  const result = text(value, path, { maximum: 4_000 });
  if (result === undefined) return undefined;
  const parts = result.split('/');
  if (!result || result.includes('\\') || result.includes('\0') || result.includes('://') ||
      result.includes('@') || result.includes(':') || result.includes('?') || result.includes('#') ||
      parts.length < 2 || parts.some(part => !part || part === '.' || part === '..' || /\s/.test(part)))
    fail(`${path} must be a normalized credential-free repository remote.`);
  return result;
}

function number(value, path, { minimum = -1_000_000, maximum = 1_000_000 } = {}) {
  if (!Number.isFinite(value) || value < minimum || value > maximum) fail(`${path} must be a finite number.`);
  return value;
}

function integer(value, path, { minimum = 0, maximum = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum)
    fail(`${path} must be an integer from ${minimum} to ${maximum}.`);
  return value;
}

function timestamp(value, path) {
  text(value, path, { required: true, maximum: 100 });
  if (!Number.isFinite(Date.parse(value))) fail(`${path} must be an ISO date-time.`);
  return value;
}

function array(value, path, validate, maximum = MAX_ITEMS) {
  if (!Array.isArray(value) || value.length > maximum) fail(`${path} must be an array with at most ${maximum} entries.`);
  value.forEach((entry, index) => validate(entry, `${path}[${index}]`));
  return value;
}

function strings(value, path, maximum = MAX_ITEMS) {
  return array(value, path, (entry, entryPath) => identifier(entry, entryPath), maximum);
}

function dependencyBindings(value, path) {
  return array(value, path, (entry, entryPath) => {
    if (typeof entry === 'string') {
      identifier(entry, entryPath);
      return;
    }
    exactObject(entry, entryPath,
      ['name', 'imported', 'local', 'exported', 'typeOnly', 'explicitTypeOnly']);
    const names = ['name', 'imported', 'local', 'exported'].filter(key => entry[key] !== undefined);
    if (!names.length) fail(`${entryPath} must identify a dependency binding.`);
    for (const key of names) identifier(entry[key], `${entryPath}.${key}`);
    for (const key of ['typeOnly', 'explicitTypeOnly']) {
      if (entry[key] !== undefined && typeof entry[key] !== 'boolean')
        fail(`${entryPath}.${key} must be a boolean.`);
    }
  }, 1_000);
}

function evidence(value, path) {
  array(value, path, (entry, entryPath) => {
    exactObject(entry, entryPath, ['fileId', 'startLine', 'endLine'], ['fileId', 'startLine', 'endLine']);
    identifier(entry.fileId, `${entryPath}.fileId`);
    integer(entry.startLine, `${entryPath}.startLine`, { minimum: 1 });
    integer(entry.endLine, `${entryPath}.endLine`, { minimum: entry.startLine });
  }, 1_000);
}

function stringMap(value, path) {
  exactObject(value, path, Object.keys(value));
  for (const [key, item] of Object.entries(value)) {
    identifier(key, `${path} key`);
    identifier(item, `${path}.${key}`);
  }
}

function nodeReference(value, path) {
  exactObject(value, path,
    ['id', 'kind', 'name', 'path', 'filePath', 'hash', 'parentId', 'analysisStatus', 'supported',
      'analysisComplete', 'dependenciesConfigComplete', 'incompleteFileCount', 'unsupportedFileCount', 'lineCount',
      'responsibility', 'roleStale', 'responsibilityEvidence', 'memberFileIds', 'memberPaths',
      'memberCount', 'membersOmitted', 'membershipFingerprint'],
    ['id', 'kind', 'name']);
  identifier(value.id, `${path}.id`);
  identifier(value.kind, `${path}.kind`);
  text(value.name, `${path}.name`, { required: true, maximum: 2_000 });
  for (const key of ['path', 'filePath']) relativePath(value[key], `${path}.${key}`, { maximum: 4_000 });
  for (const key of ['hash', 'parentId', 'analysisStatus']) text(value[key], `${path}.${key}`, { maximum: 4_000 });
  for (const key of ['supported', 'analysisComplete', 'dependenciesConfigComplete']) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') fail(`${path}.${key} must be a boolean.`);
  }
  for (const key of ['incompleteFileCount', 'unsupportedFileCount', 'lineCount']) {
    if (value[key] !== undefined) integer(value[key], `${path}.${key}`);
  }
  if (value.memberFileIds !== undefined) strings(value.memberFileIds, `${path}.memberFileIds`, 500);
  if (value.memberPaths !== undefined)
    array(value.memberPaths, `${path}.memberPaths`,
      (entry, entryPath) => relativePath(entry, entryPath, { maximum: 4_000 }), 500);
  if (value.memberCount !== undefined) integer(value.memberCount, `${path}.memberCount`);
  if (value.membersOmitted !== undefined) integer(value.membersOmitted, `${path}.membersOmitted`);
  text(value.membershipFingerprint, `${path}.membershipFingerprint`, { maximum: 1_000 });
  text(value.responsibility, `${path}.responsibility`);
  if (value.roleStale !== undefined && typeof value.roleStale !== 'boolean') fail(`${path}.roleStale must be a boolean.`);
  if (value.responsibilityEvidence !== undefined) evidence(value.responsibilityEvidence, `${path}.responsibilityEvidence`);
}

function contractSides(value, path) {
  exactObject(value, path, ['source', 'target']);
  for (const side of ['source', 'target']) {
    if (value[side] === undefined) continue;
    exactObject(value[side], `${path}.${side}`, ['summary', 'evidence'], ['summary', 'evidence']);
    text(value[side].summary, `${path}.${side}.summary`, { required: true });
    evidence(value[side].evidence, `${path}.${side}.evidence`);
  }
  if (!value.source && !value.target) fail(`${path} must contain a source or target observation.`);
}

function dependencyReference(value, path) {
  exactObject(value, path, [
    'id', 'sourceId', 'targetId', 'type', 'kind', 'operation', 'mechanism', 'specifier', 'line', 'bindings',
    'basis', 'stale', 'sourcePath', 'targetPath', 'sourceHash', 'targetHash', 'resolution',
    'moduleLoad', 'description', 'inputs', 'outputs', 'effects', 'errors', 'contractSides', 'evidence',
  ], ['id', 'sourceId', 'targetId', 'type']);
  identifier(value.id, `${path}.id`);
  identifier(value.sourceId, `${path}.sourceId`);
  if (value.targetId !== null) identifier(value.targetId, `${path}.targetId`);
  if (!REFERENCE_TYPES.has(value.type)) fail(`${path}.type is not supported.`);
  for (const key of ['kind', 'operation', 'mechanism', 'specifier', 'basis', 'sourceHash', 'targetHash', 'resolution', 'moduleLoad', 'description'])
    text(value[key], `${path}.${key}`, { maximum: 4_000 });
  for (const key of ['sourcePath', 'targetPath']) relativePath(value[key], `${path}.${key}`, { maximum: 4_000 });
  if (value.line !== undefined) integer(value.line, `${path}.line`, { minimum: 1 });
  if (value.bindings !== undefined) dependencyBindings(value.bindings, `${path}.bindings`);
  for (const key of ['inputs', 'outputs', 'effects', 'errors']) {
    if (value[key] !== undefined) strings(value[key], `${path}.${key}`, 1_000);
  }
  if (value.contractSides !== undefined) contractSides(value.contractSides, `${path}.contractSides`);
  if (value.evidence !== undefined) evidence(value.evidence, `${path}.evidence`);
  if (value.stale !== undefined && typeof value.stale !== 'boolean') fail(`${path}.stale must be a boolean.`);
}

function keyedRecords(value, path, validate) {
  if (!isRecord(value) || Object.keys(value).length > MAX_ITEMS) fail(`${path} must be an object with at most ${MAX_ITEMS} entries.`);
  for (const [key, entry] of Object.entries(value)) {
    identifier(key, `${path} key`);
    validate(entry, `${path}.${key}`);
    if (entry.id !== key) fail(`${path}.${key}.id must match its map key.`);
  }
}

function referenceApprovalMap(value, path) {
  if (!isRecord(value) || Object.keys(value).length > MAX_ITEMS)
    fail(`${path} must be an object with at most ${MAX_ITEMS} entries.`);
  for (const [key, entry] of Object.entries(value)) {
    identifier(key, `${path} key`);
    dependencyReference(entry, `${path}.${key}`);
  }
}

function moduleRecord(value, path) {
  exactObject(value, path,
    ['id', 'name', 'path', 'parentId', 'responsibility', 'notes'], ['id', 'name']);
  const id = identifier(value.id, `${path}.id`);
  if (!id.startsWith('proposed:')) fail(`${path}.id must start with proposed:.`);
  text(value.name, `${path}.name`, { required: true, maximum: 2_000 });
  relativePath(value.path, `${path}.path`);
  for (const key of ['parentId', 'responsibility', 'notes']) text(value[key], `${path}.${key}`);
}

function changeRecord(value, path) {
  exactObject(value, path, [
    'id', 'kind', 'sourceId', 'targetId', 'refIds', 'type', 'operation', 'description',
    'inputs', 'outputs', 'effects', 'errors', 'constraints', 'preserve', 'nodeId', 'responsibility', 'moduleIds',
    'generatedTargetId',
  ], ['id', 'kind', 'refIds']);
  identifier(value.id, `${path}.id`);
  if (!CHANGE_KINDS.has(value.kind)) fail(`${path}.kind is not supported.`);
  for (const key of ['sourceId', 'targetId']) {
    if (value[key] !== undefined && value[key] !== null) identifier(value[key], `${path}.${key}`);
  }
  strings(value.refIds, `${path}.refIds`, 10_000);
  if (value.moduleIds !== undefined) strings(value.moduleIds, `${path}.moduleIds`, 10_000);
  if (value.generatedTargetId !== undefined)
    identifier(value.generatedTargetId, `${path}.generatedTargetId`);
  if (value.type !== undefined && !REFERENCE_TYPES.has(value.type)) fail(`${path}.type is not supported.`);
  for (const key of [
    'operation', 'description', 'inputs', 'outputs', 'effects', 'errors', 'constraints', 'preserve', 'nodeId', 'responsibility',
  ])
    text(value[key], `${path}.${key}`);
}

function acceptanceCheck(value, path) {
  exactObject(value, path,
    ['id', 'requirementId', 'requirementFingerprint', 'title', 'level', 'evidenceKind', 'executionId', 'testCaseId'],
    ['id', 'requirementId', 'title', 'level']);
  identifier(value.id, `${path}.id`);
  identifier(value.requirementId, `${path}.requirementId`);
  text(value.requirementFingerprint, `${path}.requirementFingerprint`, { maximum: 1_000 });
  text(value.title, `${path}.title`, { required: true, maximum: 2_000 });
  if (!ACCEPTANCE_LEVELS.has(value.level)) fail(`${path}.level is not supported.`);
  if (value.evidenceKind !== undefined && !['behavior', 'command'].includes(value.evidenceKind))
    fail(`${path}.evidenceKind is not supported.`);
  for (const key of ['executionId', 'testCaseId']) text(value[key], `${path}.${key}`, { maximum: 1_000 });
  if (value.testCaseId && !value.executionId)
    fail(`${path}.executionId is required when a named test case is selected.`);
}

function lineageRecord(value, path) {
  exactObject(value, path, ['parentDesignId', 'parentRevision', 'rationale'],
    ['parentDesignId', 'parentRevision']);
  identifier(value.parentDesignId, `${path}.parentDesignId`);
  integer(value.parentRevision, `${path}.parentRevision`, { minimum: 1 });
  text(value.rationale, `${path}.rationale`);
}

function reproducibilityRecord(value, path) {
  exactObject(value, path,
    ['scannerVersion', 'scanSettings', 'sourceCommit', 'dirty', 'ruleFingerprints']);
  text(value.scannerVersion, `${path}.scannerVersion`, { maximum: 200 });
  text(value.sourceCommit, `${path}.sourceCommit`, { maximum: 1_000 });
  if (value.dirty !== undefined && typeof value.dirty !== 'boolean')
    fail(`${path}.dirty must be a boolean.`);
  if (value.scanSettings !== undefined) {
    exactObject(value.scanSettings, `${path}.scanSettings`, ['budgetMiB', 'maxFiles', 'scope']);
    if (value.scanSettings.maxFiles !== undefined)
      integer(value.scanSettings.maxFiles, `${path}.scanSettings.maxFiles`, { minimum: 1, maximum: MAX_FILE_LIMIT });
    if (value.scanSettings.budgetMiB !== undefined)
      integer(value.scanSettings.budgetMiB, `${path}.scanSettings.budgetMiB`, { minimum: 1, maximum: 512 });
    if (value.scanSettings.scope !== undefined) strings(value.scanSettings.scope, `${path}.scanSettings.scope`, 32);
  }
  if (value.ruleFingerprints !== undefined)
    stringMap(value.ruleFingerprints, `${path}.ruleFingerprints`);
}

function layoutRecord(value, path) {
  exactObject(value, path, ['positions', 'mode', 'focusId', 'zoom', 'pan'], ['positions']);
  if (!isRecord(value.positions) || Object.keys(value.positions).length > MAX_ITEMS)
    fail(`${path}.positions must be an object with at most ${MAX_ITEMS} entries.`);
  for (const [id, position] of Object.entries(value.positions)) {
    identifier(id, `${path}.positions key`);
    exactObject(position, `${path}.positions.${id}`, ['x', 'y'], ['x', 'y']);
    number(position.x, `${path}.positions.${id}.x`);
    number(position.y, `${path}.positions.${id}.y`);
  }
  if (value.mode !== undefined && !['current', 'proposed', 'changes'].includes(value.mode))
    fail(`${path}.mode is not supported.`);
  text(value.focusId, `${path}.focusId`, { maximum: 1_000 });
  if (value.zoom !== undefined) number(value.zoom, `${path}.zoom`, { minimum: 0.01, maximum: 100 });
  if (value.pan !== undefined) {
    exactObject(value.pan, `${path}.pan`, ['x', 'y'], ['x', 'y']);
    number(value.pan.x, `${path}.pan.x`);
    number(value.pan.y, `${path}.pan.y`);
  }
}

function governanceRecord(value, path) {
  exactObject(value, path, ['ruleIds', 'exceptions', 'ruleFingerprints', 'ruleSubjects'], ['ruleIds', 'exceptions']);
  if (value.ruleFingerprints !== undefined) stringMap(value.ruleFingerprints, `${path}.ruleFingerprints`);
  strings(value.ruleIds, `${path}.ruleIds`, 5_000);
  if (new Set(value.ruleIds).size !== value.ruleIds.length) fail(`${path}.ruleIds contains duplicate IDs.`);
  if (value.ruleSubjects !== undefined) {
    const subjects = value.ruleSubjects;
    exactObject(subjects, path + '.ruleSubjects', value.ruleIds);
    for (const [id, ids] of Object.entries(subjects)) strings(ids, path + '.ruleSubjects.' + id, 5000);
  }
  array(value.exceptions, `${path}.exceptions`, (entry, entryPath) => {
    exactObject(entry, entryPath, ['ruleId', 'reason', 'owner', 'approvedBy', 'issue', 'reviewAfter'], ['ruleId', 'reason']);
    identifier(entry.ruleId, `${entryPath}.ruleId`);
    text(entry.reason, `${entryPath}.reason`, { required: true });
    for (const key of ['owner', 'approvedBy', 'issue']) text(entry[key], `${entryPath}.${key}`, { maximum: 2_000 });
    if (entry.reviewAfter !== undefined) timestamp(entry.reviewAfter, `${entryPath}.reviewAfter`);
  }, 5_000);
  const exceptionIds = value.exceptions.map(entry => entry.ruleId);
  if (new Set(exceptionIds).size !== exceptionIds.length)
    fail(`${path}.exceptions contains more than one exception for a rule.`);
}

function verificationRecord(value, path) {
  exactObject(value, path,
    ['lastVerifiedRevision', 'verifiedAt', 'implementedIds', 'results', 'summary',
      'designFingerprint', 'designRevision', 'stateRevision', 'executionIds', 'verdict',
      'acceptanceChecks', 'reproducibility'],
    []);
  value.implementedIds ??= [];
  value.results ??= [];
  text(value.lastVerifiedRevision, `${path}.lastVerifiedRevision`, { maximum: 1_000 });
  text(value.designFingerprint, `${path}.designFingerprint`, { maximum: 200 });
  text(value.stateRevision, `${path}.stateRevision`, { maximum: 1_000 });
  if (value.designRevision !== undefined) integer(value.designRevision, `${path}.designRevision`, { minimum: 1 });
  if (value.verifiedAt !== undefined) timestamp(value.verifiedAt, `${path}.verifiedAt`);
  strings(value.implementedIds, `${path}.implementedIds`, 10_000);
  if (value.executionIds !== undefined) strings(value.executionIds, `${path}.executionIds`, 10_000);
  if (value.reproducibility !== undefined) reproducibilityRecord(value.reproducibility, `${path}.reproducibility`);
  if (value.verdict !== undefined) {
    exactObject(value.verdict, `${path}.verdict`,
      ['status', 'structuralRequirements', 'implementedRequirements', 'requiredChecks', 'passedRequiredChecks', 'governanceRules'],
      ['status', 'structuralRequirements', 'implementedRequirements', 'requiredChecks', 'passedRequiredChecks']);
    if (!['verified', 'partial', 'outstanding', 'conflicting', 'requires-review'].includes(value.verdict.status))
      fail(`${path}.verdict.status is not supported.`);
    for (const key of ['structuralRequirements', 'implementedRequirements', 'requiredChecks', 'passedRequiredChecks'])
      integer(value.verdict[key], `${path}.verdict.${key}`);
    if (value.verdict.governanceRules !== undefined)
      integer(value.verdict.governanceRules, `${path}.verdict.governanceRules`);
  }
  if (value.acceptanceChecks !== undefined) array(value.acceptanceChecks, `${path}.acceptanceChecks`, (entry, entryPath) => {
    exactObject(entry, entryPath,
      ['id', 'requirementId', 'requirementFingerprint', 'status', 'executionId', 'testCaseId', 'detail'],
      ['id', 'requirementId', 'status']);
    identifier(entry.id, `${entryPath}.id`);
    identifier(entry.requirementId, `${entryPath}.requirementId`);
    if (!RESULT_STATUSES.has(entry.status)) fail(`${entryPath}.status is not supported.`);
    for (const key of ['requirementFingerprint', 'executionId', 'testCaseId', 'detail'])
      text(entry[key], `${entryPath}.${key}`);
  }, 2_000);
  array(value.results, `${path}.results`, (entry, entryPath) => {
    exactObject(entry, entryPath,
      ['id', 'changeId', 'requirementFingerprint', 'status', 'method', 'detail', 'evidence', 'referenceIds'],
      ['id', 'changeId', 'status']);
    identifier(entry.id, `${entryPath}.id`);
    identifier(entry.changeId, `${entryPath}.changeId`);
    if (!RESULT_STATUSES.has(entry.status)) fail(`${entryPath}.status is not supported.`);
    if (entry.method !== undefined && !['deterministic', 'agent'].includes(entry.method))
      fail(`${entryPath}.method is not supported.`);
    text(entry.requirementFingerprint, `${entryPath}.requirementFingerprint`, { maximum: 1_000 });
    text(entry.detail, `${entryPath}.detail`);
    if (entry.evidence !== undefined) evidence(entry.evidence, `${entryPath}.evidence`);
    if (entry.referenceIds !== undefined) strings(entry.referenceIds, `${entryPath}.referenceIds`);
  });
  if (value.summary !== undefined) {
    const keys = ['total', 'implemented', 'partial', 'outstanding', 'conflicting',
      'requires-review', 'unverifiable', 'verified', 'percent', 'regressed'];
    exactObject(value.summary, `${path}.summary`, [...keys, 'needsReassessment'], keys);
    if (value.summary.needsReassessment !== undefined) integer(value.summary.needsReassessment, `${path}.summary.needsReassessment`);
    for (const key of keys) number(value.summary[key], `${path}.summary.${key}`, { minimum: 0, maximum: key === 'percent' ? 100 : MAX_ITEMS });
  }
}

function agentResult(value, path) {
  exactObject(value, path, [
    'id', 'kind', 'purpose', 'requirementId', 'text', 'designRevision', 'snapshotRevision',
    'stateRevision', 'designFingerprint', 'assessmentFingerprint', 'evidence', 'createdAt', 'stale', 'source', 'author', 'summary', 'outcome',
    'ruleIds',
  ], ['id', 'kind', 'text', 'designRevision', 'snapshotRevision', 'createdAt']);
  identifier(value.id, `${path}.id`);
  if (!['prompt', 'assessment'].includes(value.kind)) fail(`${path}.kind is not supported.`);
  if (value.outcome !== undefined) {
    if (value.kind !== 'assessment') fail(`${path}.outcome is only valid for an assessment.`);
    if (!['supported', 'contradicted', 'inconclusive'].includes(value.outcome))
      fail(`${path}.outcome is not supported.`);
  }
  for (const key of ['purpose', 'requirementId', 'stateRevision', 'source', 'author', 'summary'])
    text(value[key], `${path}.${key}`, { maximum: key === 'summary' ? MAX_TEXT : 2_000 });
  text(value.text, `${path}.text`, { required: true, maximum: 500_000 });
  integer(value.designRevision, `${path}.designRevision`, { minimum: 1 });
  identifier(value.snapshotRevision, `${path}.snapshotRevision`);
  text(value.designFingerprint, `${path}.designFingerprint`, { maximum: 200 });
  text(value.assessmentFingerprint, `${path}.assessmentFingerprint`, { maximum: 200 });
  timestamp(value.createdAt, `${path}.createdAt`);
  if (value.evidence !== undefined) evidence(value.evidence, `${path}.evidence`);
  if (value.ruleIds !== undefined) {
    strings(value.ruleIds, `${path}.ruleIds`, 5_000);
    if (new Set(value.ruleIds).size !== value.ruleIds.length) fail(`${path}.ruleIds contains duplicate IDs.`);
  }
  if (value.stale !== undefined && typeof value.stale !== 'boolean') fail(`${path}.stale must be a boolean.`);
  if (value.kind === 'assessment') {
    if (!value.requirementId) fail(`${path}.requirementId is required for an assessment.`);
    if (!value.outcome) fail(`${path}.outcome is required for an assessment.`);
    if (!value.evidence?.length) fail(`${path}.evidence must contain at least one exact source citation for an assessment.`);
  }
}

/** Serialize to an importable UTF-8 file, keeping indentation whenever it fits. */
export function designFileText(doc) {
  const valid = validateDesign(doc);
  const formatted = JSON.stringify(valid, null, 2) + '\n';
  if (new TextEncoder().encode(formatted).length <= MAX_DESIGN_BYTES) return formatted;
  const compact = JSON.stringify(valid);
  if (new TextEncoder().encode(compact).length > MAX_DESIGN_BYTES) fail('Architecture design is larger than 2 MiB.');
  return compact;
}

export function serializeForValidation(value) {
  let serialized;
  try { serialized = JSON.stringify(value); } catch { fail('Architecture design must be JSON-serializable.'); }
  if (serialized === undefined) fail('Architecture design must be a JSON object.');
  return serialized;
}

/** Validate and clone one portable architecture design. */
export function validateDesign(value) {
  return validateSerializedDesign(serializeForValidation(value));
}

/** Validate serialized UTF-8 JSON without serializing the same document again. */
export function validateSerializedDesign(serialized) {
  if (typeof serialized !== 'string') fail('Architecture design must be valid JSON text.');
  const bytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(serialized).length : serialized.length * 2;
  if (bytes > MAX_DESIGN_BYTES) fail('Architecture design is larger than 2 MiB.');
  let design;
  try { design = JSON.parse(serialized); }
  catch { fail('Architecture design must be valid JSON.'); }
  exactObject(design, 'design', [
    'schemaVersion', 'id', 'name', 'revision', 'status', 'createdAt', 'updatedAt', 'baseline',
    'intent', 'modules', 'changes', 'layout', 'governance', 'verification', 'agentResults', 'bindings',
    'referenceApprovals', 'acceptanceChecks', 'lineage',
  ], [
    'schemaVersion', 'id', 'name', 'revision', 'status', 'createdAt', 'updatedAt', 'baseline',
    'intent', 'modules', 'changes', 'layout', 'governance', 'verification', 'agentResults', 'bindings',
  ]);
  if (design.schemaVersion !== 1) fail('Only architecture design schemaVersion 1 is supported.');
  identifier(design.id, 'design.id');
  text(design.name, 'design.name', { required: true, maximum: 2_000 });
  integer(design.revision, 'design.revision', { minimum: 1 });
  if (!STATUSES.has(design.status)) fail('design.status is not supported.');
  timestamp(design.createdAt, 'design.createdAt');
  timestamp(design.updatedAt, 'design.updatedAt');

  exactObject(design.baseline, 'design.baseline', ['repository', 'snapshotRevision', 'nodes', 'refs', 'reproducibility'],
    ['repository', 'snapshotRevision', 'nodes', 'refs']);
  exactObject(design.baseline.repository, 'design.baseline.repository', ['name', 'remote', 'anchor', 'anchorKind', 'localId'], ['name']);
  text(design.baseline.repository.name, 'design.baseline.repository.name', { required: true, maximum: 2_000 });
  portableRemote(design.baseline.repository.remote, 'design.baseline.repository.remote');
  text(design.baseline.repository.anchor, 'design.baseline.repository.anchor', { maximum: 1_000 });
  text(design.baseline.repository.localId, 'design.baseline.repository.localId', { maximum: 1_000 });
  if (design.baseline.repository.anchorKind !== undefined && design.baseline.repository.anchorKind !== 'package-layout')
    fail('design.baseline.repository.anchorKind is not supported.');
  identifier(design.baseline.snapshotRevision, 'design.baseline.snapshotRevision');
  keyedRecords(design.baseline.nodes, 'design.baseline.nodes', nodeReference);
  keyedRecords(design.baseline.refs, 'design.baseline.refs', dependencyReference);
  if (design.baseline.reproducibility !== undefined)
    reproducibilityRecord(design.baseline.reproducibility, 'design.baseline.reproducibility');
  design.referenceApprovals ??= {};
  referenceApprovalMap(design.referenceApprovals, 'design.referenceApprovals');

  const intentFields = ['objective', 'reasoning', 'constraints', 'preserve', 'questions', 'scope', 'notes'];
  exactObject(design.intent, 'design.intent', intentFields, intentFields);
  for (const key of intentFields) text(design.intent[key], `design.intent.${key}`);
  array(design.modules, 'design.modules', moduleRecord);
  array(design.changes, 'design.changes', changeRecord);
  design.acceptanceChecks ??= [];
  array(design.acceptanceChecks, 'design.acceptanceChecks', acceptanceCheck, 2_000);
  if (design.lineage !== undefined) lineageRecord(design.lineage, 'design.lineage');
  layoutRecord(design.layout, 'design.layout');
  governanceRecord(design.governance, 'design.governance');
  verificationRecord(design.verification, 'design.verification');
  array(design.agentResults, 'design.agentResults', agentResult, 1_000);
  stringMap(design.bindings, 'design.bindings');
  for (const [baselineId, approval] of Object.entries(design.referenceApprovals)) {
    if (!design.baseline.refs[baselineId])
      fail(`design.referenceApprovals.${baselineId} must refer to a captured baseline dependency.`);
    if (design.bindings[baselineId] !== approval.id)
      fail(`design.referenceApprovals.${baselineId}.id must match design.bindings.${baselineId}.`);
  }

  const unique = (values, label) => {
    const ids = values.map(item => item.id);
    if (new Set(ids).size !== ids.length) fail(`${label} contains duplicate IDs.`);
  };
  unique(design.modules, 'design.modules');
  unique(design.changes, 'design.changes');
  unique(design.acceptanceChecks, 'design.acceptanceChecks');
  unique(design.agentResults, 'design.agentResults');
  unique(design.verification.results, 'design.verification.results');
  const moduleIds = new Set(design.modules.map(module => module.id));
  const architecturalNodeIds = new Set([...Object.keys(design.baseline.nodes), ...moduleIds]);
  const retired = new Map(), absorbed = new Map(), destinations = new Map();
  for (const change of design.changes) {
    if (change.kind === 'retire-module') {
      if (change.nodeId && !architecturalNodeIds.has(change.nodeId))
        fail(`${change.id}.nodeId must refer to a captured observed or proposed module.`);
      if (moduleIds.has(change.nodeId))
        fail(`${change.id} retires an unimplemented proposal. Remove that proposed module instead.`);
      if (change.nodeId) {
        if (retired.has(change.nodeId)) fail(`${change.id} retires a module already retired by ${retired.get(change.nodeId)}.`);
        retired.set(change.nodeId, change.id);
      }
    }
    if (change.kind === 'combine-modules') {
      if (new Set(change.moduleIds ?? []).size !== (change.moduleIds ?? []).length)
        fail(`${change.id}.moduleIds must not contain duplicates.`);
      for (const id of [...(change.moduleIds ?? []), change.targetId].filter(Boolean)) {
        if (!architecturalNodeIds.has(id)) fail(`${change.id} refers to unknown module ${id}.`);
      }
      if ((change.moduleIds?.length ?? 0) > 1 && change.targetId && change.moduleIds.every(id => id === change.targetId))
        fail(`${change.id} must absorb at least one module into its destination.`);
      if (change.generatedTargetId && change.generatedTargetId !== change.targetId)
        fail(`${change.id}.generatedTargetId must identify its current destination.`);
      if (change.generatedTargetId && !moduleIds.has(change.generatedTargetId))
        fail(`${change.id}.generatedTargetId must identify a proposed module in this design.`);
      if (change.targetId) destinations.set(change.targetId, change.id);
      for (const id of (change.moduleIds ?? []).filter(id => id !== change.targetId)) {
        if (absorbed.has(id)) fail(`${change.id} combines a module already absorbed by ${absorbed.get(id)}.`);
        absorbed.set(id, change.id);
      }
    }
  }
  for (const [id, changeId] of retired) {
    if (absorbed.has(id)) fail(`${changeId} retires ${id}, which is also absorbed by ${absorbed.get(id)}.`);
    if (destinations.has(id)) fail(`${changeId} retires ${id}, which is the destination of ${destinations.get(id)}.`);
  }
  for (const [id, changeId] of absorbed) {
    if (destinations.has(id)) fail(`${changeId} absorbs ${id}, which is also a combination destination in ${destinations.get(id)}.`);
  }
  for (const module of design.modules) {
    if (module.parentId?.startsWith('proposed:') && !moduleIds.has(module.parentId))
      fail(`Proposed parent ${module.parentId} is not present in design.modules.`);
  }
  const parents = new Map(design.modules.map(module => [module.id, module.parentId]));
  const checked = new Set();
  for (const module of design.modules) {
    const visited = new Set();
    for (let id = module.id; parents.has(id) && !checked.has(id); id = parents.get(id)) {
      if (visited.has(id)) fail(`Proposed module hierarchy contains a cycle at ${id}.`);
      visited.add(id);
    }
    for (const id of visited) checked.add(id);
  }
  return design;
}

/**
 * Report incomplete implementation decisions without making draft documents
 * invalid. Drafts are intentionally saveable at every stage; these messages
 * become readiness warnings when a user advances the document status.
 */
export function designReadinessIssues(design) {
  const issues = [];
  const present = value => Boolean(String(value ?? '').trim());
  if (!present(design?.intent?.objective)) issues.push('State the architectural objective.');
  if (present(design?.intent?.questions)) issues.push('Resolve or explicitly accept the outstanding questions.');
  if (!(design?.modules?.length || design?.changes?.length))
    issues.push('Add at least one proposed module or architectural change.');
  for (const module of design?.modules ?? []) {
    if (!present(module.path)) issues.push(`Choose an expected repository path for ${module.name}.`);
    if (!present(module.responsibility)) issues.push(`Describe the responsibility of ${module.name}.`);
  }
  for (const change of design?.changes ?? []) {
    const label = change.description || change.operation || change.id;
    if (change.kind === 'add' && (!change.sourceId || !change.targetId))
      issues.push(`Choose both endpoints for ${label}.`);
    if (['remove', 'redirect', 'preserve'].includes(change.kind) && !change.refIds?.length)
      issues.push(`Choose the underlying dependency references for ${label}.`);
    if (['add', 'redirect'].includes(change.kind) && (!change.type || change.type === 'unknown'))
      issues.push(`Choose a relationship type for ${label}.`);
    if (change.kind === 'redirect' && change.refIds?.length &&
        !Object.hasOwn(change, 'sourceId') && !Object.hasOwn(change, 'targetId'))
      issues.push(`Choose a new source or target for ${label}.`);
    if (['api', 'call', 'event', 'data-access'].includes(change.type) && !present(change.operation))
      issues.push(`Name the operation for ${label}.`);
    if (change.kind === 'retire-module' && !change.nodeId)
      issues.push(`Choose the module to retire for ${label}.`);
    if (change.kind === 'combine-modules' && (!(change.moduleIds?.length >= 2) || !change.targetId))
      issues.push(`Choose at least two input modules and a destination for ${label}.`);
    if (change.kind === 'combine-modules' && overlappingCombinationInputs(design, change).length)
      issues.push(`Choose distinct peer modules for ${label}; an input contains another selected input.`);
    if (change.kind === 'responsibility' && !(change.nodeId || change.sourceId))
      issues.push(`Choose a module for the responsibility change ${label}.`);
  }
  return [...new Set(issues)];
}

/** Find input pairs that represent the same or nested source boundary. */
export function overlappingCombinationInputs(design, change, catalog = null) {
  const catalogById = new Map((catalog?.nodes ?? []).map(node => [node.id, node]));
  const nodeRecord = id => catalogById.get(id) ?? design.baseline?.nodes?.[id] ??
    design.modules?.find(module => module.id === id);
  const parentById = new Map((design.modules ?? []).map(module => [module.id, module.parentId]));
  const descendsFrom = (id, ancestor) => {
    const seen = new Set();
    for (let current = parentById.get(id); current && !seen.has(current); current = parentById.get(current)) {
      if (current === ancestor) return true;
      seen.add(current);
    }
    return false;
  };
  const overlaps = (leftId, rightId) => {
    const left = nodeRecord(leftId), right = nodeRecord(rightId);
    if (!left || !right) return false;
    const leftFiles = new Set(left.fileIds ?? left.memberFileIds ?? []);
    if ((right.fileIds ?? right.memberFileIds ?? []).some(id => leftFiles.has(id))) return true;
    const leftPath = left.path, rightPath = right.path;
    return Boolean(leftPath && rightPath &&
      (leftPath === rightPath || leftPath.startsWith(rightPath + '/') || rightPath.startsWith(leftPath + '/'))) ||
      descendsFrom(leftId, rightId) || descendsFrom(rightId, leftId);
  };
  const ids = change.moduleIds ?? [];
  const pairs = [];
  for (let index = 0; index < ids.length; index += 1)
    for (let other = index + 1; other < ids.length; other += 1)
      if (overlaps(ids[index], ids[other])) pairs.push([ids[index], ids[other]]);
  return pairs;
}

const id = () => globalThis.crypto?.randomUUID?.() ??
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** Create a valid empty draft pinned to the current catalog. */
export function newDesign(catalog, name = 'Untitled architecture design') {
  if (!catalog?.repository?.name || !catalog.snapshotRevision) fail('A repository catalog is required.');
  const now = new Date().toISOString();
  return validateDesign({
    schemaVersion: 1,
    id: `design:${id()}`,
    name,
    revision: 1,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
    baseline: {
      repository: {
        name: catalog.repository.name,
        ...(catalog.repository.remote ? { remote: catalog.repository.remote } : {}),
        ...(catalog.repository.anchor ? { anchor: catalog.repository.anchor } : {}),
        ...(catalog.repository.anchorKind ? { anchorKind: catalog.repository.anchorKind } : {}),
        ...(catalog.repository.localId ? { localId: catalog.repository.localId } : {}),
      },
      snapshotRevision: catalog.snapshotRevision,
      ...(catalog.reproducibility ? { reproducibility: structuredClone(catalog.reproducibility) } : {}),
      nodes: {},
      refs: {},
    },
    intent: { objective: '', reasoning: '', constraints: '', preserve: '', questions: '', scope: '', notes: '' },
    modules: [],
    changes: [],
    acceptanceChecks: [],
    layout: { positions: {}, mode: 'proposed' },
    governance: { ruleIds: [], exceptions: [] },
    verification: { implementedIds: [], results: [] },
    agentResults: [],
    bindings: {},
    referenceApprovals: {},
  });
}

function compactNode(node, nodes = new Map()) {
  const memberFileIds = [...new Set(node.fileIds ?? [])].sort();
  const shownFileIds = memberFileIds.slice(0, 500);
  const memberPaths = shownFileIds.map(id => nodes.get(id)?.path ?? nodes.get(id)?.filePath)
    .filter(Boolean).sort();
  return Object.fromEntries(Object.entries({
    id: node.id,
    kind: node.kind,
    name: node.name,
    path: node.path,
    filePath: node.filePath,
    hash: node.hash,
    parentId: node.parentId,
    analysisStatus: node.analysisStatus,
    supported: node.supported,
    analysisComplete: node.analysisComplete,
    dependenciesConfigComplete: node.dependenciesConfigComplete,
    incompleteFileCount: node.incompleteFileCount,
    unsupportedFileCount: node.unsupportedFileCount,
    lineCount: node.lineCount,
    responsibility: node.responsibility,
    roleStale: node.roleStale,
    responsibilityEvidence: node.responsibilityEvidence,
    memberFileIds: shownFileIds.length ? shownFileIds : undefined,
    memberPaths: memberPaths.length ? memberPaths : undefined,
    memberCount: memberFileIds.length || undefined,
    membersOmitted: memberFileIds.length > shownFileIds.length
      ? memberFileIds.length - shownFileIds.length : undefined,
    membershipFingerprint: node.membershipFingerprint,
  }).filter(([, value]) => value !== undefined && value !== null && value !== ''));
}

/** Preserve dependency-binding identity in portable documents. */
export function portableDependencyBindings(bindings = []) {
  return bindings.map(binding => typeof binding === 'string'
    ? binding
    : Object.fromEntries(Object.entries({
      name: binding.name,
      imported: binding.imported,
      local: binding.local,
      exported: binding.exported,
      typeOnly: binding.typeOnly,
      explicitTypeOnly: binding.explicitTypeOnly,
    }).filter(([, value]) => value !== undefined)));
}

function compactRef(ref) {
  return Object.fromEntries(Object.entries({
    id: ref.id,
    sourceId: ref.sourceId,
    targetId: ref.targetId ?? null,
    type: ref.type,
    kind: ref.kind,
    operation: ref.operation,
    mechanism: ref.mechanism,
    specifier: ref.specifier,
    line: ref.line,
    bindings: ref.bindings ? portableDependencyBindings(ref.bindings) : undefined,
    basis: ref.basis,
    stale: ref.stale,
    sourcePath: ref.sourcePath,
    targetPath: ref.targetPath,
    sourceHash: ref.sourceHash,
    targetHash: ref.targetHash,
    resolution: ref.resolution,
    moduleLoad: ref.moduleLoad,
    description: ref.description,
    inputs: ref.inputs,
    outputs: ref.outputs,
    effects: ref.effects,
    errors: ref.errors,
    contractSides: ref.contractSides,
    evidence: ref.evidence,
  }).filter(([, value]) => value !== undefined));
}

/**
 * Approve one explicitly selected current dependency without replacing its
 * original captured baseline. Future scans compare against this signature.
 */
export function approveReferenceBinding(design, baselineId, currentReference) {
  if (!design?.baseline?.refs?.[baselineId])
    fail(`Cannot approve ${baselineId}; it is not a captured baseline dependency.`);
  if (!currentReference?.id)
    fail('A current dependency reference is required for approval.');
  design.bindings[baselineId] = currentReference.id;
  design.referenceApprovals ??= {};
  design.referenceApprovals[baselineId] = compactRef(currentReference);
  return design;
}

/** Capture only selected observed records and their endpoint identities. */
export function captureBaseline(design, catalog, ids, { parallel = false } = {}) {
  const nodes = new Map((catalog.nodes ?? []).map(node => [node.id, node]));
  const refs = new Map((catalog.refs ?? []).map(ref => [ref.id, ref]));
  const selected = new Set(ids ?? []);
  const referenceForSelection = selectedId => {
    const approval = design.referenceApprovals?.[selectedId];
    if (!approval) return refs.get(selectedId);
    const bound = refs.get(design.bindings?.[selectedId] ?? approval.id);
    if (bound && refSignatureMatches(approval, bound, {})) return bound;
    const matching = [...refs.values()].filter(reference => refSignatureMatches(approval, reference, {}));
    return matching.length === 1 ? matching[0] : bound;
  };
  if (parallel) {
    const route = ref => JSON.stringify([ref.sourceId, ref.targetId, ref.type, ref.specifier]);
    const selectedReferences = [...selected].map(referenceForSelection).filter(Boolean);
    const selectedCurrentIds = new Set(selectedReferences.map(reference => reference.id));
    const alreadyCapturedIds = new Set([
      ...Object.keys(design.baseline.refs ?? {}),
      ...Object.entries(design.referenceApprovals ?? {}).map(([id, approval]) =>
        design.bindings?.[id] ?? approval.id),
    ]);
    const routes = new Set(selectedReferences.map(route));
    // Parallel imports can exchange occurrence IDs after a redirect. Keep the sibling
    // evidence without adding it to the user's selected change.
    for (const ref of refs.values()) {
      if (ref.aggregateOnly) continue;
      if (routes.has(route(ref)) && !selectedCurrentIds.has(ref.id) && !alreadyCapturedIds.has(ref.id))
        selected.add(ref.id);
    }
  }
  for (const selectedId of selected) {
    if (!selectedId || selectedId.startsWith('proposed:')) continue;
    const reference = referenceForSelection(selectedId);
    if (reference) {
      const captured = design.baseline.refs[selectedId];
      const expected = design.referenceApprovals?.[selectedId] ?? captured;
      if (expected && !refSignatureMatches(expected, reference, {}))
        fail(`Captured reference ${selectedId} now identifies different dependency details. Resolve the reference explicitly instead of replacing the saved baseline.`);
      design.baseline.refs[selectedId] ??= compactRef(reference);
      for (const endpointId of [reference.sourceId, reference.targetId]) {
        const endpoint = nodes.get(endpointId);
        if (endpoint) design.baseline.nodes[endpointId] ??= compactNode(endpoint, nodes);
      }
      continue;
    }
    const node = nodes.get(selectedId);
    if (!node) fail(`The current repository catalog does not contain ${selectedId}.`);
    design.baseline.nodes[selectedId] ??= compactNode(node, nodes);
  }
  design.baseline.snapshotRevision ||= catalog.snapshotRevision;
  return validateDesign(design);
}

function uniqueCandidate(candidates, detail) {
  if (candidates.length === 1) return { status: 'matched', id: candidates[0].id, detail };
  if (candidates.length > 1) return {
    status: 'requires-review',
    detail: `${candidates.length} possible matches.`,
    candidates: candidates.map(candidate => candidate.id),
  };
  return null;
}

export function repositoryCompatibility(saved, current, sameSnapshot, confirmRepository) {
  if (saved.remote && current.remote)
    return saved.remote === current.remote
      ? { compatible: true, detail: 'Repository remote matched.' }
      : { compatible: false, detail: 'Repository remote differs.' };
  if (saved.localId && current.localId && saved.localId === current.localId)
    return { compatible: true, detail: 'The saved design belongs to this exact local checkout.' };
  if (sameSnapshot)
    return { compatible: true, detail: 'Exact repository snapshot matched.' };
  if (saved.anchor && current.anchor) {
    const sameLayout = saved.anchor === current.anchor;
    if (sameLayout && confirmRepository)
      return { compatible: true, confirmed: true,
        detail: 'Package layout matched and this comparison explicitly confirmed the checkout.' };
    return saved.anchor === current.anchor
      ? { compatible: false, confirmable: true,
          detail: 'The package layout matches, but layout alone cannot prove repository identity. Confirm this checkout explicitly before comparing.' }
      : { compatible: false, detail: 'The package layout differs from the saved design. Review repository compatibility manually.' };
  }
  return {
    compatible: false,
    detail: saved.name === current.name
      ? 'Repository names match, but no portable identity is available. Review compatibility manually.'
      : 'Repository name differs.',
  };
}

function refSignatureStatus(saved, current, nodeResults) {
  const mapped = oldId => nodeResults[oldId]?.id ?? oldId;
  return referenceBaselineStatus(saved, current, {
    sourceId: mapped(saved.sourceId),
    targetId: saved.targetId == null ? null : mapped(saved.targetId),
  });
}

function refSignatureMatches(saved, current, nodeResults) {
  return refSignatureStatus(saved, current, nodeResults) === 'matched';
}

function referencesProvablyDistinct(left, right) {
  const key = binding => {
    if (typeof binding === 'string') return `visible:${binding}`;
    const visible = binding.local ?? binding.exported ?? binding.name ?? binding.imported;
    const aliased = binding.imported && visible && binding.imported !== visible;
    // A legacy string is sufficient identity for an unaliased binding. Aliases
    // retain the exported/imported name so sibling references cannot be merged.
    return aliased
      ? `alias:${JSON.stringify({ imported: binding.imported, visible, typeOnly: binding.typeOnly })}`
      : `visible:${visible ?? ''}`;
  };
  const leftBindings = new Set((left.bindings ?? []).map(key));
  const rightBindings = new Set((right.bindings ?? []).map(key));
  const disjointBindings = leftBindings.size > 0 && rightBindings.size > 0 &&
    [...leftBindings].every(binding => !rightBindings.has(binding));
  const distinctOperations = Boolean(left.operation && right.operation &&
    left.operation !== right.operation);
  return disjointBindings || distinctOperations;
}

/** Reconcile portable baseline identities against a current observed catalog. */
export function reconcileDesign(input, catalog, options = {}) {
  return reconcileValidatedDesign(validateDesign(input), catalog, options);
}

/**
 * Reconcile a document that was validated by the current caller.
 * Keep this trusted seam adjacent to validation; untrusted file or request input
 * must use reconcileDesign instead.
 */
export function reconcileValidatedDesign(design, catalog, { confirmRepository = false } = {}) {
  const compatibility = repositoryCompatibility(
    design.baseline.repository,
    catalog.repository ?? {},
    design.baseline.snapshotRevision === catalog.snapshotRevision,
    confirmRepository
  );
  const warnings = [];
  if (!compatibility.compatible) warnings.push(compatibility.detail);
  if (design.baseline.snapshotRevision !== catalog.snapshotRevision)
    warnings.push('The repository snapshot changed since this design baseline was captured.');
  const currentNodes = catalog.nodes ?? [];
  const nodesById = new Map(currentNodes.map(node => [node.id, node]));
  let nodeIndexes = null;
  const currentNodeIndexes = () => {
    if (nodeIndexes) return nodeIndexes;
    const built = { path: new Map(), fileAndName: new Map(), hash: new Map(), name: new Map() };
    const append = (index, key, node) => {
      const values = index.get(key);
      if (values) values.push(node);
      else index.set(key, [node]);
    };
    for (const node of currentNodes) {
      if (node.path) append(built.path, JSON.stringify([node.kind, node.path]), node);
      if (node.filePath)
        append(built.fileAndName, JSON.stringify([node.kind, node.filePath, node.name]), node);
      if (node.hash) append(built.hash, JSON.stringify([node.kind, node.hash]), node);
      append(built.name, JSON.stringify([node.kind, node.name]), node);
    }
    nodeIndexes = built;
    return built;
  };
  const nodeResults = {};
  const changedMembership = (saved, current) => {
    if (saved.memberCount === undefined) return null;
    if (!Array.isArray(current.fileIds))
      return { status: 'requires-review', id: current.id,
        detail: 'The saved semantic membership cannot be compared with the current catalog.' };
    const savedIds = [...(saved.memberFileIds ?? [])].sort();
    const currentIds = [...new Set(current.fileIds)].sort();
    const complete = !(saved.membersOmitted ?? 0);
    const sameMembers = complete && saved.memberCount === currentIds.length &&
      JSON.stringify(savedIds) === JSON.stringify(currentIds);
    const sameMembershipFingerprint = saved.membershipFingerprint && current.membershipFingerprint &&
      saved.membershipFingerprint === current.membershipFingerprint;
    const legacySameContent = !saved.membershipFingerprint && complete &&
      saved.hash && current.hash && saved.hash === current.hash;
    if (sameMembers || sameMembershipFingerprint || legacySameContent) return null;
    if (saved.membershipFingerprint && current.membershipFingerprint &&
        saved.membershipFingerprint !== current.membershipFingerprint)
      return { status: 'requires-review', id: current.id,
        detail: `Semantic membership changed from ${saved.memberCount} to ${currentIds.length} files. Review the affected module boundary.` };
    if (!complete)
      return { status: 'requires-review', id: current.id,
        detail: `This older design omitted ${saved.membersOmitted} membership records and cannot prove that the ${saved.memberCount}-file boundary is unchanged. Review the affected module boundary.` };
    return { status: 'requires-review', id: current.id,
      detail: `Semantic membership changed from ${saved.memberCount} to ${currentIds.length} files. Review the affected module boundary.` };
  };
  for (const [savedId, saved] of Object.entries(design.baseline.nodes)) {
    const binding = design.bindings[savedId];
    if (binding && nodesById.has(binding)) {
      nodeResults[savedId] = { status: 'matched', id: binding, detail: 'Matched by saved manual binding.' };
      continue;
    }
    const exact = nodesById.get(savedId);
    if (exact) {
      nodeResults[savedId] = changedMembership(saved, exact) ??
        { status: 'matched', id: exact.id, detail: 'Stable ID matched.' };
      continue;
    }
    const indexes = currentNodeIndexes();
    let match = saved.path
      ? uniqueCandidate(indexes.path.get(JSON.stringify([saved.kind, saved.path])) ?? [], 'Repository-relative path matched.')
      : null;
    match ||= saved.filePath
      ? uniqueCandidate(indexes.fileAndName.get(JSON.stringify([saved.kind, saved.filePath, saved.name])) ?? [], 'Containing file and name matched.')
      : null;
    match ||= saved.hash
      ? uniqueCandidate(indexes.hash.get(JSON.stringify([saved.kind, saved.hash])) ?? [], 'Content identity matched at a new location.')
      : null;
    if (!match) {
      const names = indexes.name.get(JSON.stringify([saved.kind, saved.name])) ?? [];
      match = names.length
        ? { status: 'requires-review', detail: `${names.length} similarly named ${saved.kind} record${names.length === 1 ? '' : 's'} found.` }
        : { status: 'missing-reference', detail: 'No conservative match was found.' };
    }
    nodeResults[savedId] = match;
  }

  const currentRefs = catalog.refs ?? [];
  const refsById = new Map(currentRefs.map(ref => [ref.id, ref]));
  let referenceIndex = null;
  const currentReferenceIndex = () => referenceIndex ??= indexReferenceIdentities(currentRefs, refsById);
  const refResults = {};
  const claimedCurrentRefs = new Set();
  for (const [savedId, saved] of Object.entries(design.baseline.refs)) {
    const approval = design.referenceApprovals?.[savedId];
    const expected = approval ?? saved;
    const manualId = design.bindings[savedId];
    if (manualId && refsById.has(manualId) && !claimedCurrentRefs.has(manualId)) {
      const candidate = refsById.get(manualId);
      const importReference = ['import', 'runtime-import', 'type-import'].includes(saved.type) ||
        ['import', 'reexport', 're-export'].includes(saved.kind);
      const entryReference = isNodeEntry(saved.type) || isNodeEntry(saved.kind);
      const structuralReference = importReference || entryReference;
      const structuralKindIdentity = !saved.kind ? 'matched' : !candidate.kind ? 'uncertain' :
        saved.kind === candidate.kind ? 'matched' : 'different';
      const structuralBindingIdentity = structuralReference
        ? referenceBindingIdentityStatus(saved, candidate) : 'matched';
      const bindingIdentity = approval
        ? refSignatureStatus(approval, candidate, nodeResults)
        : structuralReference
          ? [structuralKindIdentity, structuralBindingIdentity].includes('different') ? 'different' :
            [structuralKindIdentity, structuralBindingIdentity].includes('uncertain') ? 'uncertain' : 'matched'
          : 'matched';
      if (approval && bindingIdentity !== 'matched') {
        const mapped = {
          sourceId: nodeResults[approval.sourceId]?.id ?? approval.sourceId,
          targetId: approval.targetId == null
            ? null
            : nodeResults[approval.targetId]?.id ?? approval.targetId,
        };
        const alternatives = currentReferenceIndex().matching(approval, claimedCurrentRefs, mapped)
          .filter(ref => refSignatureMatches(approval, ref, nodeResults));
        if (alternatives.length === 1) {
          const id = alternatives[0].id;
          refResults[savedId] = { status: 'matched', id, detail: 'The approved dependency signature now has a different record ID.' };
          claimedCurrentRefs.add(id);
          continue;
        }
      }
      refResults[savedId] = bindingIdentity === 'matched'
        ? { status: 'matched', id: manualId, detail: approval
            ? 'Matched the explicitly approved dependency signature.'
            : 'Matched by saved manual binding.' }
        : bindingIdentity === 'uncertain'
          ? { status: 'requires-review', id: manualId, detail: approval
              ? 'The explicitly approved dependency signature is no longer established. Review its current operation and binding names.'
              : entryReference
                ? 'The manually selected entry point now has ambiguous dependency identity. Review its current kind and target.'
                : 'The manually selected dependency now has ambiguous import binding identity. Review its imported and local names.' }
          : { status: 'conflicting', id: manualId, detail: approval
              ? 'The explicitly approved dependency now has different identifying details.'
              : entryReference
                ? 'The manually selected entry point now has different dependency details.'
                : 'The manually selected dependency now has different import binding details.' };
      if (bindingIdentity === 'matched') claimedCurrentRefs.add(manualId);
      continue;
    }
    const exact = refsById.get(manualId ?? approval?.id ?? savedId);
    if (exact && !claimedCurrentRefs.has(exact.id) && refSignatureMatches(expected, exact, nodeResults)) {
      refResults[savedId] = { status: 'matched', id: exact.id, detail: 'Stable reference ID and dependency details matched.' };
      claimedCurrentRefs.add(exact.id);
      continue;
    }
    const mapped = {
      sourceId: nodeResults[expected.sourceId]?.id ?? expected.sourceId,
      targetId: expected.targetId == null
        ? null
        : nodeResults[expected.targetId]?.id ?? expected.targetId,
    };
    const label = referenceIdentityLabel(expected);
    const index = currentReferenceIndex();
    const candidates = index.matching(expected, claimedCurrentRefs, mapped)
      .filter(ref => refSignatureMatches(expected, ref, nodeResults));
    let outcome = uniqueCandidate(candidates,
      `${label} matched at a new record ID using its route and identifying evidence.`);
    if (!outcome) {
      const available = index.route(expected, mapped)
        .filter(ref => !claimedCurrentRefs.has(ref.id));
      const uncertain = available.filter(ref =>
        refSignatureStatus(expected, ref, nodeResults) === 'uncertain');
      if (uncertain.length) outcome = {
        status: 'requires-review',
        detail: `${uncertain.length} relationship${uncertain.length === 1 ? '' : 's'} follow the same route as ${label}, but their identifying details, contract, or supporting evidence changed. Review the current record before proceeding.`,
        candidates: uncertain.map(ref => ref.id),
      };
      if (!outcome && expected.kind) {
        const withoutKind = { ...expected };
        delete withoutKind.kind;
        const changedKinds = index.matching(withoutKind, claimedCurrentRefs, mapped)
          .filter(ref => ref.kind && ref.kind !== expected.kind &&
            refSignatureMatches(withoutKind, ref, nodeResults));
        if (changedKinds.length) outcome = {
          status: 'conflicting',
          detail: `${label} changed load syntax from ${expected.kind} to ${[...new Set(changedKinds.map(ref => ref.kind))].join(' or ')}.`,
          candidates: changedKinds.map(ref => ref.id),
        };
      }
      if (!outcome) {
        const exactReusedBySibling = exact && Object.entries(design.baseline.refs).some(([otherId, other]) =>
          otherId !== savedId && referencesProvablyDistinct(saved, other) &&
          refSignatureMatches(other, exact, nodeResults)
        );
        outcome = exactReusedBySibling
          ? { status: 'missing-reference', detail: 'The original dependency reference is absent; its ID was reused by a distinct captured reference.' }
          : exact
            ? { status: 'conflicting', id: exact.id, detail: 'The original ID now identifies different dependency details.' }
            : { status: 'missing-reference', detail: 'The original dependency reference is absent.' };
      }
    }
    refResults[savedId] = outcome;
    if (refResults[savedId].status === 'matched') claimedCurrentRefs.add(refResults[savedId].id);
  }
  return {
    compatible: compatibility.compatible,
    repository: compatibility,
    snapshotChanged: design.baseline.snapshotRevision !== catalog.snapshotRevision,
    nodes: nodeResults,
    refs: refResults,
    warnings,
  };
}
