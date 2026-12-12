import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const project = fileURLToPath(new URL('../', import.meta.url));
const sourceRoot = path.join(project, 'src');
const configPath = path.join(project, 'tsconfig.json');

async function sourceModules(directory) {
  const modules = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) modules.push(...await sourceModules(absolute));
    else if (/\.(?:js|ts)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) modules.push(absolute);
  }
  return modules;
}

const loaded = ts.readConfigFile(configPath, ts.sys.readFile);
if (loaded.error) {
  console.error(ts.formatDiagnosticsWithColorAndContext([loaded.error], {
    getCanonicalFileName: value => value,
    getCurrentDirectory: () => project,
    getNewLine: () => '\n',
  }));
  process.exitCode = 1;
} else {
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, project, undefined, configPath);
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
  const relative = absolute => path.relative(project, absolute).replaceAll('\\', '/');
  const all = (await sourceModules(sourceRoot)).map(relative).sort();
  const checked = program.getSourceFiles()
    .map(file => relative(file.fileName))
    .filter(file => file.startsWith('src/') && all.includes(file))
    .sort();
  const percent = all.length ? Math.round(checked.length * 1000 / all.length) / 10 : 100;
  console.log(`Typecheck coverage: ${checked.length}/${all.length} production modules (${percent}%).`);
  console.log('Checked boundaries:\n' + checked.map(file => `  - ${file}`).join('\n'));
  const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
  if (diagnostics.length) {
    console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCanonicalFileName: value => value,
      getCurrentDirectory: () => project,
      getNewLine: () => '\n',
    }));
    process.exitCode = 1;
  }
}
