/** @typedef {import('./dependency.types.js').DependencyReference} DependencyReference */
/** @typedef {import('./dependency.types.js').Binding} Binding */
const IMPORT_TYPES = new Set(['import', 'runtime-import', 'type-import']);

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
  const name = binding?.imported && binding.local && binding.local !== binding.imported
    ? `${binding.imported} as ${binding.local}`
    : binding?.imported || binding?.name || binding?.local || binding?.exported || 'binding';
  if (binding?.typeOnly) return `${name} (${binding.explicitTypeOnly ? 'explicit type' : 'type only'})`;
  return name;
}

/** @param {DependencyReference} reference */
export function dependencyTypeLabel(reference = {}) {
  const type = reference.type;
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
  if (type === 'api') return 'sends a request to';
  if (type === 'call') return 'calls';
  if (type === 'event') return 'sends an event to';
  if (type === 'data-access') return 'accesses';
  if (type === 'type-import' || reference.typeOnly) return 'uses types from';
  if (reference.moduleLoad === 'erased') return 'references without a runtime load from';
  if (reference.moduleLoad === 'uncertain') return 'may load';
  if (reference.kind === 'reexport' || reference.kind === 're-export') return 're-exports from';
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
    const suffix = members.length === 0 ? ''
      : members.length <= 2 && members.join(', ').length <= 25 ? ` · ${members.join(', ')}`
        : ` · ${members.length} members`;
    return `${count} imports${suffix}`;
  }
  if (operations.length === 2 && operations.join(', ').length <= 30) return `${count} relationships · ${operations.join(', ')}`;
  const kinds = [...new Set(references.map(dependencyTypeLabel))];
  if (count && kinds.length === 1) {
    const plural = ({
      'API request': 'API requests',
      'Function call': 'function calls',
      Event: 'events',
      'Data access': 'data accesses',
    })[kinds[0]];
    if (plural) return `${count} ${plural}`;
  }
  return count ? `${count} dependencies` : dependencyTypeLabel(fallback);
}

/** @param {DependencyReference} reference @param {{source?: string, target?: string}} names */
export function dependencySentence(reference = {}, names = {}) {
  const source = names.source ?? reference.sourcePath ?? reference.sourceId ?? 'The source';
  const target = names.target ?? reference.targetPath ?? reference.specifier ?? reference.targetId ?? 'an unresolved target';
  const operation = dependencyOperation(reference);
  return `${source} ${dependencyVerb(reference)} ${target}${operation ? ` for ${operation}` : ''}.`;
}
