/** @typedef {{resolution?:string, status?:string, resolutionKind?:string,
 * configurationContextIncomplete?:boolean, conditionContext?:{selectionCertain?:boolean},
 * moduleLoad?:string}} Reference */

/** @param {Reference} edge */
export function unresolvedLiteral(edge) {
  return (edge.resolution ?? edge.status) === 'unresolved' && edge.resolutionKind !== 'computed';
}

/** One primary cause per reference. Load uncertainty is an additional dimension.
 * @param {Reference} edge */
export function resolutionGap(edge) {
  const kind = edge.resolutionKind;
  if (kind === 'computed') return 'computed';
  if (edge.configurationContextIncomplete || kind === 'config-incomplete' || kind === 'missing-config') return 'config';
  if (kind === 'workspace-unresolved' || kind === 'conditional-unresolved') return 'workspace';
  if (edge.conditionContext?.selectionCertain === false) return 'config';
  return unresolvedLiteral(edge) ? 'internal' : '';
}

/** @param {Reference} edge */
export const needsDependencyReview = edge => Boolean(resolutionGap(edge)) || edge.moduleLoad === 'uncertain';

export const resolutionFilters = ['all', 'gaps', 'literals', 'workspace', 'internal', 'config', 'computed', 'runtime'];

/** @param {Reference} edge @param {string} [filter] */
export function matchesResolution(edge, filter = 'all') {
  if (filter === 'all') return true;
  if (filter === 'literals') return unresolvedLiteral(edge);
  if (filter === 'gaps') return needsDependencyReview(edge);
  if (filter === 'runtime') return edge.moduleLoad === 'uncertain';
  return filter === resolutionGap(edge);
}

/** Use the same scope and resolution wording in the viewer and bounded CLI metadata.
 * @param {{analysisComplete?:boolean, literalResolutionComplete?:boolean, warnings?:{code:string,path?:string}[], coverage?:{
 *   unresolvedInternal?:number, unresolvedConfig?:number, unresolvedWorkspace?:number, uncertainConditionalReferences?:number,
 *   incompleteConfigReferences?:number, lockedAncestorPackageReferences?:number, unsupportedAssetReferences?:number,
 *   unresolvedLiterals?:number, reviewReferences?:number, stylesheetReferences?:number,
 *   stylesheetImportFiles?:number, skippedStylesheets?:number,
 *   uncertainModuleLoads?:number, computedReferences?:number, inventoryTruncated?:boolean,
 *   partialParsedFiles?:number, skippedByLimit?:number, skippedByError?:number, excludedFiles?:number
 * }}} snapshot
 */
export function resolutionSummary(snapshot) {
  const coverage = snapshot.coverage;
  if (!coverage) return 'Detailed resolution coverage unavailable for this snapshot.';
  // Workspace targets are a subset of unresolved internal references.
  const unknownLiterals = coverage.unresolvedLiterals ?? ((coverage.unresolvedInternal ?? coverage.unresolvedWorkspace ?? 0) +
    (coverage.unresolvedConfig ?? 0));
  const summary = [unknownLiterals
    ? `${unknownLiterals} unresolved literal ${unknownLiterals === 1 ? 'reference' : 'references'}`
    : snapshot.literalResolutionComplete === false
      ? 'Literal dependency resolution is incomplete'
      : 'All scanned literal references resolved internally or were classified as external'];
  if (coverage.reviewReferences)
    summary.push(`${coverage.reviewReferences} distinct ${coverage.reviewReferences === 1 ? 'reference needs' : 'references need'} review across all categories`);
  if (coverage.lockedAncestorPackageReferences) {
    const count = coverage.lockedAncestorPackageReferences;
    summary.push(`${count} locked ancestor-package ${count === 1 ? 'reference has' : 'references have'} incomplete compiler-project context`);
  }
  if (coverage.stylesheetReferences) {
    const count = coverage.stylesheetReferences;
    summary.push(`${count} stylesheet ${count === 1 ? 'path' : 'paths'} located, transformations unverified`);
  }
  if (coverage.stylesheetImportFiles) {
    const count = coverage.stylesheetImportFiles;
    summary.push(`partial CSS analysis of ${count} ${count === 1 ? 'file' : 'files'} (quoted relative @import paths only)`);
  }
  if (coverage.skippedStylesheets) {
    const count = coverage.skippedStylesheets;
    summary.push(`${count} stylesheet ${count === 1 ? 'scan' : 'scans'} limited by scope, budget or source access`);
  }
  if (coverage.unsupportedAssetReferences) {
    const count = coverage.unsupportedAssetReferences;
    summary.push(`${count} existing asset ${count === 1 ? 'reference needs' : 'references need'} bundler support confirmation`);
  }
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
  const configWarnings = (snapshot.warnings ?? []).filter(warning =>
    ['config-error', 'config-extends-skipped', 'config-reference-skipped', 'workspace-config-error'].includes(warning.code));
  if (configWarnings.length) {
    const locations = [...new Set(configWarnings.map(warning => warning.path).filter(Boolean))];
    summary.push(locations.length
      ? `workspace or compiler configuration is incomplete (${locations.slice(0, 3).join(', ')}${locations.length > 3 ? ', …' : ''})`
      : 'workspace or compiler configuration is incomplete');
  }
  return summary.join(' · ');
}
