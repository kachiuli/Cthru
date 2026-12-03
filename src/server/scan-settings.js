import { MAX_TOTAL_ANALYZED_BYTES } from '../analysis/scanner.js';

export function scanSettings(input = {}, previous = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid scan settings.');
  const budgetMiB = input.budgetMiB ?? previous.budgetMiB ?? MAX_TOTAL_ANALYZED_BYTES / 1048576;
  const scope = input.scope ?? previous.scope ?? ['**'];
  if (!Number.isSafeInteger(budgetMiB) || budgetMiB < 1 || budgetMiB > 512)
    throw new Error('Scan budget must be between 1 and 512 MiB.');
  if (!Array.isArray(scope) || !scope.length || scope.length > 32 ||
      scope.some(pattern => typeof pattern !== 'string' || !pattern.trim() || pattern.length > 400 ||
        pattern.startsWith('!') || pattern.startsWith('/') || pattern.includes('\\') || pattern.split('/').includes('..')))
    throw new Error('Use one to 32 repository-relative inclusion globs with forward slashes.');
  return { budgetMiB, scope: [...new Set(scope)].sort() };
}

export function scannerOptions(settings) {
  return { maxTotalAnalyzedBytes: settings.budgetMiB * 1048576, scope: settings.scope };
}

export function effectiveScanSettings(request = {}, project, previous) {
  const fallback = project.present ? project.profile?.scan : previous;
  const settings = scanSettings(request, fallback);
  const source = (key) => request[key] !== undefined ? 'override'
    : fallback?.[key] !== undefined ? (project.present ? 'project' : 'workspace') : 'default';
  return { settings, sources: { budgetMiB: source('budgetMiB'), scope: source('scope') } };
}
