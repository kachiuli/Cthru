import picomatch from 'picomatch';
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

/** Estimate against the current inventory only. A rescan may discover new files. */
export function previewScanSettings(snapshot, request) {
  const { scope, budgetMiB } = scanSettings(request);
  const patterns = scope.map(pattern => ({pattern, matches:picomatch(pattern, { dot:true }), count:0}));
  let count=0, bytes=0;
  for (const file of snapshot.files) {
    if (!file.supported) continue;
    let included = false;
    for (const entry of patterns) if (entry.matches(file.path)) {
      entry.count++;
      included = true;
    }
    if (included) { count++; bytes += file.size; }
  }
  return { count, recommended:Math.ceil(bytes / 1048576), budgetMiB,
    patterns:patterns.map(({pattern,count})=>({pattern,count})) };
}

export function scannerOptions(settings) {
  return { maxTotalAnalyzedBytes: settings.budgetMiB * 1048576, scope: settings.scope };
}

export function effectiveScanSettings(request = {}, project, previous) {
  // A present but invalid project profile must not silently widen or shrink a
  // previously reviewed scan. The workspace rejects that profile before
  // scanning, but retaining the fallback here keeps this helper safe for other
  // callers and older saved workspaces.
  const projectScan = project.present ? project.profile?.scan : null;
  const fallback = projectScan ?? previous;
  const settings = scanSettings(request, fallback);
  const source = (key) => request[key] !== undefined ? 'override'
    : projectScan?.[key] !== undefined ? 'project'
      : previous?.[key] !== undefined ? 'workspace' : 'default';
  return { settings, sources: { budgetMiB: source('budgetMiB'), scope: source('scope') } };
}
