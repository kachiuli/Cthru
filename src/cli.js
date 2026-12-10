#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { access, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseRule } from './server/rules.js';
import { SCANNER_VERSION } from './scanner-version.js';
import { selectionFragment } from './viewer-link.js';

const installation = fileURLToPath(new URL('../', import.meta.url));
const usage = {
  design: 'design show|validate|compare|diff|verify|prompt|attach <file>  Portable architecture proposals. Use design help for options.',
  poteto: 'poteto init|instructions|check|review|baseline|sync --repo <path>  Use poteto help for options',
  viewer: 'viewer [repository-path] [--selection NODE-ID] [--view investigations|design]     Open the map, investigation queue or design editor',
  scan: 'scan <repository-path> [--budget-mib 96] [--scope GLOB ...]   Scan and remember the parsing budget and inclusion globs',
  refresh: 'refresh [repository-path]    Rescan the active repository after a batch of edits',
  snapshot: 'snapshot [--kind KIND] [--query TEXT] [--limit N] [--offset N] | --full',
  query: 'query <collection> [--selection NODE-ID] [--category CATEGORY] [--rule RULE-ID] [--stale] [--query TEXT] [--offset N] [--limit N] [--snapshot REVISION] [--state REVISION]',
  context: 'context <node-id>            Read bounded context, source and applicable rules',
  source:
    'source <file-id-or-path> [--start LINE] [--end LINE] [--cursor TOKEN] [--snapshot REVISION]',
  search:
    'search <literal> --file <id-or-path> [--start LINE] [--end LINE] [--cursor TOKEN] [--snapshot REVISION]',
  template: 'template                     Get an empty update pinned to the current state',
  submit:
    'submit <json-file|->          Upsert records and retract IDs in remove.{groups,roles,relationships,assessments,evidenceLinks}',
  analysis: 'analysis [--stale] [--kind group|role|relationship|assessment|evidence-link] [--query TEXT] [--offset N] [--limit N] [--snapshot REVISION] [--state REVISION]',
  'verification-import':
    'verification-import <json-file|->    Import an inert recorded result pinned to this snapshot',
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

function encodeCursor(value) {
  return Buffer.from(JSON.stringify({ version: 1, ...value })).toString('base64url');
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

async function health(url, needsDesign = false) {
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
  if (info.scannerVersion !== SCANNER_VERSION) {
    fail(
      `This viewer uses scanner ${info.scannerVersion ?? '(unreported)'}. Restart the local Cthru service to use ${SCANNER_VERSION}, or choose a separate CTHRU_PORT and CTHRU_WORKSPACE.`,
      'VIEWER_MISMATCH'
    );
  }
  if (needsDesign && info.designSchemaVersion !== 1)
    fail('Restart the local Cthru service to open Architecture design, or choose a separate CTHRU_PORT and CTHRU_WORKSPACE.', 'VIEWER_MISMATCH');
  if (
    process.env.CTHRU_WORKSPACE &&
    path.relative(path.resolve(process.env.CTHRU_WORKSPACE), info.workspaceBase) !== ''
  ) {
    fail('The viewer on this port uses a different CTHRU_WORKSPACE.', 'WORKSPACE_MISMATCH');
  }
  return true;
}

async function ensureViewer(url, mayStart, subject, scanSettings, needsDesign) {
  if (await health(url, needsDesign)) return false;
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
      if (await health(url, needsDesign)) return true;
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
    scanSettingsSource: metadata.scanSettingsSource,
    scanElapsedMs: metadata.scanElapsedMs,
    analysis: metadata.analysis,
    rules: metadata.rules,
    verificationRuns: metadata.verificationRuns,
    warnings: metadata.warnings,
    ...(metadata.initialError && { scanError: metadata.initialError }),
  };
}

async function main() {
  if (process.argv[2] === 'design') {
    const { runDesignCli } = await import('./design-cli.js');
    return runDesignCli(process.argv.slice(3));
  }
  if (process.argv[2] === 'poteto') {
    const { runPotetoCli } = await import('./poteto-cli.js');
    return runPotetoCli(process.argv.slice(3));
  }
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
      cursor: { type: 'string' },
      selection: { type: 'string' },
      view: { type: 'string' },
      category: { type: 'string' },
      rule: { type: 'string' },
      'budget-mib': { type: 'string' },
      scope: { type: 'string', multiple: true },
      stale: { type: 'boolean' },
    },
  });
  const [command, argument, extra] = positionals;
  if (!command || command === 'help' || values.help)
    return { name: 'Cthru', commands: usage, guide: path.join(installation, 'AGENT-GUIDE.md') };
  if (!Object.hasOwn(usage, command)) fail('Unknown command. Use help.');
  if (values.view !== undefined && (command !== 'viewer' || !['design','investigations'].includes(values.view)))
    fail('Use --view design or --view investigations with viewer.');
  if (values.category !== undefined && command !== 'query')
    fail('--category is only valid for query investigations.');
  if (values.cursor && !['source', 'search'].includes(command))
    fail('--cursor is only valid for source and search.');
  if (values.stale && !['analysis', 'query'].includes(command))
    fail('--stale is only valid for analysis and query.');
  const required = [
    'scan',
    'context',
    'query',
    'source',
    'search',
    'submit',
    'verification-import',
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
  const started = await ensureViewer(url, command === 'viewer' || command === 'scan', subject, scanSettings, values.view === 'design');
  let metadata = await api(url, 'meta');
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
      info.viewerUrl += '/' + selectionFragment(info.repositoryId, values.selection || 'repository', { view: values.view });
    }
    return info;
  }
  const info = summary(metadata, url);
  const call = (endpoint, data = {}) =>
    api(url, endpoint, { root: info.root, revision: info.snapshotRevision, ...data });
  const query = (collection, data = {}) => call('query', { collection, ...data });
  const pageOptions = () => ({
    ...(values.kind && { kind: values.kind }),
    ...(values.query && { query: values.query }),
    ...(values.stale && { stale: true }),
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
          ...(values.category && { category: values.category }),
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
      if (values.snapshot && values.snapshot !== info.snapshotRevision) snapshotStale();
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
          clientExpectation: {
            type: 'api',
            targetId: null,
            requirement: 'source contract side with explicit evidence; target contract side is not allowed',
          },
        },
        groups: [],
        roles: [],
        relationships: [],
        assessments: [],
        evidenceLinks: [],
        remove: {
          groups: [],
          roles: [],
          relationships: [],
          assessments: [],
          evidenceLinks: [],
        },
      };
    case 'submit': {
      const update = JSON.parse(await input(argument));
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
      return {
        ...info,
        ...(await query('analysis', {
          ...pageOptions(),
          ...(values.state && { stateRevision: values.state }),
        })),
      };
    case 'verification-import': {
      const record = JSON.parse(await input(argument));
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
  process.stdout.write(typeof output === 'string' ? output : JSON.stringify(output) + '\n');
} catch (error) {
  process.stderr.write(
    JSON.stringify({ ok: false, code: error.code || 'CTHRU_ERROR', error: error.message }) + '\n'
  );
  const badInput = error.code === 'USAGE' || error.code?.startsWith('ERR_PARSE_ARGS') ||
    ['POTETO_ADOPTION_INVALID','POTETO_BASELINE','POTETO_INVALID','POTETO_GIT_BASE'].includes(error.code) ||
    ['PotetoProjectError','RuleValidationError'].includes(error.name);
  process.exitCode = error.exitCode ?? (badInput ? 2 : error.status === 409 ? 3 : 1);
}
