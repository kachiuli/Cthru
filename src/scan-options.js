// The file inventory and the source parsing budget are independent limits.
export const MAX_FILES = 10_000;
export const MAX_FILE_LIMIT = 100_000;

export const scanFlags = {
  'budget-mib': { type:'string' },
  'max-files': { type:'string' },
  scope: { type:'string', multiple:true },
};
export const scanOptionsHelp = ['--budget-mib 1..512', '--max-files 1..' + MAX_FILE_LIMIT, '--scope GLOB (repeatable)'];

// Leave absent settings unset so the project or the saved checkout supplies them.
export function cliScanSettings(values) {
  const settings = {};
  for (const [flag,key,limit] of [['budget-mib','budgetMiB',512],['max-files','maxFiles',MAX_FILE_LIMIT]]) {
    const raw = values[flag];
    if (raw === undefined) continue;
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || value < 1 || value > limit)
      throw Object.assign(new Error(`Use --${flag} with a whole number from 1 to ${limit}.`), {code:'USAGE',exitCode:2});
    settings[key] = value;
  }
  if (values.scope) settings.scope = values.scope;
  return settings;
}
