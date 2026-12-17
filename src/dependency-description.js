/** @typedef {import('./dependency.types.js').DependencyReference} DependencyReference */
/** @typedef {import('./dependency.types.js').Binding} Binding */
const IMPORT_TYPES = new Set(['import', 'runtime-import', 'type-import']);

/** @param {string | undefined} kind */
export const isNodeEntry = kind => kind === 'process' || kind === 'worker';

/** Name the package shared by its public entry points. Keep URL dependencies distinct.
 * @param {string | undefined} specifier */
export function packageSpecifier(specifier = '') {
  if (/^[a-z][a-z\d+.-]*:/i.test(specifier) && !specifier.startsWith('node:')) return specifier;
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** @param {unknown} value */
const capital = value => {
  const text = String(value ?? '').trim();
  return text ? text[0].toUpperCase() + text.slice(1) : '';
};

/** @param {DependencyReference} reference */
export function dependencyBindingNames(reference = {}) {
  const values = reference.bindingNames ?? reference.bindings ?? [];
  return [...new Set(values.map(binding => typeof binding === 'string'
    ? binding
    : binding?.imported || binding?.name || binding?.local || binding?.exported).filter(value => typeof value === 'string' && value.length > 0))];
}

/** @param {string | Binding} binding */
export function dependencyBindingLabel(binding) {
  if (typeof binding === 'string') return binding;
  const visible = binding?.local ?? binding?.exported ?? binding?.name;
  const name = binding?.imported && visible && visible !== binding.imported
    ? `${binding.imported} as ${visible}`
    : visible || binding?.imported || 'binding';
  if (binding?.typeOnly) return `${name} (${binding.explicitTypeOnly ? 'explicit type' : 'type only'})`;
  return name;
}

/** A portable identity for one imported or exported member. The identity keeps
 * the source name separate from its local alias so a design can select one
 * member from a shared import statement without depending on source order.
 * @param {string | Binding} binding */
export function dependencyBindingIdentity(binding) {
  if (typeof binding === 'string') return `name:${binding}`;
  return JSON.stringify({
    imported: binding?.imported ?? binding?.name ?? binding?.exported ?? '',
    local: binding?.local ?? binding?.name ?? binding?.exported ?? '',
    exported: binding?.exported ?? '',
    typeOnly: Boolean(binding?.typeOnly),
  });
}

/** Return the scanner statement behind an individually selectable binding.
 * @param {string | DependencyReference} reference */
export function dependencySourceReferenceId(reference) {
  return String(typeof reference === 'string' ? reference : reference?.id ?? '').split(':binding:', 1)[0];
}

/** Split one source statement into individually selectable design references.
 * The scanner keeps the statement as one structural fact. Design documents use
 * these derived IDs to preserve a deliberate choice of one imported member.
 * @template {DependencyReference & {id?: string}} T
 * @param {T} reference
 * @returns {T[]} */
export function splitDependencyReferenceBindings(reference) {
  const bindings = reference?.bindings ?? [];
  if (!reference?.id || bindings.length <= 1) return [reference];
  return bindings.map(binding => ({
    ...reference,
    id: `${reference.id}:binding:${encodeURIComponent(dependencyBindingIdentity(binding))}`,
    bindings: [binding],
  }));
}

/** @param {DependencyReference} reference */
export function dependencyTypeLabel(reference = {}) {
  const type = reference.type;
  if (reference.moduleLoad === 'asset' || type === 'stylesheet') return 'Stylesheet import';
  if (reference.kind === 'process' || type === 'process') return 'Child process entry';
  if (reference.kind === 'worker' || type === 'worker') return 'Worker entry';
  if (type === 'api') return 'API request';
  if (type === 'call') return 'Function call';
  if (type === 'event') return 'Event';
  if (type === 'data-access') return 'Data access';
  if (type === 'type-import' || reference.typeOnly) return 'Type-only import';
  if (reference.moduleLoad === 'erased') return 'Import erased from runtime';
  if (reference.moduleLoad === 'uncertain') return 'Import with uncertain runtime status';
  if (reference.kind === 'dynamic-import') return 'Dynamic import';
  if (reference.kind === 'reexport' || reference.kind === 're-export') return 'Re-export';
  if (reference.kind === 'require') return 'Require';
  if (type === 'runtime-import' || reference.moduleLoad === 'runtime') return 'Runtime import';
  if (IMPORT_TYPES.has(type ?? '') || reference.kind === 'import') return 'Import';
  return capital(String(type || reference.kind || 'dependency').replace(/[-_]/g, ' '));
}

/** @param {DependencyReference} reference */
export function dependencyVerb(reference = {}) {
  const type = reference.type;
  if (reference.moduleLoad === 'asset' || type === 'stylesheet') return 'references the stylesheet';
  if (reference.kind === 'process' || type === 'process') return 'can start a child process at';
  if (reference.kind === 'worker' || type === 'worker') return 'can start a worker at';
  if (type === 'api') return 'sends a request to';
  if (type === 'call') return 'calls';
  if (type === 'event') return 'sends an event to';
  if (type === 'data-access') return 'accesses';
  if (type === 'type-import' || reference.typeOnly) return 'uses types from';
  if (reference.moduleLoad === 'erased') return 'references without a runtime load from';
  if (reference.moduleLoad === 'uncertain') return 'may load';
  if (reference.kind === 'reexport' || reference.kind === 're-export') return 're-exports from';
  if (reference.kind === 'dynamic-import') return 'dynamically imports';
  if (reference.kind === 'require') return 'requires';
  if (reference.moduleLoadReason === 'side-effect-import') return 'loads';
  return 'imports from';
}

/** @param {DependencyReference} reference */
export function dependencyOperation(reference = {}) {
  const bindings = dependencyBindingNames(reference);
  if (bindings.length && (!reference.operation || reference.operation === reference.specifier)) return bindings.join(', ');
  if (reference.operation) return String(reference.operation);
  if (bindings.length) return bindings.join(', ');
  if (reference.specifier) return String(reference.specifier);
  return dependencyTypeLabel(reference);
}

/** A human-readable identity for one dependency record. This deliberately
 * preserves local aliases so parallel imports on the same route remain
 * distinguishable in selection and evidence controls.
 * @param {DependencyReference} reference */
export function dependencyReferenceLabel(reference = {}) {
  const importLike = IMPORT_TYPES.has(reference.type ?? '') ||
    ['import', 'require', 'reexport', 're-export', 'dynamic-import'].includes(reference.kind ?? '');
  const bindings = (reference.bindings?.length ? reference.bindings : reference.bindingNames ?? [])
    .map(dependencyBindingLabel);
  const operation = importLike && bindings.length ? bindings.join(', ') : dependencyOperation(reference);
  const parts = [operation, dependencyTypeLabel(reference)];
  if (reference.line) parts.push(`line ${reference.line}`);
  if (reference.specifier && reference.specifier !== operation) parts.push(reference.specifier);
  if (reference.resolution === 'unresolved') parts.push('unresolved target');
  if (reference.moduleLoad === 'uncertain') parts.push('runtime status uncertain');
  return [...new Set(parts.filter(Boolean))].join(' · ');
}

/** @param {DependencyReference} reference @param {{source?: string, target?: string}} names */
export function dependencyRoute(reference = {}, names = {}) {
  const source = names.source ?? reference.sourcePath ?? reference.path ?? reference.sourceId ?? 'Unknown source';
  const target = names.target ?? reference.targetPath ?? reference.specifier ?? reference.targetId ?? 'Unresolved target';
  return `${source} → ${target}`;
}

/** @param {DependencyReference} reference @param {{includeSpecifier?: boolean}} names */
export function dependencyDetail(reference = {}, names = {}) {
  const parts = [dependencyTypeLabel(reference), dependencyOperation(reference)];
  const line = reference.line ? `line ${reference.line}` : '';
  if (line) parts.push(line);
  if (reference.resolution === 'unresolved') parts.push('unresolved');
  if (reference.moduleLoad === 'uncertain') parts.push('runtime status uncertain');
  if (names.includeSpecifier && reference.specifier && reference.specifier !== dependencyOperation(reference))
    parts.push(reference.specifier);
  return [...new Set(parts.filter(Boolean))].join(' · ');
}

/** @param {DependencyReference[]} references @param {DependencyReference & {count?: number}} fallback */
export function dependencyBundleLabel(references = [], fallback = {}) {
  const operations = [...new Set(references.map(dependencyOperation).filter(Boolean))];
  const count = references.length || Number(fallback.count) || 0;
  const importRecords = references.filter(reference => IMPORT_TYPES.has(reference.type ?? '') ||
    ['import', 'require', 'reexport', 're-export', 'dynamic-import'].includes(reference.kind ?? ''));
  if (count === 1) return operations[0] ?? dependencyTypeLabel(references[0] ?? fallback);
  if (importRecords.length === count && count) {
    const members = [...new Set(importRecords.flatMap(dependencyBindingNames))];
    const statements = new Set(importRecords.map((reference, index) =>
      dependencySourceReferenceId(reference) || `reference:${index}`));
    const suffix = members.length === 0 ? ''
      : members.length <= 2 && members.join(', ').length <= 25 ? ` · ${members.join(', ')}`
        : ` · ${members.length} members`;
    const statementCount = statements.size || count;
    return `${statementCount} import${statementCount === 1 ? '' : 's'}${suffix}`;
  }
  if (operations.length === 2 && operations.join(', ').length <= 30) return `${count} relationships · ${operations.join(', ')}`;
  const kinds = [...new Set(references.map(dependencyTypeLabel))];
  if (count && kinds.length === 1) {
    const plural = ({
      'API request': 'API requests',
      'Function call': 'function calls',
      Event: 'events',
      'Data access': 'data accesses',
      'Child process entry': 'child process entries',
      'Worker entry': 'worker entries',
      'Stylesheet import': 'stylesheet imports',
    })[kinds[0]];
    if (plural) return `${count} ${plural}`;
  }
  return count ? `${count} dependencies` : dependencyTypeLabel(fallback);
}

/** Use one vocabulary for a bundled dependency everywhere it is shown.
 * A scanner statement can contain several named bindings, while Design can
 * edit each binding separately. Calling all three values "dependencies" made
 * large routes appear to change size between Explore and Design.
 * @param {DependencyReference[]} references */
export function dependencyBundleCounts(references = []) {
  const sourceFiles = new Set();
  const statements = new Set();
  const members = new Set();
  let editableOccurrences = 0;
  for (const [index, reference] of references.entries()) {
    const statement = dependencySourceReferenceId(reference) || `reference:${index}`;
    statements.add(statement);
    sourceFiles.add(reference.sourcePath ?? reference.path ?? reference.sourceId ?? `unknown:${statement}`);
    const bindings = reference.bindings?.length ? reference.bindings : reference.bindingNames ?? [];
    if (bindings.length) {
      editableOccurrences += bindings.length;
      for (const binding of bindings) members.add(dependencyBindingIdentity(binding));
    } else {
      editableOccurrences++;
      // Calls, requests and events normally carry an operation rather than an
      // import binding. Count that named operation with the same vocabulary so
      // a route does not misleadingly report zero distinct names.
      const operation = dependencyOperation(reference);
      if (operation) members.add(`operation:${operation}`);
    }
  }
  return {
    sourceFiles: sourceFiles.size,
    statements: statements.size,
    distinctMembers: members.size,
    editableOccurrences,
  };
}

/** @param {DependencyReference[]} references */
export function dependencyBundleCountLabel(references = []) {
  const counts = dependencyBundleCounts(references);
  return `${counts.sourceFiles} source file${counts.sourceFiles === 1 ? '' : 's'} · ` +
    `${counts.statements} source statement${counts.statements === 1 ? '' : 's'} · ` +
    `${counts.distinctMembers} distinct name${counts.distinctMembers === 1 ? '' : 's'} · ` +
    `${counts.editableOccurrences} editable occurrence${counts.editableOccurrences === 1 ? '' : 's'}`;
}

/** Explain which count is the unit changed by Design.
 * @param {DependencyReference[]} references */
export function dependencyBundleCountExplanation(references = []) {
  const example = references.length ? dependencyOperation(references[0]) : '';
  return (example ? `Selecting “${example}” changes only that row. ` : '') +
    'The same name in another file or statement stays unchanged unless you select it too.';
}

/** Group editable occurrences by their source file and scanner statement.
 * `selectionId` lets callers retain a derived occurrence ID while grouping by
 * the original source statement.
 * @param {(DependencyReference & {selectionId?:string})[]} references */
export function dependencyReferenceGroups(references = []) {
  /** @type {Map<string, {key:string, label:string, sourcePath:string, purpose?:string, referenceIds:string[], statements:{key:string, label:string, referenceIds:string[]}[]}>} */
  const files = new Map();
  const byStatement = new Map();
  const seen = new Set();
  for (const [index, reference] of references.entries()) {
    const statementKey = dependencySourceReferenceId(reference) || `reference:${index}`;
    const fileKey = reference.sourcePath ?? reference.path ?? reference.sourceId ?? `unknown:${statementKey}`;
    const file = files.get(fileKey) ?? {
      key: fileKey, label: reference.sourcePath ?? reference.path ?? reference.sourceId ?? 'Unknown source',
      ...(reference.purpose && {purpose:reference.purpose}),
      sourcePath: reference.sourcePath ?? reference.path ?? '', referenceIds: [], statements: [],
    };
    if (!files.has(fileKey)) files.set(fileKey, file);
    const selectionId = reference.selectionId ?? reference.id ?? statementKey;
    // Like the scanner statement IDs, design occurrence IDs are unique across files.
    if (seen.has(selectionId)) continue;
    seen.add(selectionId);
    let statement = byStatement.get(statementKey);
    if (!statement) {
      const detail = reference.line ? `line ${reference.line}` : dependencyTypeLabel(reference);
      statement = { key: statementKey, label: detail, referenceIds: [] };
      byStatement.set(statementKey, statement);
      file.statements.push(statement);
    }
    file.referenceIds.push(selectionId);
    statement.referenceIds.push(selectionId);
  }
  return [...files.values()];
}

/** @param {DependencyReference} reference @param {{source?: string, target?: string}} names */
export function dependencySentence(reference = {}, names = {}) {
  const source = names.source ?? reference.sourcePath ?? reference.sourceId ?? 'The source';
  const target = names.target ?? reference.targetPath ?? reference.specifier ?? reference.targetId ?? 'an unresolved target';
  const bindings = (reference.bindings ?? reference.bindingNames ?? []).map(dependencyBindingLabel);
  const detail = reference.operation && reference.operation !== reference.specifier
    ? reference.operation : bindings.join(', ');
  const limitation = reference.resolution === 'unresolved' ? ' · target unresolved' : '';
  return `${source} ${dependencyVerb(reference)} ${target}${detail ? ' (' + detail + ')' : ''}${limitation}.`;
}
