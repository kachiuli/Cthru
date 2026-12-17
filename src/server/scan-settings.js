import picomatch from 'picomatch';
import { MAX_TOTAL_ANALYZED_BYTES } from '../analysis/scanner.js';
import { MAX_FILES, MAX_FILE_LIMIT } from '../scan-options.js';

export function scanSettings(input = {}, previous = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid scan settings.');
  const budgetMiB = input.budgetMiB ?? previous.budgetMiB ?? MAX_TOTAL_ANALYZED_BYTES / 1048576;
  const maxFiles = input.maxFiles === undefined ? previous.maxFiles ?? MAX_FILES : input.maxFiles;
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > MAX_FILE_LIMIT)
    throw new Error(`Inventory limit must be a whole number from 1 to ${MAX_FILE_LIMIT} files.`);
  const scope = input.scope ?? previous.scope ?? ['**'];
  if (!Number.isSafeInteger(budgetMiB) || budgetMiB < 1 || budgetMiB > 512)
    throw new Error('Scan budget must be between 1 and 512 MiB.');
  if (!Array.isArray(scope) || !scope.length || scope.length > 32 ||
      scope.some(pattern => typeof pattern !== 'string' || !pattern.trim() || pattern.length > 400 ||
        pattern.startsWith('!') || pattern.startsWith('/') || pattern.includes('\\') || pattern.split('/').includes('..')))
    throw new Error('Use one to 32 repository-relative inclusion globs with forward slashes.');
  return { budgetMiB, maxFiles, scope: [...new Set(scope)].sort() };
}

/** Estimate against the current inventory only. A rescan may discover new files. */
export function previewScanSettings(snapshot, request) {
  const { scope, budgetMiB, maxFiles } = scanSettings(request, snapshot.scanSettings);
  const inventoryCandidates = snapshot.coverage?.inventoryCandidates ?? snapshot.files.length;
  const inventoriedFiles = Math.min(inventoryCandidates, maxFiles);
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
  return { count, recommended:Math.ceil(bytes / 1048576), budgetMiB, maxFiles,
    inventoryCandidates, inventoriedFiles, omittedByInventoryLimit:inventoryCandidates - inventoriedFiles,
    inventoryTruncated:inventoryCandidates > maxFiles,
    patterns:patterns.map(({pattern,count})=>({pattern,count})) };
}

export function scannerOptions(settings) {
  return { maxFiles:settings.maxFiles, maxTotalAnalyzedBytes: settings.budgetMiB * 1048576, scope: settings.scope };
}

export function effectiveScanSettings(request = {}, project, previous, savedSources = {}) {
  const projectScan = project.present ? project.profile?.scan : null;
  // Only the viewer carries local overrides across scans of an unchanged
  // project profile. Standalone checks use the project's declared settings.
  const fallback = { ...projectScan };
  const sources = {};
  for (const key of ['budgetMiB', 'maxFiles', 'scope']) {
    if (request[key] !== undefined) sources[key] = 'override';
    else if (previous?.[key] !== undefined && (!projectScan || ['override', 'workspace'].includes(savedSources[key]))) {
      fallback[key] = previous[key];
      sources[key] = 'workspace';
    } else sources[key] = projectScan?.[key] !== undefined ? 'project' : 'default';
  }
  return { settings: scanSettings(request, fallback), sources };
}
