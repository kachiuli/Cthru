/** @param {{phase?: string, completed?: number, total?: number} | null} progress */
export function scanProgressLabel(progress) {
  switch (progress?.phase) {
    case 'reading': return `Reading repository files (${progress.completed} of ${progress.total})`;
    case 'resolving': return 'Resolving imports and building the map';
    case 'saving': return 'Saving the snapshot and checking rules';
    default: return 'Finding repository files';
  }
}
