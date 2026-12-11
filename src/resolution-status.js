/** Use the same scope and resolution wording in the viewer and bounded CLI metadata.
 * @param {{analysisComplete?:boolean, warnings?:{code:string}[], coverage?:{
 *   unresolvedInternal?:number, unresolvedConfig?:number, uncertainConditionalReferences?:number,
 *   uncertainModuleLoads?:number, computedReferences?:number, inventoryTruncated?:boolean,
 *   partialParsedFiles?:number, skippedByLimit?:number, skippedByError?:number, excludedFiles?:number
 * }}} snapshot
 */
export function resolutionSummary(snapshot) {
  const coverage = snapshot.coverage;
  if (!coverage) return 'Detailed resolution coverage unavailable for this snapshot.';
  const unknownLiterals = (coverage.unresolvedInternal ?? 0) + (coverage.unresolvedConfig ?? 0);
  const summary = [unknownLiterals
    ? `${unknownLiterals} unresolved literal ${unknownLiterals === 1 ? 'reference' : 'references'}`
    : 'All scanned literal references resolved internally or were classified as external'];
  if (coverage.uncertainConditionalReferences) {
    const count = coverage.uncertainConditionalReferences;
    summary.push(`${count} conditional ${count === 1 ? 'reference has' : 'references have'} an uncertain importing environment`);
  }
  if (coverage.uncertainModuleLoads) {
    const count = coverage.uncertainModuleLoads;
    summary.push(`${count} ${count === 1 ? 'reference has' : 'references have'} uncertain runtime module-load behavior`);
  }
  if (coverage.computedReferences) {
    const count = coverage.computedReferences;
    summary.push(`${count} computed ${count === 1 ? 'reference remains' : 'references remain'} unknown`);
  }
  if (snapshot.analysisComplete === false || coverage.inventoryTruncated ||
      coverage.partialParsedFiles || coverage.skippedByLimit || coverage.skippedByError)
    summary.push('source coverage is incomplete');
  if (coverage.excludedFiles) summary.push(`${coverage.excludedFiles} files outside the selected parsing scope`);
  if (snapshot.warnings?.some(warning =>
    ['config-error', 'config-extends-skipped', 'workspace-config-error'].includes(warning.code)))
    summary.push('workspace or compiler configuration is incomplete');
  return summary.join(' · ');
}
