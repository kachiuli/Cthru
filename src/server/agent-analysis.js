import { createHash, randomUUID } from 'node:crypto';

export const AGENT_ANALYSIS_SCHEMA_VERSION = 1;

const BASES = new Set(['documented', 'inferred', 'unresolved']);
const RELATIONSHIP_TYPES = new Set(['import', 'call', 'api', 'event', 'data-access']);
const ASSESSMENTS = new Set(['violation-found', 'no-violation-found', 'not-evaluated', 'unresolved']);
const GROUP_ID = /^group:[a-z][a-z0-9._-]*$/;
const RELATIONSHIP_ID = /^relationship:[a-z][a-z0-9._-]*$/;

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const unique = (values) => [...new Set(values)];
const sort = (values) => [...values].sort();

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
  return { groups: [], roles: [], relationships: [], assessments: [] };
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
  for (const file of snapshot.files) {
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
    for (const symbol of file.symbols ?? []) ids.add(symbol.id);
  }
  for (const edge of snapshot.edges) ids.add(edge.id);
  return ids;
}

function fileForNode(snapshot, nodeId) {
  for (const file of snapshot.files) {
    if (file.id === nodeId || file.symbols?.some((symbol) => symbol.id === nodeId)) return file;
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
    evidence,
  ]);
}

function normalizeGroup(value, index, snapshot) {
  if (!isRecord(value)) throw new AgentAnalysisError(`groups[${index}] must be an object.`);
  const id = requiredString(value.id, `groups[${index}].id`, 120);
  if (!GROUP_ID.test(id)) throw new AgentAnalysisError(`groups[${index}].id must use group:<stable-slug>.`);
  const parentId = requiredString(value.parentId, `groups[${index}].parentId`, 120);
  const fileIds = unique(stringList(value.fileIds, `groups[${index}].fileIds`, 20_000));
  const knownFiles = new Set(snapshot.files.map((file) => file.id));
  if (fileIds.some((fileId) => !knownFiles.has(fileId))) {
    throw new AgentAnalysisError(`groups[${index}] contains an unknown file ID.`);
  }
  const evidence = validateEvidence(value.evidence, snapshot, `groups[${index}].evidence`);
  const group = {
    id,
    title: requiredString(value.title, `groups[${index}].title`, 300),
    parentId,
    fileIds,
    evidence,
    sourceHashes: {
      ...Object.fromEntries(
        fileIds.map((fileId) => [fileId, snapshot.files.find((file) => file.id === fileId).hash])
      ),
      ...evidenceHashes(evidence, snapshot),
    },
    stale: false,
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
    stale: false,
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
  return {
    id,
    sourceId: requiredString(value.sourceId, `relationships[${index}].sourceId`, 1_000),
    targetId: requiredString(value.targetId, `relationships[${index}].targetId`, 1_000),
    type,
    operation: optionalString(value.operation, `relationships[${index}].operation`, 500),
    description: requiredString(value.description, `relationships[${index}].description`),
    basis,
    inputs: stringList(value.inputs ?? [], `relationships[${index}].inputs`),
    outputs: stringList(value.outputs ?? [], `relationships[${index}].outputs`),
    effects: stringList(value.effects ?? [], `relationships[${index}].effects`),
    errors: stringList(value.errors ?? [], `relationships[${index}].errors`),
    evidence,
    sourceHashes: evidenceHashes(evidence, snapshot),
    stale: false,
    updatedAt: new Date().toISOString(),
  };
}

function ruleFingerprint(entry) {
  return hash([entry.rule, entry.evaluation.included, entry.evaluation.excluded]);
}

function normalizeAssessment(value, index, snapshot, rules) {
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
  if (JSON.stringify(fileIds) !== JSON.stringify(sort(entry.evaluation.included))) {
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
    ruleId,
    fileIds,
    assessment,
    reasoning: requiredString(value.reasoning, `assessments[${index}].reasoning`),
    uncertainty: optionalString(value.uncertainty, `assessments[${index}].uncertainty`),
    evidence,
    sourceHashes: evidenceHashes(evidence, snapshot),
    ruleFingerprint: ruleFingerprint(entry),
    snapshotRevision: snapshot.revision,
    stale: false,
    updatedAt: new Date().toISOString(),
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
  assessments: 'ruleId',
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
    const reference = child?.id ?? role?.nodeId ?? relationship?.id;
    if (reference) {
      throw new AgentAnalysisError(
        `Group ${groupId} is still referenced by ${reference}. Remove or replace every typed reference in the same update.`
      );
    }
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
  for (const group of analysis.groups.filter((record) => !record.stale)) ids.add(group.id);
  for (const role of analysis.roles.filter((record) => !record.stale)) {
    if (!ids.has(role.nodeId)) throw new AgentAnalysisError(`Role names an unknown node ${role.nodeId}.`);
  }
  for (const relationship of analysis.relationships.filter((record) => !record.stale)) {
    if (!ids.has(relationship.sourceId) || !ids.has(relationship.targetId)) {
      throw new AgentAnalysisError(`Relationship ${relationship.id} names an unknown endpoint.`);
    }
    if (relationship.sourceId === relationship.targetId) {
      throw new AgentAnalysisError(`Relationship ${relationship.id} must connect two different nodes.`);
    }
  }
}

function supportingFiles(analysis, snapshot, nodeId) {
  const direct = fileForNode(snapshot, nodeId);
  if (direct) return [direct];
  const directoryMembers = directoryFiles(snapshot, nodeId);
  if (directoryMembers.length) return directoryMembers;
  const memberIds =
    analysis.groups.find((group) => group.id === nodeId)?.fileIds ??
    snapshot.components.find((component) => component.id === nodeId)?.fileIds ??
    snapshot.packages?.find((pkg) => pkg.id === nodeId)?.fileIds ??
    [];
  const members = new Set(memberIds);
  return snapshot.files.filter((file) => members.has(file.id));
}

function attachEndpointHashes(analysis, snapshot, updatedRoleIds, updatedRelationshipIds) {
  const semanticNodes = directoryDependencyState(snapshot);
  for (const group of analysis.groups) {
    semanticNodes.set(group.id, {
      semanticFingerprint: groupSemanticFingerprint(group),
      stale: group.stale,
    });
  }
  const addFiles = (record, files, endpointIds) => ({
    ...record,
    sourceHashes: {
      ...(record.sourceHashes ?? {}),
      ...Object.fromEntries(files.map((file) => [file.id, file.hash])),
    },
    semanticDependencies: Object.fromEntries(
      endpointIds
        .filter((id) => semanticNodes.has(id))
        .map((id) => [id, semanticNodes.get(id).semanticFingerprint])
    ),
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
              ...supportingFiles(analysis, snapshot, relationship.targetId),
            ],
            [relationship.sourceId, relationship.targetId]
          )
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
  for (const field of ['groups', 'roles', 'relationships', 'assessments']) {
    if (field in update && !Array.isArray(update[field])) {
      throw new AgentAnalysisError(`${field} must be an array when supplied.`);
    }
  }
  const removals = normalizeRemovals(update.remove, current);
  const groups = update.groups?.map((item, index) => normalizeGroup(item, index, snapshot));
  const roles = update.roles?.map((item, index) => normalizeRole(item, index, snapshot));
  const relationships = update.relationships?.map((item, index) =>
    normalizeRelationship(item, index, snapshot)
  );
  const assessments = update.assessments?.map((item, index) =>
    normalizeAssessment(item, index, snapshot, rules)
  );
  const updatedRoleIds = new Set((roles ?? []).map((role) => role.nodeId));
  const updatedRelationshipIds = new Set((relationships ?? []).map((relationship) => relationship.id));
  const previousGroups = new Map((current.groups ?? []).map((group) => [group.id, group]));
  const changedGroupIds = new Set(
    (groups ?? [])
      .filter((group) => {
        const previous = previousGroups.get(group.id);
        return previous && groupSemanticFingerprint(previous) !== group.semanticFingerprint;
      })
      .map((group) => group.id)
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
      withoutRemoved(current.assessments, removals.assessments, 'ruleId'),
      assessments,
      'ruleId'
    ),
  };
  analysis.roles = analysis.roles.map((role) =>
    !updatedRoleIds.has(role.nodeId) && changedGroupIds.has(role.nodeId) ? { ...role, stale: true } : role
  );
  analysis.relationships = analysis.relationships.map((relationship) =>
    !updatedRelationshipIds.has(relationship.id) &&
    (changedGroupIds.has(relationship.sourceId) || changedGroupIds.has(relationship.targetId))
      ? { ...relationship, stale: true }
      : relationship
  );
  validateRemovedGroupReferences(analysis, removals.groups);
  validateGroupHierarchy(analysis.groups.filter((record) => !record.stale));
  validateEndpoints(analysis, snapshot);
  analysis = attachEndpointHashes(analysis, snapshot, updatedRoleIds, updatedRelationshipIds);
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
          analysis.assessments.find((item) => item.ruleId === record.ruleId)
        ),
      ].filter(Boolean)
    : [...analysis.groups, ...analysis.roles, ...analysis.relationships, ...analysis.assessments];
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

function semanticDependenciesCurrent(record, groupState, endpointIds) {
  const groupIds = unique(endpointIds.filter((id) => groupState.has(id))).sort();
  if (groupIds.length === 0) return true;
  if (!isRecord(record.semanticDependencies)) return false;
  const storedIds = Object.keys(record.semanticDependencies).sort();
  return (
    JSON.stringify(storedIds) === JSON.stringify(groupIds) &&
    groupIds.every((id) => record.semanticDependencies[id] === groupState.get(id).semanticFingerprint)
  );
}

export function markAgentAnalysisStale(analysis = emptyAgentAnalysis(), snapshot, rules) {
  const structuralIds = knownStructuralIds(snapshot);
  const groups = (analysis.groups ?? []).map((group) => {
    const semanticFingerprint = groupSemanticFingerprint(group);
    return {
      ...group,
      semanticFingerprint,
      stale:
        group.stale === true ||
        !hashesCurrent(group, snapshot) ||
        !Array.isArray(group.fileIds) ||
        group.fileIds.some((fileId) => !structuralIds.has(fileId)),
    };
  });
  const groupState = new Map(groups.map((group) => [group.id, group]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const group of groups) {
      if (
        !group.stale &&
        group.parentId !== 'repository' &&
        (groupState.get(group.parentId)?.stale ?? true)
      ) {
        group.stale = true;
        changed = true;
      }
    }
  }
  const semanticState = directoryDependencyState(snapshot);
  for (const [id, group] of groupState) semanticState.set(id, group);
  const knownIds = new Set([...structuralIds, ...groups.map((group) => group.id)]);
  const roles = (analysis.roles ?? []).map((role) => ({
    ...role,
    stale:
      role.stale === true ||
      !hashesCurrent(role, snapshot) ||
      !knownIds.has(role.nodeId) ||
      !semanticDependenciesCurrent(role, semanticState, [role.nodeId]) ||
      Boolean(groupState.get(role.nodeId)?.stale),
  }));
  const relationships = (analysis.relationships ?? []).map((relationship) => ({
    ...relationship,
    stale:
      relationship.stale === true ||
      !hashesCurrent(relationship, snapshot) ||
      !knownIds.has(relationship.sourceId) ||
      !knownIds.has(relationship.targetId) ||
      !semanticDependenciesCurrent(relationship, semanticState, [
        relationship.sourceId,
        relationship.targetId,
      ]) ||
      Boolean(groupState.get(relationship.sourceId)?.stale) ||
      Boolean(groupState.get(relationship.targetId)?.stale),
  }));
  const ruleMap = new Map(rules.map((entry) => [entry.rule.id, entry]));
  const assessments = (analysis.assessments ?? []).map((assessment) => {
    const entry = ruleMap.get(assessment.ruleId);
    return {
      ...assessment,
      stale:
        assessment.stale === true ||
        !entry ||
        entry.stale ||
        assessment.snapshotRevision !== snapshot.revision ||
        assessment.ruleFingerprint !== ruleFingerprint(entry) ||
        !hashesCurrent(assessment, snapshot),
    };
  });
  return { groups, roles, relationships, assessments };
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
    const symbol = file?.symbols?.find((candidate) => candidate.id === id);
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
      const endpointFiles = [relationship.sourceId, relationship.targetId].flatMap((nodeId) =>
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
  throw new AgentAnalysisError('Selection is missing from the current workspace.');
}

function compactFile(file, selectedSymbolId) {
  const symbols = [...(file.symbols ?? [])].sort(
    (left, right) => Number(right.id === selectedSymbolId) - Number(left.id === selectedSymbolId)
  );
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
    exports: (file.exports ?? []).slice(0, 100).map((record) => ({
      name: String(record.name ?? '').slice(0, 500),
      localName: record.localName === null ? null : String(record.localName ?? '').slice(0, 500),
      typeOnly: Boolean(record.typeOnly),
      line: record.line,
      source: record.source === null ? null : String(record.source ?? '').slice(0, 1_000),
    })),
    symbols: symbols.slice(0, 30).map((symbol) => ({
      id: symbol.id,
      name: symbol.name,
      qualifiedName: symbol.qualifiedName,
      kind: symbol.kind,
      signature: String(symbol.signature ?? '').slice(0, 1_500),
      parameters: (symbol.parameters ?? []).slice(0, 12).map((parameter) => ({
        name: String(parameter.name ?? '').slice(0, 200),
        type: parameter.type === null ? null : String(parameter.type ?? '').slice(0, 500),
        optional: Boolean(parameter.optional),
        rest: Boolean(parameter.rest),
        default: parameter.default === null ? null : String(parameter.default ?? '').slice(0, 500),
      })),
      parametersTruncated: (symbol.parameters ?? []).length > 12,
      returnType: symbol.returnType === null ? null : String(symbol.returnType ?? '').slice(0, 1_000),
      documentation: String(symbol.documentation ?? '').slice(0, 2_000),
      startLine: symbol.startLine,
      endLine: symbol.endLine,
      selected: symbol.id === selectedSymbolId,
    })),
  };
}

function boundedRecords(records, maximumItems, maximumCharacters) {
  const items = [];
  let characters = 2;
  for (const record of records) {
    if (items.length >= maximumItems) break;
    const size = JSON.stringify(record).length + 1;
    if (characters + size > maximumCharacters) break;
    items.push(record);
    characters += size;
  }
  return {
    items,
    total: records.length,
    truncated: items.length < records.length,
  };
}

function boundedStrings(values, maximumItems = 30, maximumCharacters = 20_000) {
  const items = [];
  let characters = 2;
  for (const raw of values ?? []) {
    if (items.length >= maximumItems) break;
    const value = String(raw).slice(0, 1_000);
    const size = JSON.stringify(value).length + 1;
    if (characters + size > maximumCharacters) break;
    items.push(value);
    characters += size;
  }
  return { items, truncated: items.length < (values?.length ?? 0) };
}

function publicAnalysisRecord(record) {
  const { sourceHashes, ruleFingerprint, semanticFingerprint, semanticDependencies, ...value } = record;
  const result = { ...value };
  if (Array.isArray(value.fileIds)) {
    const bounded = boundedStrings(value.fileIds, 250, 40_000);
    result.fileIds = bounded.items;
    if (bounded.truncated) {
      result.fileCount = value.fileIds.length;
      result.fileIdsTruncated = true;
    }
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

function compactSelection(selected) {
  const fileIds = boundedStrings(selected.fileIds, 250, 40_000);
  const common = {
    kind: selected.kind,
    id: selected.id,
    title: String(selected.title ?? '').slice(0, 1_000),
    fileIds: fileIds.items,
    fileCount: selected.fileIds.length,
    fileIdsTruncated: fileIds.truncated,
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
        typeOnly: Boolean(selected.edge.typeOnly),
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
  const fileSet = new Set(selected.fileIds);
  const incidentEdges = snapshot.edges.filter(
    (edge) => fileSet.has(edge.sourceId) || fileSet.has(edge.targetId)
  );
  const neighbors = unique(incidentEdges.flatMap((edge) => [edge.sourceId, edge.targetId]).filter(Boolean));
  const allContextIds = unique([...selected.fileIds, ...neighbors]);
  const contextIds = allContextIds.slice(0, 30);
  const files = contextIds
    .map((fileId) => snapshot.files.find((file) => file.id === fileId))
    .filter(Boolean)
    .map((file) => compactFile(file, selected.symbol?.id));
  const excerpts = [];
  for (const fileId of selected.fileIds.slice(0, 3)) {
    const file = snapshot.files.find((candidate) => candidate.id === fileId);
    if (!file?.readable) continue;
    const startLine = selected.symbol ? Math.max(1, selected.symbol.startLine - 12) : 1;
    const requestedEnd = selected.symbol ? selected.symbol.endLine + 12 : 120;
    const endLine = Math.min(requestedEnd, startLine + 119);
    try {
      const excerpt = await source(fileId, startLine, endLine);
      const text = excerpt.text.slice(0, 16_000);
      const deliveredLines = text.split(/\r?\n/).length;
      excerpts.push({
        ...excerpt,
        text,
        endLine: Math.min(excerpt.endLine, excerpt.startLine + deliveredLines - 1),
        textTruncated: text.length < excerpt.text.length,
        fileId,
        hash: file.hash,
      });
    } catch (error) {
      excerpts.push({ fileId, error: error.message });
    }
  }
  const applicableRules = rules
    .filter((entry) => entry.evaluation.included.some((fileId) => fileSet.has(fileId)))
    .map((entry) => ({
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
      findings: entry.evaluation.findings.slice(0, 100),
      findingsCount: entry.evaluation.findings.length,
      findingsTruncated: entry.evaluation.findings.length > 100,
    }));
  const relevantGroups = analysis.groups.filter((group) =>
    group.fileIds.some((fileId) => fileSet.has(fileId))
  );
  const relevantIds = new Set([selected.id, ...selected.fileIds, ...relevantGroups.map((group) => group.id)]);
  const nodeIsRelevant = (nodeId) => {
    if (relevantIds.has(nodeId)) return true;
    const direct = fileForNode(snapshot, nodeId);
    if (direct && fileSet.has(direct.id)) return true;
    return supportingFiles(analysis, snapshot, nodeId).some((file) => fileSet.has(file.id));
  };
  const savedGroups = boundedRecords(relevantGroups.map(publicAnalysisRecord), 100, 80_000);
  const savedRoles = boundedRecords(
    analysis.roles.filter((role) => nodeIsRelevant(role.nodeId)).map(publicAnalysisRecord),
    100,
    80_000
  );
  const savedRelationships = boundedRecords(
    analysis.relationships
      .filter(
        (relationship) => nodeIsRelevant(relationship.sourceId) || nodeIsRelevant(relationship.targetId)
      )
      .map(publicAnalysisRecord),
    100,
    100_000
  );
  const savedAssessments = boundedRecords(
    analysis.assessments
      .filter((assessment) => applicableRules.some((rule) => rule.id === assessment.ruleId))
      .map(publicAnalysisRecord),
    100,
    100_000
  );
  const boundedEdges = boundedRecords(incidentEdges, 300, 100_000);
  const boundedRules = boundedRecords(applicableRules, 100, 100_000);
  const boundedFiles = boundedRecords(files, 30, 160_000);
  const publicSelection = compactSelection(selected);
  const selectedSymbolCount = snapshot.files
    .filter((file) => fileSet.has(file.id))
    .reduce((total, file) => total + (file.symbols?.length ?? 0), 0);
  const returnedSymbolCount = boundedFiles.items
    .filter((file) => fileSet.has(file.id))
    .reduce((total, file) => total + (file.symbols?.length ?? 0), 0);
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
  return {
    schemaVersion: AGENT_ANALYSIS_SCHEMA_VERSION,
    repositoryId: id,
    repository: { name: snapshot.name, root: snapshot.root },
    snapshotRevision: snapshot.revision,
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
    applicableRuleCount: applicableRules.length,
    applicableRulesTruncated: boundedRules.truncated,
    savedAnalysis: {
      groups: savedGroups.items,
      roles: savedRoles.items,
      relationships: savedRelationships.items,
      assessments: savedAssessments.items,
    },
    truncated: {
      groups: savedGroups.truncated,
      roles: savedRoles.truncated,
      relationships: savedRelationships.truncated,
      assessments: savedAssessments.truncated,
    },
    pages: {
      files: page('files', selected.fileIds.length, publicSelection.fileIds.length),
      symbols: page('symbols', selectedSymbolCount, returnedSymbolCount),
      edges: page('edges', incidentEdges.length, boundedEdges.items.length),
      ruleFindings: {
        ...page('findings', applicableFindingCount, returnedFindingCount),
        byRule: boundedRules.items.map((rule) => ({
          ruleId: rule.id,
          total: rule.findingsCount,
          returned: rule.findings.length,
          nextOffset: rule.findings.length < rule.findingsCount ? rule.findings.length : null,
        })),
      },
    },
    limits: {
      contextFiles: 30,
      sourceFiles: 3,
      sourceLinesPerFile: 120,
      incidentEdges: 300,
    },
  };
}
