#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { access, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import packageInfo from '../package.json' with { type: 'json' };
import { scanProgressLabel } from './scan-progress.js';
import { reviewMarkdown } from './change-review-text.js';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { SCANNER_VERSION } from './scanner-version.js';
import { cliScanSettings, scanFlags, MAX_FILE_LIMIT } from './scan-options.js';
import { selectionFragment } from './viewer-link.js';
import { encodeCursor } from './server/source-navigation.js';

const installation = fileURLToPath(new URL('../', import.meta.url));
const HEALTH_TIMEOUT_MS = 2_000;
const MAX_CONSECUTIVE_SCAN_TIMEOUTS = 3;
const usage = {
  status: 'status                        Show the local viewer, active checkout and scan progress',
  stop: 'stop                          Gracefully stop the viewer for this workspace',
  serve: 'serve [repository-path] [--max-files N] [--budget-mib N] [--scope GLOB ...]   Run the viewer in this terminal until stopped',
  design: 'design show|validate|compare|diff|verify|prompt|attach|remove-result <file>  Portable architecture proposals. Use design help for options.',
  poteto: 'poteto init|instructions|check|review|baseline|sync --repo <path>  Use poteto help for options',
  viewer: 'viewer [repository-path] [--selection NODE-ID] [--view investigations|design|review]     Open the local viewer',
  review: 'review [--selection ID] [--member REF ...] [--request ID] [--archived] [--depth 2] [--design FILE] [--since COMMIT] [--markdown] [--excerpts] [--offset N]   Review the active checkout',
  'mark-reviewed': 'mark-reviewed                 Pin the active scan as the comparison baseline',
  'review-save': 'review-save <action.json|->    Save a versioned workflow, investigation response, or maintainer decision',
  scan: `scan <repository-path> [--max-files N] [--budget-mib 96] [--scope GLOB ...]   Inventory 1..${MAX_FILE_LIMIT} files (default 10000), independently of the parsing budget`,
  repair: 'repair <repository-path>          Archive a damaged large-workspace manifest and rebuild structural facts',
  refresh: 'refresh [repository-path]    Rescan the active repository after a batch of edits',
  snapshot: 'snapshot [--kind KIND] [--query TEXT] [--limit N] [--offset N] | --full',
  query: 'query <collection> [--inventory REVISION] [--selection NODE-ID] [--category CATEGORY] [--rule RULE-ID] [--stale] [--query TEXT] [--offset N] [--limit N] [--snapshot REVISION] [--state REVISION] · edges also accepts --resolution all|gaps|literals|workspace|internal|config|computed|runtime and --purpose application|tests|fixtures|tooling|docs|generated',
  context: 'context <node-id>            Read bounded context, source and applicable rules',
  source:
    'source <file-id-or-path> [--start LINE] [--end LINE] [--cursor TOKEN] [--snapshot REVISION]',
  search:
    'search <literal> [--file <id-or-path> | --selection NODE-ID] [--start LINE] [--end LINE] [--cursor TOKEN] [--snapshot REVISION]',
  template: 'template                     Get an empty update pinned to the current state',
  submit:
    'submit <json-file|-> [--reattach]          Upsert records and retract IDs in remove.{groups,roles,relationships,assessments,evidenceLinks,diagrams}',
  analysis: 'analysis [--portable] [--stale] [--kind group|role|relationship|assessment|evidence-link|diagram] [--query TEXT] [--offset N] [--limit N] [--snapshot REVISION] [--state REVISION]',
  'verification-import':
    'verification-import <json-file|->    Import an inert recorded result; testCaseChunks may batch up to 200 named cases',
  verifications:
    'verifications [--offset N] [--limit N] [--state REVISION]    List recorded results',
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

function snapshotStale() {
  throw Object.assign(new Error('Source snapshot changed. Start a fresh source or search window.'), {
    code: 'SNAPSHOT_STALE',
    status: 409,
  });
}

function decodeCursor(token) {
  if (typeof token !== 'string' || token.length === 0 || token.length > 16_384)
    fail('Invalid source continuation cursor.', 'CURSOR_INVALID');
  let value;
  try {
    value = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    fail('Invalid source continuation cursor.', 'CURSOR_INVALID');
  }
  if (
    value?.version !== 1 ||
    !['source', 'search'].includes(value.mode) ||
    typeof value.repositoryId !== 'string' ||
    typeof value.snapshotRevision !== 'string' ||
    typeof value.fileId !== 'string' ||
    typeof value.path !== 'string' ||
    !Number.isSafeInteger(value.line) ||
    value.line < 1 ||
    !Number.isSafeInteger(value.byteOffset) ||
    value.byteOffset < 0 ||
    !Number.isSafeInteger(value.endLine) ||
    value.endLine < value.line ||
    (value.mode === 'search' && typeof value.literal !== 'string')
  )
    fail('Invalid source continuation cursor.', 'CURSOR_INVALID');
  return value;
}

async function health(url, needsDesign = false, managing = false) {
  const signal = AbortSignal.timeout(HEALTH_TIMEOUT_MS);
  let info;
  try {
    const response = await fetch(url + '/api/health', {signal, redirect:'error'});
    if (response.ok) info = await response.json();
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return false;
    if (signal.aborted)
      fail(`The Cthru viewer did not respond within ${HEALTH_TIMEOUT_MS / 1_000} seconds.`, 'VIEWER_TIMEOUT');
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (info?.app !== 'Cthru' || info.apiVersion !== 2) {
    fail(
      'This port is occupied by a different service or an older Cthru viewer. Stop it or select CTHRU_PORT.',
      'VIEWER_MISMATCH'
    );
  }
  if (!managing && info.scannerVersion !== SCANNER_VERSION) {
    fail(
      `This viewer uses scanner ${info.scannerVersion ?? '(unreported)'}. Restart the local Cthru service to use ${SCANNER_VERSION}, or choose a separate CTHRU_PORT and CTHRU_WORKSPACE.`,
      'VIEWER_MISMATCH'
    );
  }
  if (needsDesign && info.designSchemaVersion !== 1)
    fail('Restart the local Cthru service to open Architecture design, or choose a separate CTHRU_PORT and CTHRU_WORKSPACE.', 'VIEWER_MISMATCH');
  if (
    process.env.CTHRU_WORKSPACE &&
    (typeof info.workspaceBase !== 'string' || path.relative(path.resolve(process.env.CTHRU_WORKSPACE), info.workspaceBase) !== '')
  ) {
    fail('The viewer on this port uses a different CTHRU_WORKSPACE.', 'WORKSPACE_MISMATCH');
  }
  return info;
}

async function waitForScan(url, info) {
  let lastNotice = 0;
  let consecutiveTimeouts = 0;
  while (info.initializing) {
    if (human && Date.now() - lastNotice > 2500) {
      process.stderr.write(`${scanProgressLabel(info.scanProgress)}… ${url}\n`);
      lastNotice = Date.now();
    }
    await delay(500);
    try {
      info = await health(url);
      consecutiveTimeouts = 0;
    } catch (error) {
      if (error.code !== 'VIEWER_TIMEOUT' || ++consecutiveTimeouts > MAX_CONSECUTIVE_SCAN_TIMEOUTS)
        throw error;
      continue;
    }
    if (!info) fail('The viewer stopped during its initial scan.', 'VIEWER_OFFLINE');
  }
}

async function manageViewer(command, url) {
  const info = await health(url, false, true);
  if (!info) return { status: 'offline', viewerUrl: url };
  if (command === 'status') return { ...info, status: info.scanProgress || info.initializing ? 'scanning' : 'running' };
  if (!info.canStop) fail('This viewer predates the stop command or is managed by another host. Stop its foreground process or use its workspace lock to identify the owner.', 'STOP_UNAVAILABLE');
  const base = path.resolve(process.env.CTHRU_WORKSPACE || path.join(os.homedir(), '.cthru-workspace'));
  if (path.relative(base, info.workspaceBase)) fail('Set CTHRU_WORKSPACE to the active viewer’s workspace before stopping it.', 'WORKSPACE_MISMATCH');
  const lock = path.join(base, 'server.lock');
  const owner = JSON.parse(await readFile(lock, 'utf8'));
  if (owner.pid !== info.pid || !owner.token) fail('The workspace lock does not identify this viewer.', 'WORKSPACE_MISMATCH');
  const response = await api(url, 'stop', { token: owner.token });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    await delay(100);
    try {
      const current = JSON.parse(await readFile(lock, 'utf8'));
      if (current.token !== owner.token) return { status: 'stopped', viewerUrl: url };
    } catch (error) {
      if (error.code === 'ENOENT') return { status: 'stopped', viewerUrl: url };
      // Windows can briefly deny reads while the authenticated viewer deletes its lock.
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code) ||
          Date.now() >= deadline) throw error;
    }
  }
  return { ...response, viewerUrl: url };
}

async function ensureViewer(url, mayStart, subject, scanSettings, needsDesign) {
  const running = await health(url, needsDesign);
  if (running) { await waitForScan(url, running); return false; }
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
    const startupDeadline = Date.now() + 180_000;
    while (Date.now() < startupDeadline) {
      await delay(150);
      const info = await health(url, needsDesign);
      if (info) { await waitForScan(url, info); return true; }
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
    compiler: metadata.compiler,
    snapshotRevision: metadata.snapshotRevision,
    inventoryRevision: metadata.inventoryRevision,
    stateRevision: metadata.stateRevision,
    viewerUrl: url,
    files: metadata.files,
    components: metadata.components,
    declarations: metadata.declarations,
    importReferences: metadata.importReferences,
    dependencyReferences: metadata.dependencyReferences,
    literalResolutionComplete: metadata.literalResolutionComplete,
    dependencyResolutionComplete: metadata.dependencyResolutionComplete,
    resolutionSummary: metadata.resolutionSummary,
    coverage: metadata.coverage,
    scanSettings: metadata.scanSettings,
    scanSettingsSource: metadata.scanSettingsSource,
    scanElapsedMs: metadata.scanElapsedMs,
    analysis: metadata.analysis,
    rules: metadata.rules,
    verificationRuns: metadata.verificationRuns,
    warnings: metadata.warnings,
    ...(metadata.initialError && { scanError: metadata.initialError }),
  };
}

const argv = process.argv.slice(2);
const optionEnd = argv.includes('--') ? argv.indexOf('--') : argv.length;
const jsonOption = argv.slice(0, optionEnd).indexOf('--json');
const human = Boolean(process.stdout.isTTY && jsonOption === -1);
if (jsonOption >= 0) argv.splice(jsonOption, 1);

async function main() {
  if (argv.length === 1 && ['--version', '-v', 'version'].includes(argv[0]))
    return { name: 'Cthru', version: packageInfo.version, scannerVersion: SCANNER_VERSION };
  if (argv[0] === 'design') {
    const { runDesignCli } = await import('./design-cli.js');
    return runDesignCli(argv.slice(1));
  }
  if (argv[0] === 'poteto') {
    const { runPotetoCli } = await import('./poteto-cli.js');
    return runPotetoCli(argv.slice(1));
  }
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      full: { type: 'boolean' },
      portable: { type: 'boolean' }, reattach: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      kind: { type: 'string' },
      query: { type: 'string' },
      limit: { type: 'string' },
      offset: { type: 'string' },
      state: { type: 'string' },
      snapshot: { type: 'string' },
      inventory: { type: 'string' },
      start: { type: 'string' },
      end: { type: 'string' },
      file: { type: 'string' },
      cursor: { type: 'string' },
      selection: { type: 'string' },
      view: { type: 'string' },
      category: { type: 'string' },
      resolution: { type: 'string' },
      purpose: { type: 'string' },
      rule: { type: 'string' },
      ...scanFlags,
      stale: { type: 'boolean' },
      member: { type:'string', multiple:true },
      archived: { type:'boolean' },
      depth: { type:'string' }, design:{type:'string'}, since:{type:'string'}, markdown:{type:'boolean'},
      excerpts:{type:'boolean'}, request:{type:'string'}, 'confirm-repository':{type:'boolean'},
    },
  });
  const [command, argument, extra] = positionals;
  if (!command || command === 'help' || values.help)
    return { name: 'Cthru', commands: usage, guide: path.join(installation, 'AGENT-GUIDE.md') };
  if (!Object.hasOwn(usage, command)) fail('Unknown command. Use help.');
  if (values.view !== undefined && (command !== 'viewer' || !['design','investigations','review'].includes(values.view)))
    fail('Use --view design, review or investigations with viewer.');
  if (values.category !== undefined && command !== 'query')
    fail('--category is only valid for query investigations.');
  if ((values.resolution !== undefined || values.purpose !== undefined) && (command !== 'query' || argument !== 'edges'))
    fail('Use --resolution and --purpose with query edges.');
  if (values.inventory && !['query', 'snapshot'].includes(command)) fail('--inventory is for paged snapshot and query commands.');
  if (values.portable && command !== 'analysis') fail('--portable is only valid for analysis.');
  if (values.reattach && command !== 'submit') fail('--reattach is only valid for submit.');
  if (values.cursor && !['source', 'search'].includes(command))
    fail('--cursor is only valid for source and search.');
  if (values.stale && !['analysis', 'query'].includes(command))
    fail('--stale is only valid for analysis and query.');
  const required = [
    'scan',
    'repair',
    'context',
    'query',
    'source',
    'search',
    'submit',
    'verification-import',
    'review-save',
    'rule',
    'rule-save',
    'rule-preview',
  ].includes(command);
  if (
    extra !== undefined ||
    (required && !argument) ||
    (!required && !['viewer', 'refresh', 'serve'].includes(command) && argument)
  )
    fail(usage[command]);
  const url = 'http://127.0.0.1:' + integer(process.env.CTHRU_PORT, 4317, 1, 65535);
  const handlesPath = ['viewer', 'scan', 'repair', 'refresh', 'serve'].includes(command);
  const subject = handlesPath && argument ? await realpath(path.resolve(argument)) : undefined;
  const hasSettings = Object.keys(scanFlags).some(flag => values[flag] !== undefined);
  if (hasSettings && !['scan', 'serve'].includes(command)) fail('Use scan or serve to change the file limit, parsing budget or scope.');
  const scanSettings = hasSettings ? cliScanSettings(values) : undefined;
  if (command === 'status' || command === 'stop') return manageViewer(command, url);
  if (command === 'serve') {
    const { startViewer } = await import('./server/http.js');
    await startViewer(subject, scanSettings, message => process.stderr.write(message + '\n'));
    return { status: 'running', viewerUrl: url };
  }
  const started = await ensureViewer(url, ['viewer', 'scan', 'repair'].includes(command), subject, scanSettings, values.view === 'design');
  let metadata = await api(url, 'meta');
  if ((['review','mark-reviewed','review-save'].includes(command) || values.view === 'review') && metadata.changeReviewVersion !== 1)
    fail('Restart the local viewer from this Cthru checkout to use Change Review.', 'VIEWER_MISMATCH');
  if (command === 'viewer' || command === 'scan') {
    const same = metadata.root && subject && path.relative(metadata.root, subject) === '';
    if (subject && (!same || (!started && command === 'scan')))
      metadata = await api(url, 'open', { path: subject, scanSettings, compactResponse: true });
    const info = summary(metadata, url);
    if (command === 'viewer' && (values.selection || values.view)) {
      if (values.selection) await api(url, 'query', {
        root: info.root,
        revision: info.snapshotRevision,
        collection: 'files',
        selection: { kind: 'auto', id: values.selection },
        limit: 1,
      });
      info.viewerUrl += '/' + selectionFragment(info.repositoryId, values.selection || 'repository', { view: values.view, request:values.request });
    }
    return info;
  }
  if (command === 'repair')
    return summary(await api(url, 'repair', { path: subject, compactResponse: true }), url);
  const info = summary(metadata, url);
  const call = (endpoint, data = {}) =>
    api(url, endpoint, { root: info.root, revision: info.snapshotRevision, ...data });
  const query = (collection, data = {}) => call('query', {
    collection, inventoryRevision: values.inventory ?? info.inventoryRevision, ...data,
  });
  const pageOptions = () => ({
    ...(values.kind && { kind: values.kind }),
    ...(values.query && { query: values.query }),
    ...(values.stale && { stale: true }),
    offset: integer(values.offset, 0, 0, Number.MAX_SAFE_INTEGER),
    limit: integer(values.limit, 40, 1, 200),
  });
  switch (command) {
    case 'review': {
      const report = await call('change-review',{selectionId:values.selection,memberIds:values.member,
        depth:integer(values.depth,1,1,2),offset:integer(values.offset,0,0,Number.MAX_SAFE_INTEGER),
        limit:integer(values.limit,30,1,200),since:values.since,excerpts:values.excerpts,requestId:values.request,
        includeArchived:values.archived,
        ...(values.design && {design:JSON.parse(await input(values.design)),confirmRepository:values['confirm-repository']}),
        revision:values.snapshot || info.snapshotRevision,stateRevision:values.state || info.stateRevision});
      return values.markdown ? reviewMarkdown(report) : report;
    }
    case 'mark-reviewed':
      return call('review-action',{action:'mark-reviewed',repositoryId:info.repositoryId,revision:values.snapshot || info.snapshotRevision,stateRevision:values.state || info.stateRevision});
    case 'review-save': {
      const action = JSON.parse(await input(argument));
      if (!action.repositoryId || !action.snapshotRevision || !action.stateRevision) fail('Use the repositoryId, snapshotRevision and stateRevision from cthru review.');
      return call('review-action',{...action,root:info.root,revision:action.snapshotRevision});
    }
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
          ...(values.category && { category: values.category }),
          ...(values.resolution !== undefined && { resolution: values.resolution }),
          ...(values.purpose !== undefined && { purpose: values.purpose }),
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
      if (values.snapshot && values.snapshot !== info.snapshotRevision) snapshotStale();
      if (command === 'search' && values.file && values.selection) fail('Choose --file or --selection.');
      if (!key && command === 'search') {
        if (values.start || values.end) fail('Line ranges require --file.');
        return call('search-area', {literal:argument, selectionId:values.selection, cursor:values.cursor,
          stateRevision:values.state || info.stateRevision});
      }
      const cursor = values.cursor ? decodeCursor(values.cursor) : null;
      if (cursor && (values.start !== undefined || values.end !== undefined))
        fail('Do not combine --cursor with --start or --end.');
      if (cursor?.mode !== undefined && cursor.mode !== command)
        fail('Continuation cursor belongs to a different command.', 'CURSOR_MISMATCH');
      if (
        cursor &&
        (cursor.repositoryId !== info.repositoryId || cursor.snapshotRevision !== info.snapshotRevision)
      )
        snapshotStale();
      if (cursor && key !== cursor.fileId && key !== cursor.path)
        fail('Continuation cursor belongs to a different file.', 'CURSOR_MISMATCH');
      if (cursor?.mode === 'search' && cursor.literal !== argument)
        fail('Continuation cursor belongs to a different search literal.', 'CURSOR_MISMATCH');
      const start = cursor?.line ?? integer(values.start, 1, 1, Number.MAX_SAFE_INTEGER);
      const end = cursor?.endLine ??
        integer(values.end, start + (command === 'source' ? 39 : 199), start, start + 399);
      let result;
      try {
        result = await call(command, {
          fileId: key,
          startLine: start,
          endLine: end,
          ...(command === 'source'
            ? {
                page: true,
                startByte: cursor?.byteOffset ?? 0,
              }
            : { literal: argument }),
        });
      } catch (error) {
        if (/active snapshot changed/i.test(error.message)) snapshotStale();
        if (command === 'search' && /Unknown workspace operation/.test(error.message))
          fail(
            'The running Cthru service does not support bounded source search. Restart it and retry.',
            'VIEWER_MISMATCH'
          );
        throw error;
      }
      if (
        !Object.hasOwn(result, 'requestedEndLine') ||
        !Object.hasOwn(result, 'nextPosition') ||
        (command === 'source' && !Object.hasOwn(result, 'textBytes')) ||
        (command === 'search' && !Object.hasOwn(result, 'matchesBytes'))
      )
        fail(
          'The running Cthru service does not support bounded source continuations. Restart it and retry.',
          'VIEWER_MISMATCH'
        );
      if (result.startLine < start)
        fail('Requested start exceeds the file length (' + result.totalLines + ' lines).');
      const nextPosition = result.nextPosition;
      const nextCursor = nextPosition
        ? encodeCursor({
            mode: command,
            repositoryId: info.repositoryId,
            snapshotRevision: info.snapshotRevision,
            fileId: result.fileId,
            path: result.path,
            ...(command === 'search' && { literal: argument }),
            line: nextPosition.line,
            byteOffset: nextPosition.byteOffset,
            endLine: result.requestedEndLine,
          })
        : null;
      const continuationRequiresCursor = Boolean(
        nextPosition && nextPosition.byteOffset > 0
      );
      const nextLine = continuationRequiresCursor
        ? null
        : nextPosition?.line ??
          (result.requestedEndLine < result.totalLines ? result.requestedEndLine + 1 : null);
      const coverage = {
        fileId: result.fileId,
        path: result.path,
        snapshotRevision: info.snapshotRevision,
        startLine: result.startLine,
        endLine: result.endLine,
        requestedEndLine: result.requestedEndLine,
        totalLines: result.totalLines,
        windowComplete: nextCursor === null,
        fileComplete: nextCursor === null && result.requestedEndLine >= result.totalLines,
        ...(!continuationRequiresCursor && { nextLine }),
        nextCursor,
        continuationRequiresCursor,
      };
      if (command === 'source')
        return {
          ...coverage,
          startByte: result.startByte,
          endByte: result.endByte,
          endLineComplete: result.endLineComplete,
          text: result.text,
          textBytes: result.textBytes,
          textByteLimit: result.textByteLimit,
          byteTruncated: result.byteTruncated,
          textTruncated: result.byteTruncated,
        };
      return {
        ...coverage,
        matched: result.matched,
        matches: result.matches,
        matchLimit: result.matchLimit,
        matchesBytes: result.matchesBytes,
        matchesByteLimit: result.matchesByteLimit,
        matchesTruncated: result.matchesTruncated,
        limitReason: result.limitReason,
      };
    }
    case 'template':
      return {
        schemaVersion: 1,
        repositoryId: info.repositoryId,
        snapshotRevision: info.snapshotRevision,
        stateRevision: info.stateRevision,
        analysisCapabilities: metadata.analysisCapabilities,
        schemaGuidance: {
          relationshipContractSides: {
            optional: true,
            shape: {
              source: { summary: 'string', evidence: 'non-empty subset of relationship.evidence' },
              target: { summary: 'string', evidence: 'non-empty subset of relationship.evidence' },
            },
          },
          supportingFileIds: 'Optional shared context in a group, separate from its owned fileIds.',
          mechanism: 'Optional communication detail on a relationship, e.g. WebSocket.',
          endpoints: 'Use node IDs, never edge IDs. External targets must match a scanned external:<specifier> or external:<package>.',
          unresolvedProducer: {
            type: ['event', 'data-access'], targetStatus: 'unresolved', targetId: null,
            requirement: 'cite source evidence and contractSides.source only',
          },
          clientExpectation: {
            type: 'api',
            targetId: null,
            requirement: 'source contract side with explicit evidence; target contract side is not allowed',
          },
          diagram: {
            id: 'diagram:<stable-slug>',
            kind: 'system|c4|component|deployment|data-flow|entity|class|activity|sequence|state|use-case',
            requirement: 'documented or inferred basis, source evidence, local node IDs, and ordered edges',
          },
        },
        groups: [],
        roles: [],
        relationships: [],
        assessments: [],
        evidenceLinks: [],
        diagrams: [],
        remove: {
          groups: [],
          roles: [],
          relationships: [],
          assessments: [],
          evidenceLinks: [],
          diagrams: [],
        },
      };
    case 'submit': {
      const update = JSON.parse(await input(argument));
      if (values.reattach && values.snapshot && values.snapshot !== info.snapshotRevision) snapshotStale();
      if (values.reattach) return summary(await call('reattach', {document:update,compactResponse:true,
        stateRevision:values.state || info.stateRevision}),url);
      if (update?.remove !== undefined && !metadata.analysisCapabilities?.remove)
        fail(
          'Restart the local Cthru service with this version to use analysis retraction.',
          'VIEWER_MISMATCH'
        );
      if (
        ((update?.evidenceLinks?.length ?? 0) > 0 ||
          (update?.remove?.evidenceLinks?.length ?? 0) > 0) &&
        !metadata.analysisCapabilities?.evidenceLinks
      )
        fail(
          'Restart the local Cthru service with this version to use Poteto evidence links.',
          'VIEWER_MISMATCH'
        );
      if (((update?.diagrams?.length ?? 0) > 0 || (update?.remove?.diagrams?.length ?? 0) > 0) &&
          !metadata.analysisCapabilities?.diagrams)
        fail('Restart the local Cthru service with this version to use source-backed diagrams.', 'VIEWER_MISMATCH');
      const relationships = Array.isArray(update?.relationships) ? update.relationships : [];
      if (
        relationships.some(
          (relationship) =>
            relationship &&
            typeof relationship === 'object' &&
            Object.hasOwn(relationship, 'contractSides')
        ) &&
        !metadata.analysisCapabilities?.contractSides
      )
        fail(
          'Restart the local Cthru service with this version to submit relationship contract sides.',
          'VIEWER_MISMATCH'
        );
      if (
        relationships.some(
          (relationship) =>
            relationship &&
            typeof relationship === 'object' &&
            (!Object.hasOwn(relationship, 'targetId') || relationship.targetId == null)
        ) &&
        !metadata.analysisCapabilities?.clientExpectations
      )
        fail(
          'Restart the local Cthru service with this version to submit a client-only API expectation.',
          'VIEWER_MISMATCH'
        );
      return summary(await call('analysis', { update, compactResponse: true }), url);
    }
    case 'analysis':
      if (values.snapshot && values.snapshot !== info.snapshotRevision) snapshotStale();
      if (values.portable) {
        if (values.kind || values.stale || values.query || values.offset || values.limit)
          fail('Portable transfer exports all current groups, roles, relationships and diagrams. Remove paging and filters.');
        return call('analysis-transfer',{stateRevision:values.state || info.stateRevision});
      }
      return {
        ...info,
        ...(await query('analysis', {
          ...pageOptions(),
          ...(values.state && { stateRevision: values.state }),
        })),
      };
    case 'verification-import': {
      const record = JSON.parse(await input(argument));
      if (record?.testCaseChunks !== undefined && !metadata.analysisCapabilities?.testCaseChunks)
        fail('Restart the local Cthru service with this version to import grouped test cases.', 'VIEWER_MISMATCH');
      if (record?.testCases?.length && !metadata.analysisCapabilities?.namedTestCases)
        fail('Restart the local Cthru service with this version to import named test outcomes.', 'VIEWER_MISMATCH');
      return { ...info, ...(await call('verification-import', { record })) };
    }
    case 'verifications':
      return {
        ...info,
        ...(await call('verifications', {
          offset: integer(values.offset, 0, 0, Number.MAX_SAFE_INTEGER),
          limit: integer(values.limit, 20, 1, 30),
          ...(values.state && { stateRevision: values.state }),
        })),
      };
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
      const { parseRule } = await import('./server/rules.js');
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
          previousRaw: previous?.diskRaw ?? previous?.raw ?? null,
          compactResponse: true,
        }),
        url
      );
    }
  }
}

try {
  const output = await main();
  let text;
  if (typeof output === 'string') text = output;
  else if (human && output.commands) {
    const prefix = ['poteto', 'design'].includes(argv[0]) ? 'cthru ' + argv[0] : 'cthru';
    text = (output.name || 'Cthru architecture design') + '\n\n' +
      Object.values(output.commands).map(command => '  ' + prefix + ' ' + command).join('\n') +
      '\n\nUse --json for machine-readable output.\n';
  } else if (human && output.version && !output.viewerUrl)
    text = `Cthru ${output.version} (${output.scannerVersion})\n`;
  else if (human && output.viewerUrl && (output.status || ['viewer','scan','refresh'].includes(argv[0]))) {
    const {scanSettings:settings,coverage} = output;
    const inventory = settings && coverage &&
      `Inventory: ${coverage.inventoriedFiles} of ${coverage.inventoryCandidates} files · ${coverage.omittedByInventoryLimit} omitted · limit ${settings.maxFiles} files · parsing budget ${settings.budgetMiB} MiB`;
    text = [output.repositoryName || 'Cthru viewer', output.root, output.status,
      output.scanProgress && scanProgressLabel(output.scanProgress), output.viewerUrl,
      inventory, output.resolutionSummary, output.scanError].filter(Boolean).join('\n') + '\n';
  } else text = JSON.stringify(output, null, human ? 2 : undefined) + '\n';
  process.stdout.write(text);
} catch (error) {
  process.stderr.write(
    (human ? 'Cthru: ' + error.message : JSON.stringify({ ok: false, code: error.code || 'CTHRU_ERROR', error: error.message })) + '\n'
  );
  const badInput = error.code === 'USAGE' ||
    (typeof error.code === 'string' && error.code.startsWith('ERR_PARSE_ARGS')) ||
    ['POTETO_ADOPTION_INVALID','POTETO_BASELINE','POTETO_INVALID','POTETO_GIT_BASE'].includes(error.code) ||
    ['PotetoProjectError','RuleValidationError'].includes(error.name);
  process.exitCode = error.exitCode ?? (badInput ? 2 : error.status === 409 ? 3 : 1);
}
