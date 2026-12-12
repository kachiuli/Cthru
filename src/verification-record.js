/** @typedef {import('./verification.types.js').VerificationStatus} VerificationStatus */
/** @typedef {import('./verification.types.js').VerificationCaseStatus} VerificationCaseStatus */
/** @typedef {import('./verification.types.js').VerificationCounts} VerificationCounts */
/** @typedef {import('./verification.types.js').VerificationScope} VerificationScope */
/** @typedef {import('./verification.types.js').VerificationRecord} VerificationRecord */
/** @typedef {import('./verification.types.js').VerificationContext} VerificationContext */
/** @typedef {import('./verification.types.js').VerificationCase} VerificationCase */

const STATUSES = new Set(['passed', 'failed', 'errored', 'cancelled']);
const CASE_STATUSES = new Set(['passed', 'failed', 'skipped', 'todo']);
const ID = /^verification:[a-z][a-z0-9._-]{0,119}$/;
const CASE_ID = /^case:[a-z][a-z0-9._-]{0,119}$/;
const MAX_RECORD_BYTES = 64 * 1024;
const MAX_CASE_CHUNKS = 20;
const MAX_CASES_PER_CHUNK = 50;

export class VerificationRecordError extends Error {
  /** @param {string} message @param {string} [code] @param {number} [status] */
  constructor(message, code = 'VERIFICATION_INVALID', status = 422) {
    super(message);
    this.name = 'VerificationRecordError';
    this.code = code;
    this.status = status;
  }
}

/** @param {unknown} value @param {string} field @returns {Record<string, unknown>} */
function object(value, field) {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new VerificationRecordError(`${field} must be an object.`);
  return /** @type {Record<string, unknown>} */ (value);
}

/** @param {unknown} value @param {string} field @param {number} maximum */
function requiredString(value, field, maximum) {
  if (typeof value !== 'string' || value.trim() === '' || value.length > maximum)
    throw new VerificationRecordError(`${field} must be a non-empty string under ${maximum} characters.`);
  return value.trim();
}

/** @param {unknown} value @param {string} field @param {number} maximum */
function optionalString(value, field, maximum) {
  if (value === undefined) return undefined;
  return requiredString(value, field, maximum);
}

/** @param {unknown} value */
export function verificationSourceUrl(value) {
  if (typeof value !== 'string' || value.length > 2_048) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* Malformed or relative source URL. */ }
  return undefined;
}

/** @param {unknown} value @param {string} field @param {number} maximum */
function stringList(value, field, maximum) {
  if (!Array.isArray(value) || value.length > maximum)
    throw new VerificationRecordError(`${field} must be an array of at most ${maximum} strings.`);
  return Object.freeze(
    [...new Set(value.map((entry, index) => requiredString(entry, `${field}[${index}]`, 1_000)))].sort()
  );
}

/** @param {unknown} value @param {string} field @param {number} maximum */
function integer(value, field, maximum) {
  if (!Number.isSafeInteger(value))
    throw new VerificationRecordError(`${field} must be an integer from 0 to ${maximum}.`);
  const number = /** @type {number} */ (value);
  if (number < 0 || number > maximum)
    throw new VerificationRecordError(`${field} must be an integer from 0 to ${maximum}.`);
  return number;
}

/** @param {unknown} value @param {string} field */
function timestamp(value, field) {
  const text = optionalString(value, field, 100);
  if (text !== undefined && !Number.isFinite(Date.parse(text)))
    throw new VerificationRecordError(`${field} must be an ISO-compatible timestamp.`);
  return text;
}

/** @param {unknown} value @returns {VerificationCounts | undefined} */
function counts(value) {
  if (value === undefined) return undefined;
  const input = object(value, 'counts');
  const result = {
    total: integer(input.total, 'counts.total', 1_000_000_000),
    passed: integer(input.passed, 'counts.passed', 1_000_000_000),
    failed: integer(input.failed, 'counts.failed', 1_000_000_000),
    skipped: integer(input.skipped, 'counts.skipped', 1_000_000_000),
    todo: integer(input.todo, 'counts.todo', 1_000_000_000),
  };
  if (result.total !== result.passed + result.failed + result.skipped + result.todo)
    throw new VerificationRecordError('counts.total must equal passed + failed + skipped + todo.');
  return Object.freeze(result);
}

/** @param {unknown} value @param {VerificationContext} context */
function testCases(value, context) {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value) || value.length > 200)
    throw new VerificationRecordError('testCases must be an array of at most 200 records.');
  const ids = new Set();
  const selectors = new Set();
  const cases = value.map((entry, index) => {
    const input = object(entry, `testCases[${index}]`);
    const id = requiredString(input.id, `testCases[${index}].id`, 133);
    if (!CASE_ID.test(id))
      throw new VerificationRecordError(`testCases[${index}].id must use case:<stable-lowercase-id>.`);
    if (ids.has(id)) throw new VerificationRecordError(`testCases contains duplicate ID ${id}.`);
    ids.add(id);
    const title = requiredString(input.title, `testCases[${index}].title`, 1_000);
    const fileId = requiredString(input.fileId, `testCases[${index}].fileId`, 1_000);
    if (!context.fileIds.has(fileId))
      throw new VerificationRecordError(`testCases[${index}].fileId names an unknown file ID: ${fileId}`);
    const status = requiredString(input.status, `testCases[${index}].status`, 40);
    if (!CASE_STATUSES.has(status))
      throw new VerificationRecordError(`testCases[${index}].status must be passed, failed, skipped, or todo.`);
    let startLine;
    let endLine;
    if (input.startLine !== undefined || input.endLine !== undefined) {
      startLine = integer(input.startLine, `testCases[${index}].startLine`, 10_000_000);
      endLine = integer(input.endLine, `testCases[${index}].endLine`, 10_000_000);
      if (startLine < 1 || endLine < startLine)
        throw new VerificationRecordError(`testCases[${index}] source range is invalid.`);
      const total = context.fileLineCounts?.get(fileId);
      if (total !== undefined && endLine > total)
        throw new VerificationRecordError(`testCases[${index}] source range exceeds the test file.`);
    }
    const evidenceLinkId = optionalString(
      input.evidenceLinkId,
      `testCases[${index}].evidenceLinkId`,
      133
    );
    if (evidenceLinkId) {
      const link = /** @type {{kind?:unknown, stale?:unknown, testCase?:unknown, nodeId?:unknown, assertionRef?:{fileId?:unknown, startLine?:unknown, endLine?:unknown}} | null | undefined} */ (
        context.resolveEvidenceLink?.(evidenceLinkId)
      );
      if (!link)
        throw new VerificationRecordError(
          `testCases[${index}].evidenceLinkId names an unknown evidence record: ${evidenceLinkId}`
        );
      const assertion = link.assertionRef;
      if (
        link.kind !== 'test-assertion' ||
        link.stale ||
        assertion?.fileId !== fileId ||
        link.testCase !== title
      )
        throw new VerificationRecordError(
          `testCases[${index}] must exactly match a current test assertion title and file.`
        );
      if (
        startLine !== undefined &&
        endLine !== undefined &&
        (endLine < Number(assertion.startLine) || startLine > Number(assertion.endLine))
      )
        throw new VerificationRecordError(
          `testCases[${index}] source range does not overlap the linked assertion.`
        );
    }
    const discriminator = evidenceLinkId
      ? `link:${evidenceLinkId}`
      : startLine
        ? `range:${startLine}:${endLine}`
        : 'unqualified';
    const selector = `${fileId}\u0000${title}\u0000${discriminator}`;
    if (selectors.has(selector))
      throw new VerificationRecordError(
        `testCases contains duplicate title ${JSON.stringify(title)} in ${fileId}. Use one explicit case ID.`
      );
    selectors.add(selector);
    return Object.freeze({
      id,
      title,
      fileId,
      status: /** @type {VerificationCaseStatus} */ (status),
      startLine,
      endLine,
      durationMs:
        input.durationMs === undefined
          ? undefined
          : integer(input.durationMs, `testCases[${index}].durationMs`, 31_536_000_000),
      evidenceLinkId,
      expected: optionalString(input.expected, `testCases[${index}].expected`, 2_000),
      observed: optionalString(input.observed, `testCases[${index}].observed`, 2_000),
      assertion: optionalString(input.assertion, `testCases[${index}].assertion`, 2_000),
    });
  });
  return Object.freeze(cases);
}

/** @param {Record<string, unknown>} input */
function testCaseInput(input) {
  if (input.testCases !== undefined && input.testCaseChunks !== undefined)
    throw new VerificationRecordError('Provide either testCases or testCaseChunks, not both.');
  if (input.testCaseChunks === undefined) return input.testCases;
  if (!Array.isArray(input.testCaseChunks) || input.testCaseChunks.length > MAX_CASE_CHUNKS)
    throw new VerificationRecordError(`testCaseChunks must be an array of at most ${MAX_CASE_CHUNKS} chunks.`);
  const flattened = [];
  for (const [index, chunk] of input.testCaseChunks.entries()) {
    if (!Array.isArray(chunk) || chunk.length > MAX_CASES_PER_CHUNK)
      throw new VerificationRecordError(
        `testCaseChunks[${index}] must be an array of at most ${MAX_CASES_PER_CHUNK} records.`
      );
    flattened.push(...chunk);
  }
  if (flattened.length > 200)
    throw new VerificationRecordError('testCaseChunks must contain at most 200 records in total.');
  return flattened;
}

/** @param {unknown} value @param {VerificationContext} context @returns {VerificationScope} */
function scope(value, context) {
  const input = object(value, 'scope');
  const nodeId = optionalString(input.nodeId, 'scope.nodeId', 1_000);
  const repositoryScope = nodeId === 'repository';
  const resolvedNodeFiles = nodeId && !repositoryScope ? context.resolveNodeFileIds(nodeId) : null;
  if (nodeId && !repositoryScope && !resolvedNodeFiles)
    throw new VerificationRecordError(`scope.nodeId is not present in this snapshot: ${nodeId}`);
  const actualNodeFiles = resolvedNodeFiles ? [...new Set(resolvedNodeFiles)].sort() : [];
  const compactNodeScope = actualNodeFiles.length > 500;
  const fileIds = repositoryScope || (compactNodeScope && input.fileIds === undefined)
    ? Object.freeze([])
    : stringList(input.fileIds, 'scope.fileIds', 500);
  if (!repositoryScope && !nodeId && fileIds.length === 0)
    throw new VerificationRecordError(
      'scope.fileIds must identify at least one inventoried file, or scope.nodeId must be repository.'
    );
  if (
    repositoryScope &&
    input.fileIds !== undefined &&
    (!Array.isArray(input.fileIds) || input.fileIds.length !== 0)
  )
    throw new VerificationRecordError('scope.fileIds must be omitted for repository scope.');
  for (const fileId of fileIds)
    if (!context.fileIds.has(fileId))
      throw new VerificationRecordError(`scope.fileIds names an unknown file ID: ${fileId}`);
  const ruleIds = stringList(input.ruleIds ?? [], 'scope.ruleIds', 100);
  /** @type {Record<string, string>} */
  const ruleFingerprints = {};
  for (const ruleId of ruleIds) {
    if (!context.ruleIds.has(ruleId))
      throw new VerificationRecordError(`scope.ruleIds names an unknown rule ID: ${ruleId}`);
    if (context.ruleFingerprints) {
      const fingerprint = context.ruleFingerprints.get(ruleId);
      if (!fingerprint)
        throw new VerificationRecordError(
          `scope.ruleIds names a rule whose current definition is unavailable: ${ruleId}`
        );
      ruleFingerprints[ruleId] = fingerprint;
    }
  }
  let membershipFingerprint;
  let memberCount;
  if (nodeId && !repositoryScope) {
    if (compactNodeScope) {
      if (fileIds.length)
        throw new VerificationRecordError('scope.fileIds must be omitted when compact node membership is used.');
      membershipFingerprint = requiredString(input.membershipFingerprint, 'scope.membershipFingerprint', 100);
      memberCount = integer(input.memberCount, 'scope.memberCount', 1_000_000_000);
      const currentMembershipFingerprint = context.fingerprintFileIds?.(actualNodeFiles);
      if (!currentMembershipFingerprint)
        throw new VerificationRecordError('The active service cannot verify compact node membership.');
      if (memberCount !== actualNodeFiles.length ||
          membershipFingerprint !== currentMembershipFingerprint)
        throw new VerificationRecordError('scope membership fingerprint does not match the selected node membership.');
    } else if (JSON.stringify(actualNodeFiles) !== JSON.stringify(fileIds)) {
      throw new VerificationRecordError('scope.fileIds must exactly match the selected node membership.');
    }
  }
  return Object.freeze({
    kind: /** @type {'repository'|'files'} */ (repositoryScope ? 'repository' : 'files'),
    fileIds,
    ruleIds,
    ...(context.ruleFingerprints ? { ruleFingerprints: Object.freeze(ruleFingerprints) } : {}),
    nodeId,
    ...(membershipFingerprint ? { membershipFingerprint, memberCount } : {}),
    label: optionalString(input.label, 'scope.label', 500),
  });
}

/**
 * Normalize and validate an inert user-supplied result. The command is stored
 * only as evidence; this module never invokes it.
 * @param {unknown} value
 * @param {VerificationContext} context
 */
function normalize(value, context) {
  const input = object(value, 'verification record');
  if (input.schemaVersion !== 1)
    throw new VerificationRecordError('schemaVersion must be 1.');
  const id = requiredString(input.id, 'id', 133);
  if (!ID.test(id))
    throw new VerificationRecordError('id must use verification:<stable-lowercase-id>.');
  const repositoryId = requiredString(input.repositoryId, 'repositoryId', 1_000);
  if (repositoryId !== context.repositoryId)
    throw new VerificationRecordError(
      'repositoryId does not match the active repository.',
      'REPOSITORY_MISMATCH',
      409
    );
  const snapshotRevision = requiredString(input.snapshotRevision, 'snapshotRevision', 1_000);
  if (snapshotRevision !== context.snapshotRevision)
    throw new VerificationRecordError(
      'snapshotRevision is stale. Refresh and import a current result.',
      'SNAPSHOT_STALE',
      409
    );
  const expectedStateRevision = requiredString(input.stateRevision, 'stateRevision', 1_000);
  const status = requiredString(input.status, 'status', 40);
  if (!STATUSES.has(status))
    throw new VerificationRecordError('status must be passed, failed, errored, or cancelled.');
  const startedAt = timestamp(input.startedAt, 'startedAt');
  const completedAt = timestamp(input.completedAt, 'completedAt');
  if (startedAt && completedAt && Date.parse(completedAt) < Date.parse(startedAt))
    throw new VerificationRecordError('completedAt must not precede startedAt.');
  /** @type {number | undefined} */
  let exitCode;
  if (input.exitCode !== undefined) {
    const candidate = input.exitCode;
    if (
      typeof candidate !== 'number' ||
      !Number.isSafeInteger(candidate) ||
      candidate < -2_147_483_648 ||
      candidate > 4_294_967_295
    )
      throw new VerificationRecordError('exitCode must be a supported integer.');
    exitCode = candidate;
  }
  const sourceUrl = verificationSourceUrl(input.sourceUrl);
  if (input.sourceUrl !== undefined && !sourceUrl)
    throw new VerificationRecordError('sourceUrl must be an absolute HTTPS link without credentials.');
  const sourceCommit = optionalString(input.sourceCommit, 'sourceCommit', 64)?.toLowerCase();
  if (sourceCommit !== undefined && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sourceCommit))
    throw new VerificationRecordError('sourceCommit must be a full Git commit hash.');
  const normalizedCases = testCases(testCaseInput(input), context);
  const normalizedScope = scope(input.scope, context);
  for (const item of normalizedCases) {
    const nodeMembers = normalizedScope.nodeId && normalizedScope.membershipFingerprint
      ? context.resolveNodeFileIds(normalizedScope.nodeId) ?? []
      : normalizedScope.fileIds;
    if (normalizedScope.kind !== 'repository' && !nodeMembers.includes(item.fileId))
      throw new VerificationRecordError(
        `Test case ${item.id} is outside the recorded verification scope.`
      );
  }
  const record = {
    schemaVersion: /** @type {const} */ (1),
    id,
    repositoryId,
    snapshotRevision,
    command: requiredString(input.command, 'command', 4_000),
    status: /** @type {VerificationStatus} */ (status),
    scope: normalizedScope,
    summary: optionalString(input.summary, 'summary', 4_000),
    sourceUrl,
    sourceCommit,
    counts: counts(input.counts),
    testCases: normalizedCases,
    startedAt,
    completedAt,
    durationMs:
      input.durationMs === undefined
        ? undefined
        : integer(input.durationMs, 'durationMs', 31_536_000_000),
    exitCode,
  };
  if (
    record.status === 'passed' &&
    ((record.counts?.failed ?? 0) > 0 || (record.exitCode !== undefined && record.exitCode !== 0))
  )
    throw new VerificationRecordError(
      'A passed result cannot report failed checks or a nonzero exit code.'
    );
  if (record.status === 'passed' && record.testCases.some((item) => item.status === 'failed'))
    throw new VerificationRecordError('A passed result cannot contain a failed test case.');
  if (record.counts) {
    for (const status of /** @type {const} */ (['passed', 'failed', 'skipped', 'todo'])) {
      const listed = record.testCases.filter((item) => item.status === status).length;
      if (listed > record.counts[status])
        throw new VerificationRecordError(
          `testCases reports more ${status} cases than counts.${status}.`
        );
    }
  }
  if (new TextEncoder().encode(JSON.stringify(record)).byteLength > MAX_RECORD_BYTES)
    throw new VerificationRecordError(`Verification record exceeds ${MAX_RECORD_BYTES} bytes.`);
  return { record, expectedStateRevision };
}

/** @param {Partial<VerificationRecord> & {scope:VerificationScope}} record */
function comparable(record) {
  const {
    importedAt,
    importedStateRevision,
    staleRuleIds,
    untrackedRuleIds,
    staleSnapshot,
    stale,
    scope,
    ...value
  } = record;
  const { ruleFingerprints, ...userScope } = scope;
  return { ...value, scope: userScope };
}

/** @param {VerificationRecord} record @returns {VerificationRecord} */
function freezeRecord(record) {
  Object.freeze(record.scope.fileIds);
  Object.freeze(record.scope.ruleIds);
  if (record.scope.ruleFingerprints) Object.freeze(record.scope.ruleFingerprints);
  Object.freeze(record.scope);
  if (record.counts) Object.freeze(record.counts);
  for (const item of record.testCases ?? []) Object.freeze(item);
  Object.freeze(record.testCases ??= []);
  return Object.freeze(record);
}

/**
 * Append one immutable record, or return the existing record for an identical
 * retry. An ID can never be reused for different result content.
 * @param {readonly VerificationRecord[]} existing
 * @param {unknown} value
 * @param {VerificationContext} context
 * @param {string} importedAt
 */
export function appendVerificationRecord(existing, value, context, importedAt) {
  const normalized = normalize(value, context);
  const prior = existing.find((record) => record.id === normalized.record.id);
  if (prior) {
    if (JSON.stringify(comparable(prior)) === JSON.stringify(comparable(normalized.record)))
      return { runs: existing, record: prior, changed: false };
    throw new VerificationRecordError(
      `Verification ID ${normalized.record.id} already identifies an immutable result.`,
      'VERIFICATION_ID_CONFLICT',
      409
    );
  }
  if (normalized.expectedStateRevision !== context.stateRevision)
    throw new VerificationRecordError(
      'Workspace state changed. Read current metadata and retry the import.',
      'STATE_STALE',
      409
    );
  const imported = timestamp(importedAt, 'importedAt');
  if (!imported) throw new VerificationRecordError('importedAt is required.');
  const record = freezeRecord({
    ...normalized.record,
    importedAt: imported,
    importedStateRevision: context.stateRevision,
  });
  return { runs: Object.freeze([...existing, record]), record, changed: true };
}

/** @param {readonly VerificationRecord[] | undefined} records */
export function freezeVerificationRecords(records = []) {
  return Object.freeze(records.map((record) => freezeRecord(record)));
}

/**
 * @param {VerificationRecord} record
 * @param {string} snapshotRevision
 * @param {ReadonlyMap<string,string>|Record<string,string>|undefined} [currentRuleFingerprints]
 * @param {{resolveNodeFileIds(id:string):readonly string[]|null, fingerprintFileIds?(ids:readonly string[]):string}|undefined} [membershipContext]
 */
export function verificationRecordValidity(
  record,
  snapshotRevision,
  currentRuleFingerprints = undefined,
  membershipContext = undefined
) {
  const staleSnapshot = record.snapshotRevision !== snapshotRevision;
  const current = currentRuleFingerprints instanceof Map
    ? currentRuleFingerprints
    : currentRuleFingerprints && typeof currentRuleFingerprints === 'object'
      ? new Map(Object.entries(currentRuleFingerprints))
      : null;
  const linked = record.scope?.ruleIds ?? [];
  const captured = record.scope?.ruleFingerprints;
  const staleRuleIds = current
    ? linked.filter((ruleId) => !captured?.[ruleId] || captured[ruleId] !== current.get(ruleId))
    : [...(record.staleRuleIds ?? [])];
  const untrackedRuleIds = current
    ? linked.filter((ruleId) => !captured?.[ruleId])
    : [...(record.untrackedRuleIds ?? [])];
  const compactScope = record.scope?.membershipFingerprint ? record.scope : null;
  const currentMembers = compactScope?.nodeId && membershipContext
    ? membershipContext.resolveNodeFileIds(compactScope.nodeId)
    : null;
  const staleMembership = compactScope
    ? membershipContext
      ? !currentMembers ||
        compactScope.memberCount !== new Set(currentMembers).size ||
        compactScope.membershipFingerprint !== membershipContext.fingerprintFileIds?.(currentMembers)
      : Boolean(record.staleMembership)
    : false;
  return {
    staleSnapshot,
    staleRuleIds,
    untrackedRuleIds,
    staleMembership,
    stale: staleSnapshot || staleRuleIds.length > 0 || staleMembership,
  };
}

/** @param {VerificationRecord} record @param {string} snapshotRevision @param {ReadonlyMap<string,string>|Record<string,string>} [currentRuleFingerprints] */
export function verificationRecordIsStale(record, snapshotRevision, currentRuleFingerprints = undefined) {
  return verificationRecordValidity(record, snapshotRevision, currentRuleFingerprints).stale;
}

/**
 * Check one rule attribution within a possibly multi-rule execution. A change
 * to rule B must not invalidate the same run's still-matching attribution to A.
 * @param {VerificationRecord} record
 * @param {string} snapshotRevision
 * @param {readonly string[]} ruleIds
 * @param {ReadonlyMap<string,string>|Record<string,string>|undefined} [currentRuleFingerprints]
 */
export function verificationRecordIsStaleForRules(
  record,
  snapshotRevision,
  ruleIds,
  currentRuleFingerprints = undefined
) {
  if (record.snapshotRevision !== snapshotRevision || record.staleMembership) return true;
  const relevant = new Set(ruleIds ?? []);
  if (!relevant.size) return false;
  return verificationRecordValidity(record, snapshotRevision, currentRuleFingerprints)
    .staleRuleIds.some((ruleId) => relevant.has(ruleId));
}

/**
 * @param {VerificationRecord} record
 * @param {ReadonlySet<string>} selectedFileIds
 * @param {boolean} [repositoryWide]
 * @param {ReadonlySet<string>} [selectedNodeIds]
 * @param {(nodeId:string) => readonly string[] | null} [resolveNodeFileIds]
 */
export function verificationRecordApplies(
  record,
  selectedFileIds,
  repositoryWide = false,
  selectedNodeIds = new Set(),
  resolveNodeFileIds = undefined
) {
  const compactNodeId = record.scope.membershipFingerprint ? record.scope.nodeId : undefined;
  const compactMembers = compactNodeId && !record.staleMembership && resolveNodeFileIds
    ? resolveNodeFileIds(compactNodeId)
    : null;
  return (
    repositoryWide ||
    record.scope.kind === 'repository' ||
    Boolean(compactNodeId && selectedNodeIds.has(compactNodeId)) ||
    record.scope.fileIds.some((fileId) => selectedFileIds.has(fileId)) ||
    Boolean(compactMembers?.some((fileId) => selectedFileIds.has(fileId)))
  );
}
