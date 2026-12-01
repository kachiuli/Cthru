#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { access, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseRule } from './server/rules.js';

const installation = fileURLToPath(new URL('../', import.meta.url));
const usage = {
  viewer: 'viewer [repository-path]     Start or locate the viewer on this machine',
  scan: 'scan <repository-path>        Open and scan an explicit repository',
  refresh: 'refresh [repository-path]    Rescan the active repository after a batch of edits',
  snapshot: 'snapshot [--kind KIND] [--query TEXT] [--limit N] [--offset N] | --full',
  context: 'context <node-id>            Read bounded context, source and applicable rules',
  source: 'source <file-id-or-path> [--start LINE] [--end LINE]',
  search: 'search <literal> --file <id-or-path> [--start LINE] [--end LINE]',
  template: 'template                     Get an empty update pinned to the current state',
  submit: 'submit <json-file|->          Validate and merge an analysis update',
  analysis: 'analysis [--kind group|role|relationship|assessment] [--query TEXT] [--offset N] [--limit N]',
  errors: 'errors                       Inspect recent submission validation errors',
  rules: 'rules                        List saved requirements and their workspace filenames',
  rule: 'rule <rule-id>               Read its YAML, exact scope, findings, and assessment',
  'rule-preview': 'rule-preview <yaml-file|->    Evaluate a draft against its saved rule',
  'rule-save': 'rule-save <yaml-file|-> --state REVISION   Save an authorized rule edit',
};

function fail(message, code = 'USAGE') {
  throw Object.assign(new Error(message), { code });
}
function integer(text, fallback, min, max) {
  if (text === undefined) return fallback;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || value > max)
    fail(`Expected an integer from ${min} to ${max}.`);
  return value;
}

async function health(url) {
  let response;
  try {
    response = await fetch(url + '/api/health', { signal: AbortSignal.timeout(2000), redirect: 'error' });
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return false;
    throw error;
  }
  const info = await response.json().catch(() => ({}));
  if (!response.ok || info.app !== 'Cthru' || info.apiVersion !== 2) {
    fail(
      'This port is occupied by a different service or an older Cthru viewer. Stop it or select CTHRU_PORT.',
      'VIEWER_MISMATCH'
    );
  }
  if (
    process.env.CTHRU_WORKSPACE &&
    path.relative(path.resolve(process.env.CTHRU_WORKSPACE), info.workspaceBase) !== ''
  ) {
    fail('The viewer on this port uses a different CTHRU_WORKSPACE.', 'WORKSPACE_MISMATCH');
  }
  return true;
}

async function ensureViewer(url, mayStart, subject) {
  if (await health(url)) return false;
  if (!mayStart) fail('Start the local Cthru service with the viewer or scan command.', 'VIEWER_OFFLINE');
  try {
    await access(path.join(installation, 'dist', 'app.js'));
  } catch {
    fail('Build the viewer in the Cthru checkout with npm ci and npm run build.', 'BUILD_REQUIRED');
  }
  const args = [path.join(installation, 'src', 'server', 'http.js')];
  if (subject) args.push(subject);
  const child = spawn(process.execPath, args, {
    cwd: installation,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      ...(process.env.CTHRU_WORKSPACE && { CTHRU_WORKSPACE: path.resolve(process.env.CTHRU_WORKSPACE) }),
    },
  });
  let diagnostic = '';
  child.stderr.on('data', (chunk) => {
    diagnostic = (diagnostic + chunk).slice(-1500);
  });
  child.on('error', (error) => {
    diagnostic = error.message;
  });
  try {
    for (let attempt = 0; attempt < 300; attempt++) {
      await delay(150);
      if (await health(url)) return true;
      if (child.exitCode !== null || child.pid === undefined) break;
    }
    fail(
      'Viewer did not start. ' +
        (diagnostic.trim() || 'Run npm start in the Cthru checkout for diagnostics.'),
      'VIEWER_START_FAILED'
    );
  } finally {
    child.stderr.destroy();
    child.unref();
  }
}

async function api(url, endpoint, data) {
  const response = await fetch(url + '/api/' + endpoint, {
    method: data === undefined ? 'GET' : 'POST',
    redirect: 'error',
    headers: data === undefined ? {} : { 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || 'Workspace request failed.');
    throw Object.assign(error, { code: result.code || 'REQUEST_FAILED', status: response.status });
  }
  return result;
}

async function input(filename) {
  if (filename !== '-') return (await readFile(filename, 'utf8')).replace(/^\uFEFF/, '');
  let raw = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    raw += chunk;
    if (Buffer.byteLength(raw) > 131072) fail('Input exceeds 128 KiB.');
  }
  return raw.replace(/^\uFEFF/, '');
}

function summary(state, url) {
  const s = state.snapshot;
  if (!s) fail(state.initialError || 'Open a repository with the scan command.', 'NO_SNAPSHOT');
  return {
    repositoryId: state.repositoryId,
    root: s.root,
    snapshotRevision: s.revision,
    stateRevision: state.stateRevision,
    viewerUrl: url,
    files: s.files.length,
    components: s.components.length,
    declarations: s.files.reduce((n, file) => n + file.symbols.length, 0),
    importReferences: s.edges.length,
    analysis: Object.fromEntries(
      Object.entries(state.agentAnalysis)
        .filter(([, records]) => Array.isArray(records))
        .map(([key, records]) => [key, records.length])
    ),
    rules: state.rules.length,
    warnings: s.warnings.length,
    ...(state.initialError && { scanError: state.initialError }),
  };
}

function* nodeIndex(state) {
  const s = state.snapshot;
  yield { kind: 'repository', id: 'repository', name: s.name };
  for (const [kind, records] of [
    ['group', state.agentAnalysis.groups],
    ['package', s.packages],
    ['component', s.components],
  ]) {
    for (const r of records)
      yield { kind, id: r.id, name: r.title ?? r.name, path: r.path, fileCount: r.fileIds.length };
  }
  for (const file of s.files) {
    yield { kind: 'file', id: file.id, name: path.posix.basename(file.path), path: file.path };
    for (const symbol of file.symbols)
      yield {
        kind: 'symbol',
        id: symbol.id,
        name: symbol.qualifiedName ?? symbol.name,
        path: file.path,
        startLine: symbol.startLine,
        endLine: symbol.endLine,
      };
  }
  for (const edge of s.edges)
    yield {
      kind: 'edge',
      id: edge.id,
      name: edge.specifier,
      sourceId: edge.sourceId,
      targetId: edge.targetId,
    };
  for (const rel of state.agentAnalysis.relationships)
    yield {
      kind: 'relationship',
      id: rel.id,
      name: rel.operation,
      sourceId: rel.sourceId,
      targetId: rel.targetId,
    };
}

function page(records, options) {
  const limit = integer(options.limit, 40, 1, 150);
  const offset = integer(options.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const query = (options.query || '').toLowerCase();
  let matched = 0;
  const items = [];
  for (const item of records) {
    if (options.kind && item.kind !== options.kind) continue;
    if (query && !JSON.stringify(item).toLowerCase().includes(query)) continue;
    if (matched >= offset && items.length < limit) items.push(item);
    matched++;
  }
  return { items, matched, nextOffset: matched > offset + limit ? offset + limit : null };
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      full: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      kind: { type: 'string' },
      query: { type: 'string' },
      limit: { type: 'string' },
      offset: { type: 'string' },
      state: { type: 'string' },
      start: { type: 'string' },
      end: { type: 'string' },
      file: { type: 'string' },
    },
  });
  const [command, argument, extra] = positionals;
  if (!command || command === 'help' || values.help)
    return { name: 'Cthru', commands: usage, guide: path.join(installation, 'AGENT-GUIDE.md') };
  if (!Object.hasOwn(usage, command)) fail('Unknown command. Use help.');
  const required = [
    'scan',
    'context',
    'source',
    'search',
    'submit',
    'rule',
    'rule-save',
    'rule-preview',
  ].includes(command);
  if (
    extra !== undefined ||
    (required && !argument) ||
    (!required && !['viewer', 'refresh'].includes(command) && argument)
  )
    fail(usage[command]);
  const url = 'http://127.0.0.1:' + integer(process.env.CTHRU_PORT, 4317, 1, 65535);
  const handlesPath = ['viewer', 'scan', 'refresh'].includes(command);
  const subject = handlesPath && argument ? await realpath(path.resolve(argument)) : undefined;
  const started = await ensureViewer(url, command === 'viewer' || command === 'scan', subject);
  const state = await api(url, 'state');
  if (command === 'viewer' || command === 'scan') {
    const same = state.snapshot && subject && path.relative(state.snapshot.root, subject) === '';
    if (subject && (!same || (!started && command === 'scan')))
      return summary(await api(url, 'open', { path: subject }), url);
    return summary(state, url);
  }
  const info = summary(state, url);
  const call = (endpoint, data = {}) =>
    api(url, endpoint, { root: info.root, revision: info.snapshotRevision, ...data });
  switch (command) {
    case 'refresh':
      if (subject && path.relative(info.root, subject))
        fail('This repository is not active. Scan its path first.', 'REPOSITORY_MISMATCH');
      return summary(await call('refresh'), url);
    case 'snapshot':
      return values.full
        ? { ...info, snapshot: state.snapshot }
        : { ...info, ...page(nodeIndex(state), values) };
    case 'context': {
      const item = Array.from(nodeIndex(state)).find((node) => node.id === argument);
      if (!item) fail('Unknown node ID. Query snapshot first.', 'UNKNOWN_NODE');
      return call('context', { selection: { kind: item.kind, id: item.id } });
    }
    case 'source':
    case 'search': {
      const key = command === 'source' ? argument : values.file;
      const file = state.snapshot.files.find((f) => f.id === key || f.path === key);
      if (!file) fail('Choose an inventoried file ID or repository-relative path.');
      const start = integer(values.start, 1, 1, Number.MAX_SAFE_INTEGER);
      const end = integer(values.end, start + (command === 'source' ? 39 : 199), start, start + 399);
      const source = await call('source', { fileId: file.id, startLine: start, endLine: end });
      if (source.startLine < start)
        fail('Requested start exceeds the file length (' + source.totalLines + ' lines).');
      const coverage = {
        fileId: file.id,
        path: file.path,
        snapshotRevision: info.snapshotRevision,
        startLine: source.startLine,
        endLine: source.endLine,
        totalLines: source.totalLines,
        nextLine: source.endLine < source.totalLines ? source.endLine + 1 : null,
      };
      if (command === 'source')
        return { ...coverage, text: source.text.slice(0, 32000), textTruncated: source.text.length > 32000 };
      const matches = [];
      const lines = source.text.split('\n');
      for (const [i, line] of lines.entries())
        if (line.toLowerCase().includes(argument.toLowerCase()))
          matches.push({ line: source.startLine + i, text: line.slice(0, 400) });
      return {
        ...coverage,
        matched: matches.length,
        matches: matches.slice(0, 80),
        matchesTruncated: matches.length > 80,
      };
    }
    case 'template':
      return {
        schemaVersion: 1,
        repositoryId: info.repositoryId,
        snapshotRevision: info.snapshotRevision,
        stateRevision: info.stateRevision,
        groups: [],
        roles: [],
        relationships: [],
        assessments: [],
      };
    case 'submit':
      return summary(await call('analysis', { update: JSON.parse(await input(argument)) }), url);
    case 'analysis': {
      const records = Object.entries({
        group: 'groups',
        role: 'roles',
        relationship: 'relationships',
        assessment: 'assessments',
      }).flatMap(([kind, key]) => state.agentAnalysis[key].map((record) => ({ kind, ...record })));
      return { ...info, ...page(records, values) };
    }
    case 'errors':
      return { ...info, validationErrors: state.validationErrors };
    case 'rule': {
      const entry = state.rules.find((item) => item.rule.id === argument);
      if (!entry) fail('Unknown rule ID. Use rules to list saved requirements.', 'UNKNOWN_RULE');
      const assessment = state.agentAnalysis.assessments.find((item) => item.ruleId === argument) ?? null;
      return {
        snapshotRevision: info.snapshotRevision,
        stateRevision: info.stateRevision,
        ...entry,
        assessment,
      };
    }
    case 'rules':
      return {
        ...info,
        items: state.rules.map((entry) => ({
          name: entry.name,
          rule: entry.rule,
          stale: entry.stale,
          status: entry.evaluation.status,
        })),
      };
    case 'rule-preview':
    case 'rule-save': {
      const raw = await input(argument);
      const rule = parseRule(raw);
      const previous = state.rules.find((entry) => entry.rule.id === rule.id);
      const data = { raw, name: previous?.name };
      if (command === 'rule-preview')
        return { ...info, ruleId: rule.id, preview: await call('preview', data) };
      if (!values.state) fail('Pass the stateRevision returned by rule-preview with --state.');
      return summary(
        await call('rules', { ...data, stateRevision: values.state, previousRaw: previous?.raw ?? null }),
        url
      );
    }
  }
}

try {
  process.stdout.write(JSON.stringify(await main()) + '\n');
} catch (error) {
  process.stderr.write(
    JSON.stringify({ ok: false, code: error.code || 'CTHRU_ERROR', error: error.message }) + '\n'
  );
  process.exitCode =
    error.code === 'USAGE' || error.code?.startsWith('ERR_PARSE_ARGS') ? 2 : error.status === 409 ? 3 : 1;
}
