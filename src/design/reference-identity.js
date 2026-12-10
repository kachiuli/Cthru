const SEMANTIC_TYPES = new Set(['call', 'api', 'event', 'data-access']);

const strings = value => (Array.isArray(value) ? value : value == null ? [] : [value])
  .map(item => String(item).trim()).filter(Boolean).sort();
const sameStrings = (left, right) => JSON.stringify(strings(left)) === JSON.stringify(strings(right));
const sameEvidence = (left, right) => JSON.stringify((left ?? []).map(item => ({
  fileId: item.fileId,
  startLine: item.startLine,
  endLine: item.endLine,
})).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))) ===
  JSON.stringify((right ?? []).map(item => ({
    fileId: item.fileId,
    startLine: item.startLine,
    endLine: item.endLine,
  })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));

function sameContractSides(left, right) {
  for (const side of ['source', 'target']) {
    const a = left?.[side], b = right?.[side];
    if (Boolean(a) !== Boolean(b)) return false;
    if (a && (a.summary !== b.summary || !sameEvidence(a.evidence, b.evidence))) return false;
  }
  return true;
}

function hasCitedSemanticIdentity(reference) {
  return Boolean(reference?.description && reference.evidence?.length);
}

/**
 * Compare the identity of two references after their endpoints have been mapped.
 * "uncertain" deliberately keeps same-route semantic records open for review.
 */
export function referenceIdentityStatus(saved, current, mapped = {}) {
  if (!saved || !current || saved.type !== current.type) return 'different';
  const sourceId = mapped.sourceId ?? saved.sourceId;
  const targetId = Object.hasOwn(mapped, 'targetId') ? mapped.targetId : saved.targetId;
  if (sourceId !== current.sourceId || (targetId ?? null) !== (current.targetId ?? null)) return 'different';
  if (saved.specifier && saved.specifier !== current.specifier) return 'different';
  if (saved.bindings && !sameStrings(saved.bindings, current.bindings)) return 'different';

  if (!SEMANTIC_TYPES.has(saved.type)) {
    if (saved.operation && saved.operation !== current.operation) return 'different';
    return 'matched';
  }

  if (saved.operation || current.operation)
    return saved.operation && current.operation && saved.operation === current.operation ? 'matched' :
      saved.operation && current.operation ? 'different' : 'uncertain';

  if (!hasCitedSemanticIdentity(saved) || !hasCitedSemanticIdentity(current)) return 'uncertain';
  const same = saved.description === current.description &&
    sameStrings(saved.inputs, current.inputs) &&
    sameStrings(saved.outputs, current.outputs) &&
    sameStrings(saved.effects, current.effects) &&
    sameStrings(saved.errors, current.errors) &&
    sameEvidence(saved.evidence, current.evidence) &&
    sameContractSides(saved.contractSides, current.contractSides);
  return same ? 'matched' : 'uncertain';
}

export function referenceIdentityLabel(reference) {
  const type = ({ api: 'API', call: 'Call', event: 'Event', 'data-access': 'Data-access' })[reference?.type] ??
    (reference?.type?.includes('import') ? 'Import' : 'Dependency');
  if (reference?.operation) return `${type} operation “${reference.operation}”`;
  const bindings = strings(reference?.bindings);
  if (bindings.length) return `${type} binding${bindings.length === 1 ? '' : 's'} “${bindings.join(', ')}”`;
  if (reference?.description) return `${type} relationship “${reference.description}”`;
  if (reference?.specifier) return `${type} from “${reference.specifier}”`;
  return `${type} relationship`;
}

export function isSemanticReference(reference) {
  return SEMANTIC_TYPES.has(reference?.type);
}
