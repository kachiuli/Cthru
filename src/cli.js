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
  scan: 'scan <repository-path> [--budget-mib 96] [--scope GLOB ...]   Scan and remember the parsing budget and inclusion globs',
  refresh: 'refresh [repository-path]    Rescan the active repository after a batch of edits',
  snapshot: 'snapshot [--kind KIND] [--query TEXT] [--limit N] [--offset N] | --full',
  query: 'query <collection> [--selection NODE-ID] [--rule RULE-ID] [--query TEXT] [--offset N] [--limit N] [--snapshot REVISION] [--state REVISION]',
  context: 'context <node-id>            Read bounded context, source and applicable rules',
  source: 'source <file-id-or-path> [--start LINE] [--end LINE]',
  search: 'search <literal> --file <id-or-path> [--start LINE] [--end LINE]',
  template: 'template                     Get an empty update pinned to the current state',
  submit:
    'submit <json-file|->          Upsert records and retract IDs in remove.{groups,roles,relationships,assessments}',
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

async function ensureViewer(url, mayStart, subject, scanSettings) {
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
      ...(scanSettings && { CTHRU_INITIAL_SCAN_SETTINGS: JSON.stringify(scanSettings) }),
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
    // The server acquires its workspace lock and completes the first scan before listening.
    const startupDeadline = Date.now() + 180_000;
    while (Date.now() < startupDeadline) {
      await delay(150);
      if (await health(url)) return true;
      if (child.exitCode !== null || child.pid === undefined) break;
    }
    fail(
      'Viewer did not start. ' +
        (diagnostic.trim() || 'Initial scanning may still be in progress. Run viewer again to check its status.'),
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
  if (filename !== '-') {
    const raw = await readFile(filename, 'utf8');
    if (Buffer.byteLength(raw) > 8 * 1024 * 1024) fail('Input exceeds 8 MiB.');
    return raw.replace(/^\uFEFF/, '');
  }
  let raw = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    raw += chunk;
    if (Buffer.byteLength(raw) > 8 * 1024 * 1024) fail('Input exceeds 8 MiB.');
  }
  return raw.replace(/^\uFEFF/, '');
}

function summary(metadata, url) {
  if (!metadata?.root)
    fail(metadata?.initialError || 'Open a repository with the scan command.', 'NO_SNAPSHOT');
  return {
    repositoryId: metadata.repositoryId,
    root: metadata.root,
    repositoryName: metadata.repositoryName,
    snapshotRevision: metadata.snapshotRevision,
    stateRevision: metadata.stateRevision,
    viewerUrl: url,
    files: metadata.files,
    components: metadata.components,
    declarations: metadata.declarations,
    importReferences: metadata.importReferences,
    literalResolutionComplete: metadata.literalResolutionComplete,
    dependencyResolutionComplete: metadata.dependencyResolutionComplete,
    resolutionSummary: metadata.resolutionSummary,
    coverage: metadata.coverage,
    scanSettings: metadata.scanSettings,
    scanElapsedMs: metadata.scanElapsedMs,
    analysis: metadata.analysis,
    rules: metadata.rules,
    warnings: metadata.warnings,
    ...(metadata.initialError && { scanError: metadata.initialError }),
  };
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
      snapshot: { type: 'string' },
      start: { type: 'string' },
      end: { type: 'string' },
      file: { type: 'string' },
      selection: { type: 'string' },
      rule: { type: 'string' },
      'budget-mib': { type: 'string' },
      scope: { type: 'string', multiple: true },
    },
  });
  const [command, argument, extra] = positionals;
  if (!command || command === 'help' || values.help)
    return { name: 'Cthru', commands: usage, guide: path.join(installation, 'AGENT-GUIDE.md') };
  if (!Object.hasOwn(usage, command)) fail('Unknown command. Use help.');
  const required = [
    'scan',
    'context',
    'query',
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
  const hasSettings = values['budget-mib'] !== undefined || values.scope !== undefined;
  if (hasSettings && command !== 'scan') fail('Use scan to change the parsing budget or scope.');
  const scanSettings = hasSettings
    ? {
        ...(values['budget-mib'] !== undefined && { budgetMiB: integer(values['budget-mib'], 30, 1, 512) }),
        ...(values.scope && { scope: values.scope }),
      }
    : undefined;
  const started = await ensureViewer(url, command === 'viewer' || command === 'scan', subject, scanSettings);
  let metadata = await api(url, 'meta');
  if (command === 'viewer' || command === 'scan') {
    const same = metadata.root && subject && path.relative(metadata.root, subject) === '';
    if (subject && (!same || (!started && command === 'scan')))
      metadata = await api(url, 'open', { path: subject, scanSettings, compactResponse: true });
    return summary(metadata, url);
  }
  const info = summary(metadata, url);
  const call = (endpoint, data = {}) =>
    api(url, endpoint, { root: info.root, revision: info.snapshotRevision, ...data });
  const query = (collection, data = {}) => call('query', { collection, ...data });
  const pageOptions = () => ({
    ...(values.kind && { kind: values.kind }),
    ...(values.query && { query: values.query }),
    offset: integer(values.offset, 0, 0, Number.MAX_SAFE_INTEGER),
    limit: integer(values.limit, 40, 1, 200),
  });
  switch (command) {
    case 'refresh':
      if (subject && path.relative(info.root, subject))
        fail('This repository is not active. Scan its path first.', 'REPOSITORY_MISMATCH');
      return summary(await call('refresh', { compactResponse: true }), url);
    case 'snapshot':
      if (values.full) return { ...info, snapshot: (await api(url, 'state')).snapshot };
      return { ...info, ...(await query('nodes', pageOptions())) };
    case 'query': {
      if (values.snapshot && values.snapshot !== info.snapshotRevision)
        throw Object.assign(new Error('Source snapshot changed. Request a fresh first page.'), { code: 'SNAPSHOT_STALE', status: 409 });
      return {
        ...info,
        ...(await query(argument, {
          ...pageOptions(),
          ...(values.selection && { selection: { kind: 'auto', id: values.selection } }),
          ...(values.rule && { ruleId: values.rule }),
          ...(values.state && { stateRevision: values.state }),
        })),
      };
    }
    case 'context':
      return call('context', { selection: { kind: 'auto', id: argument } });
    case 'source':
    case 'search': {
      const key = command === 'source' ? argument : values.file;
      if (!key) fail('Pass --file with an inventoried file ID or repository-relative path.');
      const start = integer(values.start, 1, 1, Number.MAX_SAFE_INTEGER);
      const end = integer(values.end, start + (command === 'source' ? 39 : 199), start, start + 399);
      const source = await call('source', { fileId: key, startLine: start, endLine: end });
      if (source.startLine < start)
        fail('Requested start exceeds the file length (' + source.totalLines + ' lines).');
      const coverage = {
        fileId: source.fileId,
        path: source.path,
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
        remove: { groups: [], roles: [], relationships: [], assessments: [] },
      };
    case 'submit': {
      const update = JSON.parse(await input(argument));
      if (update?.remove !== undefined && !metadata.analysisCapabilities?.remove)
        fail(
          'Restart the local Cthru service with this version to use analysis retraction.',
          'VIEWER_MISMATCH'
        );
      return summary(await call('analysis', { update, compactResponse: true }), url);
    }
    case 'analysis':
      return { ...info, ...(await query('analysis', pageOptions())) };
    case 'errors':
      return { ...info, ...(await query('errors', pageOptions())) };
    case 'rule': {
      const offset = integer(values.offset, 0, 0, Number.MAX_SAFE_INTEGER);
      const limit = integer(values.limit, 40, 1, 200);
      const detail = await query('rules', { ruleId: argument, limit: 1 });
      if (!detail.items.length)
        fail('Unknown rule ID. Use rules to list saved requirements.', 'UNKNOWN_RULE');
      const [included, excluded, findings] = await Promise.all([
        query('files', { ruleId: argument, scope: 'included', offset, limit }),
        query('files', { ruleId: argument, scope: 'excluded', offset, limit }),
        query('findings', { ruleId: argument, offset, limit }),
      ]);
      return {
        ...info,
        ...detail.items[0],
        scope: { included, excluded },
        findings,
      };
    }
    case 'rules':
      return { ...info, ...(await query('rules', pageOptions())) };
    case 'rule-preview':
    case 'rule-save': {
      const raw = await input(argument);
      const rule = parseRule(raw);
      const saved = await query('rules', { ruleId: rule.id, limit: 1 });
      const previous = saved.items[0];
      const data = { raw, name: previous?.filename };
      if (command === 'rule-preview')
        return {
          ...info,
          ruleId: rule.id,
          preview: await call('preview', {
            ...data,
            compactResponse: true,
            offset: integer(values.offset, 0, 0, Number.MAX_SAFE_INTEGER),
            limit: integer(values.limit, 40, 1, 200),
          }),
        };
      if (!values.state) fail('Pass the stateRevision returned by rule-preview with --state.');
      return summary(
        await call('rules', {
          ...data,
          stateRevision: values.state,
          previousRaw: previous?.raw ?? null,
          compactResponse: true,
        }),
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
