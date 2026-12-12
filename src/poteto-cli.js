import { parseArgs } from 'node:util';
import { confirmPotetoRevision, preparePotetoContext, runPotetoOperation } from './server/poteto-program.js';
import { MAX_INSTRUCTION_PATHS } from './server/poteto-project.js';

const commands = {
  init: 'init --repo . [--agent codex --agent claude] [--promote RULE-ID] [--format patch] [--limit N --offset N --snapshot REVISION]',
  instructions: 'instructions --repo . --path relative/path.ts [--path another/path.ts] --task implement|review|test',
  review: 'review --repo . --since <git-ref> [--limit N --offset N]',
  check: 'check --repo . [--limit N --offset N]',
  baseline: 'baseline --repo . [--format raw]    Print proposed .poteto/baseline.json',
  sync: 'sync --repo . --check [--format patch]    Inspect agent instruction drift',
};
const common = ['repo', 'budget-mib', 'scope'];
const permitted = {
  init: ['agent', 'promote', 'format', 'offset', 'limit', 'snapshot'], instructions: ['path', 'task'],
  review: ['since', 'limit', 'offset'], check: ['limit', 'offset'], baseline: ['format'], sync: ['check', 'format'],
};

function usage(message) {
  throw Object.assign(new Error(message), { code: 'USAGE', exitCode: 2 });
}

function numberOption(value, min, max, label) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) usage(`Use ${label} from ${min} to ${max}.`);
  return n;
}

export async function runPotetoCli(argv) {
  const [command, ...args] = argv;
  if (!command || command === 'help' || command === '--help' || args.includes('--help'))
    return { name: 'Cthru Poteto', commands, scanOptions: ['--budget-mib 1..512', '--scope <glob> (repeatable)'] };
  if (!Object.hasOwn(commands, command)) usage('Unknown Poteto command. Use cthru poteto help.');
  const { values } = parseArgs({ args, options: {
    repo: { type: 'string' }, path: { type: 'string', multiple: true }, task: { type: 'string' },
    agent: { type: 'string', multiple: true }, promote: { type: 'string', multiple: true },
    format: { type: 'string' }, check: { type: 'boolean' }, since: { type: 'string' },
    offset: { type: 'string' }, limit: { type: 'string' }, snapshot: { type: 'string' },
    'budget-mib': { type: 'string' }, scope: { type: 'string', multiple: true },
  } });
  for (const flag of Object.keys(values))
    if (![...common, ...permitted[command]].includes(flag)) usage('Unexpected --' + flag + '. Use ' + commands[command]);
  if (!values.repo?.trim()) usage('Pass --repo with the intended checkout, for example --repo .');
  if (command === 'instructions' && (!values.path || !['implement','review','test'].includes(values.task)))
    usage(commands.instructions);
  if (values.path?.length > MAX_INSTRUCTION_PATHS) usage('Limit each instruction batch to ' + MAX_INSTRUCTION_PATHS + ' paths.');
  if (command === 'review' && !values.since?.trim()) usage(commands.review);
  if (command === 'sync' && !values.check) usage(commands.sync);
  if (values.format && values.format !== 'json' && values.format !== (command === 'baseline' ? 'raw' : 'patch'))
    usage(commands[command]);
  const settings = {
    budgetMiB: numberOption(values['budget-mib'], 1, 512, '--budget-mib'),
    scope: values.scope,
  };
  const options = {
    agents: values.agent, promote: values.promote, paths: values.path, task: values.task, since: values.since,
    limit: numberOption(values.limit, 1, 200, '--limit'), offset: numberOption(values.offset, 0, Number.MAX_SAFE_INTEGER, '--offset'),
  };
  const context = await preparePotetoContext(command, values.repo, settings);
  if (values.snapshot !== undefined && values.snapshot !== context.snapshot.revision)
    throw Object.assign(new Error('The inventory snapshot changed. Restart pagination with poteto init --repo <path>.'), { code: 'SNAPSHOT_STALE', status: 409, exitCode: 3 });
  const result = await runPotetoOperation(command, context, options);
  if (['init', 'instructions', 'check', 'review', 'baseline'].includes(command)) await confirmPotetoRevision(context);
  process.exitCode = result.exitCode ?? 0;
  if (values.format === 'patch') {
    if (result.warnings?.length) usage('Review the JSON plan before applying a partial patch. ' + result.warnings.join(' '));
    return result.patch;
  }
  if (values.format === 'raw') return JSON.stringify(result.baseline, null, 2) + '\n';
  return result;
}
