// A CSS file may be present even when the importing environment has no
// stylesheet loader. Only associate the forms supported by the Next app
// router when the owning package and compiler project agree.
/** @param {{
 *   file: string, sourcePath: string, packagePath: string, manifestPath?: string,
 *   configPath?: string, plugins?: {name?: string}[], nextVersion?: string,
 *   sideEffect: boolean
 * }} context */
export function nextStylesheet(context) {
  const {file, sourcePath, packagePath, manifestPath, configPath, plugins, nextVersion, sideEffect} = context;
  const prefix = packagePath === '.' ? '' : packagePath + '/';
  if (!manifestPath || !configPath || !nextVersion || /^(workspace|link|file|portal|npm):/.test(nextVersion) ||
      !Array.isArray(plugins) || !plugins.some(plugin => plugin?.name === 'next') ||
      !file.startsWith(prefix) || !/^(src\/)?app\//.test(file.slice(prefix.length)) ||
      !sourcePath.endsWith(sideEffect ? '.css' : '.module.css')) return null;
  return {kind:'next-css', configPath, manifestPath, sourcePath, nextVersion};
}

// Never promote a candidate into a structural edge. These paths only help
// explain why a particular loader or compiler could not use a nearby file.
/** @param {string} base @param {{has(path:string):boolean}} files */
export function extensionCandidates(base, files) {
  const candidatePaths = [];
  const suffixes = ['.ts','.tsx','.js','.jsx','.mts','.cts','.mjs','.cjs'];
  for (const stem of [base, base + '/index']) {
    for (const suffix of suffixes) if (files.has(stem + suffix)) candidatePaths.push(stem + suffix);
  }
  return candidatePaths.length ? {kind:'extension-candidates', candidatePaths} : null;
}
