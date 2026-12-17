/** @typedef {import('../dependency.types.js').DependencyReference} Reference */
/** @typedef {import('../dependency.types.js').Citation} Citation */
/** @typedef {import('../dependency.types.js').DependencyReference['contractSides']} ContractSides */
const SEMANTIC_TYPES = new Set(['call', 'api', 'event', 'data-access']);

/** @param {unknown} value */
const strings = value => (Array.isArray(value) ? value : value == null ? [] : [value])
  .map(item => String(item).trim()).filter(Boolean).sort();
/** @param {unknown} left @param {unknown} right */
const sameStrings = (left, right) => JSON.stringify(strings(left)) === JSON.stringify(strings(right));

/** @param {string | import('../dependency.types.js').Binding} binding */
function bindingName(binding) {
  return typeof binding === 'string'
    ? binding
    : binding.local ?? binding.exported ?? binding.name ?? binding.imported ?? '';
}

/** @param {import('../dependency.types.js').Binding} binding */
function bindingHasAliasIdentity(binding) {
  const visible = binding.local ?? binding.exported ?? binding.name;
  return Boolean(binding.imported && visible && binding.imported !== visible);
}

/** @param {import('../dependency.types.js').Binding} binding */
function structuredBinding(binding) {
  return Object.fromEntries(Object.entries({
    imported: binding.imported,
    local: binding.local,
    exported: binding.exported,
    name: binding.name,
    typeOnly: binding.typeOnly,
    explicitTypeOnly: binding.explicitTypeOnly,
  }).filter(([, value]) => value !== undefined));
}

/**
 * Old design files stored only the visible local name. That identity remains
 * usable for an unaliased import, while an alias must be reviewed because its
 * exported source name cannot be recovered from the old document.
 * @param {Reference} saved
 * @param {Reference} current
 */
export function referenceBindingIdentityStatus(saved, current) {
  if (!saved.bindings) return 'matched';
  const left = saved.bindings ?? [], right = current.bindings ?? [];
  const leftNames = left.map(bindingName).filter(Boolean).sort();
  const rightNames = right.map(bindingName).filter(Boolean).sort();
  if (JSON.stringify(leftNames) !== JSON.stringify(rightNames)) return 'different';
  const leftLegacy = left.some(binding => typeof binding === 'string');
  const rightLegacy = right.some(binding => typeof binding === 'string');
  if (leftLegacy || rightLegacy) {
    const structured = [...left, ...right].filter(binding => typeof binding !== 'string');
    const sourceChanged = Boolean(saved.sourceHash && current.sourceHash &&
      saved.sourceHash !== current.sourceHash);
    return structured.some(bindingHasAliasIdentity) || sourceChanged ? 'uncertain' : 'matched';
  }
  /** @param {import('../dependency.types.js').Binding[]} values */
  const canonical = values => values.map(structuredBinding)
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const leftStructured = left.filter(binding => typeof binding !== 'string');
  const rightStructured = right.filter(binding => typeof binding !== 'string');
  return JSON.stringify(canonical(leftStructured)) === JSON.stringify(canonical(rightStructured)) ? 'matched' : 'different';
}
/** @param {Citation[] | undefined} left @param {Citation[] | undefined} right */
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

/** @param {ContractSides} left @param {ContractSides} right */
function sameContractSides(left, right) {
  for (const side of /** @type {const} */ (['source', 'target'])) {
    const a = left?.[side], b = right?.[side];
    if (Boolean(a) !== Boolean(b)) return false;
    if (a && (!b || a.summary !== b.summary || !sameEvidence(a.evidence, b.evidence))) return false;
  }
  return true;
}

/** @param {Reference} reference */
function hasCitedSemanticIdentity(reference) {
  return Boolean(reference?.description && reference.evidence?.length);
}

/**
 * Compare the identity of two references after their endpoints have been mapped.
 * "uncertain" deliberately keeps same-route semantic records open for review.
 * @param {Reference} saved
 * @param {Reference} current
 * @param {{sourceId?: string | null, targetId?: string | null}} mapped
 */
export function referenceIdentityStatus(saved, current, mapped = {}) {
  if (!saved || !current || saved.type !== current.type) return 'different';
  const sourceId = mapped.sourceId ?? saved.sourceId;
  const targetId = Object.hasOwn(mapped, 'targetId') ? mapped.targetId : saved.targetId;
  if (sourceId !== current.sourceId || (targetId ?? null) !== (current.targetId ?? null)) return 'different';
  if (saved.specifier && saved.specifier !== current.specifier) return 'different';
  // Static imports, dynamic imports, requires and re-exports can share the same
  // route and bindings while having materially different loading semantics.
  // Older portable designs did not always retain `kind`, so only constrain it
  // when the saved design actually recorded one.
  if (saved.kind && !current.kind) return 'uncertain';
  if (saved.kind && current.kind && saved.kind !== current.kind) return 'different';
  const bindings = referenceBindingIdentityStatus(saved, current);
  if (bindings !== 'matched') return bindings;

  if (!SEMANTIC_TYPES.has(saved.type ?? '')) {
    if (saved.operation && saved.operation !== current.operation) return 'different';
    return 'matched';
  }

  if (saved.mechanism && saved.mechanism !== current.mechanism) return 'uncertain';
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

/** Index the candidates once for all saved investigations in one snapshot.
 * @template {Reference & {id:string}} T
 * @param {T[]} records
 * @param {Map<string, T>} [idIndex]
 */
export function indexReferenceIdentities(records, idIndex) {
  const byId = idIndex ?? new Map(records.map(record => [record.id, record]));
  /** @type {Map<string, T[]> | null} */
  let byRoute = null;
  /** @type {Map<string, Map<string, T[]>> | null} */
  let byRouteOperation = null;
  /** @param {Reference} reference @param {{sourceId?: string | null, targetId?: string | null}} mapped */
  const routeKey = (reference, mapped = {}) => JSON.stringify([
    reference.type ?? null,
    mapped.sourceId ?? reference.sourceId ?? null,
    Object.hasOwn(mapped, 'targetId') ? mapped.targetId : reference.targetId ?? null,
  ]);
  /** @param {Map<string, T[]>} map @param {string} key @param {T} record */
  const append = (map, key, record) => {
    const bucket = map.get(key);
    if (bucket) bucket.push(record);
    else map.set(key, [record]);
  };
  const routeIndex = () => {
    if (byRoute) return byRoute;
    const built = new Map();
    for (const record of records) append(built, routeKey(record), record);
    byRoute = built;
    return built;
  };
  const operationIndex = () => {
    if (byRouteOperation) return byRouteOperation;
    const built = new Map();
    for (const record of records) {
      const key = routeKey(record);
      let operations = built.get(key);
      if (!operations) built.set(key, operations = new Map());
      append(operations, record.operation || '', record);
    }
    byRouteOperation = built;
    return built;
  }
  /** @param {T[]} values @param {Set<string>} claimed */
  const available = (values, claimed) => values.filter(candidate => !claimed.has(candidate.id));
  /** @param {Reference} saved @param {Set<string>} claimed @param {{sourceId?: string | null, targetId?: string | null}} mapped */
  function matching(saved, claimed, mapped = {}) {
    const values = saved.operation
      ? operationIndex().get(routeKey(saved, mapped))?.get(saved.operation) ?? []
      : routeIndex().get(routeKey(saved, mapped)) ?? [];
    return available(values, claimed).filter(candidate =>
      referenceIdentityStatus(saved, candidate, mapped) === 'matched');
  }
  /** @param {Reference} saved @param {{sourceId?: string | null, targetId?: string | null}} mapped */
  function route(saved, mapped = {}) {
    return routeIndex().get(routeKey(saved, mapped)) ?? [];
  }
  /** @param {Reference & {id: string}} saved @param {Set<string>} claimed */
  function resolve(saved, claimed) {
    const exact = byId.get(saved.id);
    if (exact && !claimed.has(exact.id) && referenceIdentityStatus(saved, exact) === 'matched') return exact;
    const candidates = matching(saved, claimed);
    return candidates.length === 1 ? candidates[0] : null;
  }
  return {byId, matching, route, resolve};
}

/**
 * Compare details which a preservation or redirect requirement captured in
 * addition to the stable relationship identity. Named operations still give
 * Cthru a useful way to find the current record, but a changed documented
 * contract must not silently certify the old behavior.
 * @param {Reference} saved
 * @param {Reference} current
 * @param {{sourceId?: string | null, targetId?: string | null}} mapped
 */
export function referenceBaselineStatus(saved, current, mapped = {}) {
  const identity = referenceIdentityStatus(saved, current, mapped);
  if (identity !== 'matched' || !SEMANTIC_TYPES.has(saved?.type ?? '')) return identity;
  if (saved.basis && saved.basis !== current.basis) return 'uncertain';
  const comparable = /** @type {const} */ (['description', 'inputs', 'outputs', 'effects', 'errors'])
    .filter(key => saved[key] !== undefined);
  for (const key of comparable) {
    if (key === 'description') {
      if (saved.description !== current.description) return 'uncertain';
    } else if (!sameStrings(saved[key], current[key])) return 'uncertain';
  }
  if (saved.evidence !== undefined && !sameEvidence(saved.evidence, current.evidence)) return 'uncertain';
  if (saved.contractSides !== undefined && !sameContractSides(saved.contractSides, current.contractSides))
    return 'uncertain';
  return 'matched';
}

/** @param {Reference} reference */
export function referenceIdentityLabel(reference) {
  const type = new Map([
    ['api', 'API'], ['call', 'Call'], ['event', 'Event'], ['data-access', 'Data-access'],
    ['process', 'Child process entry'], ['worker', 'Worker entry'], ['stylesheet', 'Stylesheet import'],
  ]).get(reference?.type ?? '') ??
    (reference?.type?.includes('import') ? 'Import' : 'Dependency');
  if (reference?.operation) return `${type} operation “${reference.operation}”`;
  const bindings = (reference?.bindings ?? []).map(binding => {
    if (typeof binding === 'string') return binding;
    const visible = binding.local ?? binding.exported ?? binding.name;
    return binding.imported && visible && binding.imported !== visible
      ? `${binding.imported} as ${visible}`
      : visible ?? binding.imported ?? '';
  }).filter(Boolean).sort();
  if (bindings.length) return `${type} binding${bindings.length === 1 ? '' : 's'} “${bindings.join(', ')}”`;
  if (reference?.description) return `${type} relationship “${reference.description}”`;
  if (reference?.specifier) return `${type} from “${reference.specifier}”`;
  return `${type} relationship`;
}

/** @param {Reference} reference */
export function isSemanticReference(reference) {
  return SEMANTIC_TYPES.has(reference?.type ?? '');
}
