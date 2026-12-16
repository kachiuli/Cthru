import { previewScanSettings } from './scan-settings.js';
import { searchArea, portableAnalysis, reattachUpdate } from './agent-tools.js';
import http from 'node:http';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createWorkspace } from './workspace.js';
import { analysisCapabilities, pageRuleEvaluation } from './query.js';
import { browserDetail, compactBrowserState } from './browser-state.js';
import { openingRoutes, requestsOpeningOverview } from './browser-overview.js';
import { packEdges } from '../browser-transfer.js';
import { SCANNER_VERSION } from '../scanner-version.js';
import { confirmPotetoRevision, deliveryPreview, projectMaintenance, projectRulePatch } from './poteto-program.js';
import { buildAdoptionPlan } from './poteto-adoption.js';
import { executionPage } from '../design/verification-presentation.js';
import { buildDesignCatalog, sliceDesignCatalog, diagramRepository } from './design-context.js';
import { expandCatalogBindings } from '../design/catalog-bindings.js';
import { designAction } from './design-review.js';
import { validateDesign } from '../design/document.js';
import packageInfo from '../../package.json' with { type: 'json' };

const project = fileURLToPath(new URL('../../', import.meta.url));
const iconDirectory = path.join(path.dirname(createRequire(import.meta.url).resolve('lucide-static/package.json')), 'icons');
const compress = promisify(gzip);
const example = new URL('../../examples/component-boundary.yaml', import.meta.url);
const types = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const concurrentReads = new Set([
  '/api/design-catalog', '/api/design-report', '/api/design-evidence', '/api/design-prompt', '/api/browser-detail',
  '/api/source', '/api/search', '/api/preview', '/api/poteto-delivery',
  '/api/poteto-adoption-preview', '/api/poteto-maintenance', '/api/poteto-rule-patch',
  '/api/context', '/api/scan-preview', '/api/search-area', '/api/analysis-transfer',
  '/api/query', '/api/verifications', '/api/declaration-files', '/api/browser-edges',
]);
const snapshotOnlyConcurrentReads = new Set(['/api/source', '/api/search', '/api/scan-preview']);

function canReadConcurrently(pathname, data) {
  if (!concurrentReads.has(pathname)) return false;
  if (data.stateRevision !== undefined) return true;
  if (snapshotOnlyConcurrentReads.has(pathname)) return true;
  // Structural detail is immutable within a snapshot. Saved roles and
  // relationships are workspace evidence and require a state revision.
  return pathname === '/api/browser-detail' && ['file', 'symbol', 'edge'].includes(data.kind);
}

function designCheckoutError(reconciliation) {
  const confirmable = reconciliation?.repository?.confirmable === true;
  return Object.assign(
    new Error(reconciliation?.repository?.detail ?? 'This design belongs to a different repository.'),
    {
      code: confirmable
        ? 'DESIGN_REPOSITORY_CONFIRMATION_REQUIRED'
        : 'DESIGN_REPOSITORY_MISMATCH',
      status: 409,
      details: confirmable
        ? ['Confirm this checkout explicitly only after reviewing its package layout and design baseline.']
        : [],
    }
  );
}

async function body(request) {
  if (!request.headers['content-type']?.startsWith('application/json'))
    throw new Error('Send a JSON request.');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) throw new Error('Request is too large (8 MiB maximum).');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createApp(workspace, initialError = '', lifecycle = {}) {
  let queue = Promise.resolve();
  let designCache;
  async function designCatalog(data, statements = false) {
    const meta = workspace.metadata();
    const key = JSON.stringify([
      meta.repositoryId,
      meta.snapshotRevision,
      meta.inventoryRevision,
      meta.stateRevision,
      meta.scannedAt,
    ]);
    if (designCache?.key !== key) {
      const catalog = await buildDesignCatalog(workspace.state(), { statements: true });
      workspace.guard(data);
      designCache = { key, catalog };
    }
    if (statements) return designCache.catalog;
    return designCache.expanded ??= expandCatalogBindings(designCache.catalog);
  }
  const server = http.createServer(async (request, response) => {
    const send = async (status, value) => {
      if (request.headers['x-cthru-viewer'] === '1' && value?.browser?.staged &&
          value.snapshot?.edges.length > 1500) {
        const overview = requestsOpeningOverview(request.url)
          ? openingRoutes(value.snapshot, value.agentAnalysis) : null;
        if (overview?.openingRoutes) value = {...value, snapshot:overview};
        else {
          // When area ownership is incomplete, preserve every statement in the compact format.
          const {edges, ...snapshot} = value.snapshot;
          value = {...value, snapshot:{...snapshot, edgeRows:packEdges(snapshot.files, edges)}};
        }
      }
      const json = JSON.stringify(value);
      const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Vary': 'Accept-Encoding',
      };
      const acceptsGzip = (request.headers['accept-encoding'] ?? '').split(',').some(entry => {
        const [encoding, weight] = entry.trim().toLowerCase().split(/\s*;\s*/);
        return encoding === 'gzip' && (!weight || Number(weight.replace(/^q=/, '')) > 0);
      });
      if (json.length >= 32768 && acceptsGzip) {
        const compressed = await compress(json, { level: 1 });
        response.writeHead(status, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': compressed.length });
        response.end(compressed);
      } else {
        response.writeHead(status, headers);
        response.end(json);
      }
    };
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    );
    const port = server.address().port;
    const host = request.headers.host;
    if (
      !['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
      (request.headers.origin && request.headers.origin !== 'http://' + host)
    ) {
      send(403, {
        error: 'This workspace is available from its local address only.',
      });
      return;
    }
    const url = new URL(request.url, 'http://' + host);
    try {
      if (url.pathname === '/api/health' && request.method === 'GET') {
        const active = workspace.metadata();
        return send(200, {
          app: 'Cthru',
          version: packageInfo.version,
          pid: process.pid,
          canStop: Boolean(lifecycle.stop),
          initializing: Boolean(lifecycle.initializing),
          scanProgress: workspace.progress?.() ?? null,
          repositoryName: active.repositoryName ?? null,
          root: active.root ?? null,
          apiVersion: 2,
          scannerVersion: SCANNER_VERSION,
          potetoProfileVersion: 1,
          agentAnalysisSchemaVersion: 1,
          designSchemaVersion: 1,
          workspaceBase: workspace.workspaceBase,
          cliPort: request.socket.localPort,
          cliPath: path.join(project, 'src', 'cli.js'),
          viewerUrl: 'http://' + host,
          repositoryId: active.repositoryId ?? null,
          snapshotRevision: active.snapshotRevision ?? null,
          inventoryRevision: active.inventoryRevision ?? null,
          stateRevision: active.stateRevision ?? null,
          scannedAt: active.scannedAt ?? null,
          samplePath: path.join(project, 'examples', 'checkout', 'subject'),
        });
      }
      if (lifecycle.error) initialError = lifecycle.error;
      if (url.pathname === '/api/stop' && request.method === 'POST') {
        const data = await body(request);
        if (!lifecycle.stop || !workspace.ownsServerLock?.(data.token))
          return send(403, { error: 'Stopping a viewer requires its local workspace lock.' });
        const drained = queue;
        response.once('finish', () => lifecycle.stop(drained));
        return send(200, { status: 'stopping', pid: process.pid });
      }
      if (lifecycle.initializing && url.pathname.startsWith('/api/')) {
        const saved = workspace.openingSnapshot?.();
        if (saved && request.method === 'GET' && url.pathname === '/api/browser-state' &&
            request.headers['x-cthru-viewer'] === '1') {
          return send(200, {...compactBrowserState({snapshot:saved}), initializing:true});
        }
        if (request.method === 'GET' && ['/api/meta', '/api/browser-state'].includes(url.pathname))
          return send(200, { snapshot: null, initializing: true, scanProgress: workspace.progress?.() ?? { phase: 'inventory' } });
        return send(503, { error: 'Opening repository. Wait for the initial scan to finish.', code: 'SCAN_IN_PROGRESS' });
      }
      if (url.pathname === '/api/meta' && request.method === 'GET')
        return send(200, { ...workspace.metadata(), changeReviewVersion:1, initialError });
      if (url.pathname === '/api/state' && request.method === 'GET')
        return send(200, { ...workspace.state(), analysisCapabilities, initialError });
      if (url.pathname === '/api/browser-state' && request.method === 'GET')
        return send(
          200,
          compactBrowserState({
            ...workspace.state({ summary: true }),
            analysisCapabilities,
            initialError,
          })
        );
      if (url.pathname === '/api/example' && request.method === 'GET')
        return send(200, { raw: await readFile(example, 'utf8') });
      if (url.pathname.startsWith('/api/') && request.method === 'POST') {
        const data = await body(request);
        const operation = async () => {
          const result = (value) =>
            data.compactResponse
              ? workspace.metadata()
              : data.browser
                ? compactBrowserState(workspace.state({ summary: true }))
                : value;
          if (url.pathname === '/api/open') {
            // Validate untrusted design data before doing any repository work.
            const design = data.design === undefined ? null : validateDesign(data.design);
            const opened = await workspace.scan(
              data.path,
              data.scanSettings,
              false,
              design ? async candidate => {
                const catalog = await buildDesignCatalog(candidate, { statements: true });
                const report = designAction(design, catalog, null, '', {
                  confirmRepository: data.confirmRepository === true,
                });
                if (!report.reconciliation.compatible)
                  throw designCheckoutError(report.reconciliation);
              } : null,
              data.reviewBudget === true
            );
            initialError = '';
            lifecycle.error = '';
            return result(opened);
          }
          if (url.pathname === '/api/repair') {
            const repaired = await workspace.repair(data.path, data.scanSettings);
            initialError = '';
            lifecycle.error = '';
            return result(repaired);
          }
          if (url.pathname === '/api/updates') {
            await workspace.reloadRules();
            const next = workspace.state({ summary: data.browser });
            const responseState = data.browser ? compactBrowserState(next) : next;
            const { snapshot: responseSnapshot, ...updates } = responseState;
            const snapshot = next.snapshot;
            if (snapshot && next.repositoryId === data.repositoryId && snapshot.revision === data.revision &&
                (!data.inventoryRevision || data.inventoryRevision === snapshot.inventoryRevision) &&
                (!data.scannedAt || data.scannedAt === snapshot.scannedAt))
              return { ...updates, snapshotRevision: snapshot.revision, initialError };
            return { ...responseState, initialError };
          }
          workspace.guard(data);
          switch (url.pathname) {
            case '/api/review-action':
              return workspace.reviewAction(data);
            case '/api/diagram-repository':
            case '/api/diagram-verify': {
              if (!data.revision || !data.inventoryRevision || !data.stateRevision)
                throw new Error('Reload analysis to get the current diagram workspace.');
              const state = workspace.state({summary:true});
              if (url.pathname === '/api/diagram-repository') return diagramRepository(state);
              const {verifyDiagram} = await import('./diagram-review.js');
              await workspace.assertAnalysisInputsCurrent();
              const report = await verifyDiagram(data.design, state, {confirmRepository:data.confirmRepository});
              workspace.guard(data);
              return report;
            }
            case '/api/diagram': {
              if (!data.revision || !data.inventoryRevision || !data.stateRevision)
                throw new Error('Reload the repository before opening a diagram.');
              if (data.kind === 'sequence') return { workflows:workspace.diagramWorkflows() };
              const { sourceDiagrams } = await import('./source-diagrams.js');
              const result = await sourceDiagrams(workspace.state({summary:true}).snapshot, data);
              workspace.guard(data);
              return result;
            }
            case '/api/change-review': {
              let design;
              if (data.design)
                design = designAction(data.design, await designCatalog(data), null, '',
                  { confirmRepository: data.confirmRepository === true });
              return workspace.changeReview(data,design);
            }
            case '/api/design-catalog': {
              if (data.checkOnly) {
                if (!data.inventoryRevision || !data.stateRevision)
                  throw new Error('Checking a cached catalog requires inventory and workspace revisions.');
                return { unchanged: true };
              }
              const catalog = await designCatalog(data, data.statements === true);
              const scoped = sliceDesignCatalog(catalog, data.scope);
              // The editor receives evidence with its verification report.
              // Panning or searching for endpoints only needs structural data.
              return data.browser && data.scope ? { ...scoped, executions: undefined } : scoped;
            }
            case '/api/design-evidence': {
              if (!data.stateRevision || !data.revision || !Array.isArray(data.executionIds))
                throw new Error('Evidence search requires the verified snapshot, state and execution IDs.');
              const ids = new Set(data.executionIds);
              const catalog = await designCatalog(data, true);
              const runs = catalog.executions.filter(run => ids.has(run.id));
              if (runs.length !== ids.size) throw new Error('Evidence changed. Verify the design again.');
              return executionPage(runs, data.query, data.offset);
            }
            case '/api/design-report':
            case '/api/design-prompt': {
              return designAction(data.design, await designCatalog(data),
                url.pathname === '/api/design-prompt' ? data.purpose || 'implementation' : null,
                data.filename,
                { confirmRepository: data.confirmRepository === true, browser: data.browser === true,
                  viewer: { cliPath:path.join(project,'src','cli.js'), root:workspace.metadata().root } });
            }
            case '/api/browser-edges': {
              if (!data.stateRevision || !data.inventoryRevision || !data.scannedAt)
                throw new Error('Reload the map before opening dependencies.');
              const { snapshot } = compactBrowserState(workspace.state({summary:true}));
              return packEdges(snapshot.files, snapshot.edges);
            }
            case '/api/browser-detail':
              return browserDetail(workspace.state(), {
                kind: data.kind,
                id: data.id,
                revision: data.revision,
              });
            case '/api/declaration-files': {
              const query = String(data.query ?? '').trim().toLowerCase();
              if (!query || query.length > 1000) throw new Error('Enter up to 1,000 characters.');
              // Indexes refer to the pinned inventory, never a new scan.
              const {snapshot} = workspace.state({summary:true});
              return {inventoryRevision:snapshot.inventoryRevision,
                indexes:snapshot.files.flatMap((file,index) => file.symbols?.some(symbol =>
                  (symbol.qualifiedName || symbol.name).toLowerCase().includes(query)) ? [index] : [])};
            }
            case '/api/refresh': {
              const refreshed = await workspace.refresh();
              initialError = '';
              lifecycle.error = '';
              return result(refreshed);
            }
            case '/api/source':
              return data.page === true
                ? workspace.sourcePage(
                    data.fileId,
                    data.startLine ?? 1,
                    data.endLine ?? 80,
                    data.startByte ?? 0
                  )
                : workspace.source(data.fileId, data.startLine ?? 1, data.endLine ?? 80);
            case '/api/search':
              return workspace.search(
                data.fileId,
                data.literal,
                data.startLine ?? 1,
                data.endLine ?? 200
              );
            case '/api/preview':
              return data.compactResponse
                ? pageRuleEvaluation(workspace.preview(data.raw, data.name), data)
                : workspace.preview(data.raw, data.name);
            case '/api/poteto-delivery':
              return deliveryPreview(workspace.state(), data);
            case '/api/poteto-adoption-preview': {
              const state = workspace.state();
              if (state.ruleErrors.length) throw new Error('Refresh or repair invalid rules before preparing project adoption.');
              const context = { root:state.snapshot.root, snapshot:state.snapshot, project:state.potetoProject?.profile,
                rules:state.rules.filter(entry => entry.source === 'project'),
                localRules:state.rules.filter(entry => entry.source !== 'project') };
              const plan = await buildAdoptionPlan(context,{promote:data.ruleId ? [data.ruleId] : []});
              await confirmPotetoRevision(context);
              return {patch:plan.patch,profile:plan.profile,warnings:plan.warnings,investigationPrompt:plan.investigationPrompt,
                files:plan.files.map(({path,kind}) => ({path,kind}))};
            }
            case '/api/poteto-maintenance':
              return projectMaintenance(workspace.state(), data);
            case '/api/poteto-rule-patch':
              return projectRulePatch(workspace.state(), data);
            case '/api/rules':
              return result(
                await workspace.saveRule(data.raw, data.name, data.previousRaw, data.stateRevision)
              );
            case '/api/rule-archive-preview': {
              const { patch: _patch, ...preview } = workspace.previewRuleArchive(data.ruleId);
              return preview;
            }
            case '/api/rule-archive': {
              if (data.action === 'prepare-project-patch') {
                // Re-read project rules at the moment the user downloads the
                // patch. A preview is impact information, not authorization to
                // act on content that may since have changed on disk.
                await workspace.reloadRules();
                workspace.guard(data);
                const current = workspace.previewRuleArchive(data.ruleId);
                if (current.source !== 'project' || current.action !== 'prepare-project-patch')
                  throw new Error('This rule no longer belongs to the mapped project. Preview retirement again.');
                if (current.stateRevision !== data.stateRevision ||
                    current.fileFingerprint !== data.fileFingerprint)
                  throw new Error('The project rule changed. Preview retirement again.');
                return { patch: current.patch, ruleId: current.ruleId,
                  stateRevision: current.stateRevision, fileFingerprint: current.fileFingerprint };
              }
              return result(await workspace.archiveRule(data));
            }
            case '/api/context':
              return workspace.context(data.selection);
            case '/api/scan-preview':
              return previewScanSettings(workspace.state().snapshot,data.scanSettings);
            case '/api/search-area': {
              const page = await searchArea(workspace.state(),data);
              workspace.guard(data);
              return page;
            }
            case '/api/analysis-transfer':
              return portableAnalysis(workspace.state());
            case '/api/reattach':
              return result(await workspace.submitAnalysis(await reattachUpdate(workspace.state(), data.document)));
            case '/api/query':
              return workspace.query(data);
            case '/api/analysis':
              return result(await workspace.submitAnalysis(data.update));
            case '/api/verification-import':
              return workspace.importVerification(data.record);
            case '/api/verifications':
              return workspace.listVerifications(data);
            case '/api/explain':
              return workspace.explain(data.selection, data.force);
            default:
              throw new Error('Unknown workspace operation.');
          }
        };
        const readOnly = canReadConcurrently(url.pathname, data);
        const execute = async () => {
          const value = await operation();
          // A refresh can publish while a read is using the prior immutable
          // state. Return that result only if its requested revision is still
          // active; live-source reads retain their own content-hash check too.
          if (readOnly) workspace.guard(data);
          return value;
        };
        const pending = readOnly ? Promise.resolve().then(execute) : queue.then(execute);
        if (!readOnly) queue = pending.catch(() => {});
        return send(200, await pending);
      }
      if (request.method !== 'GET') return send(405, { error: 'Method unavailable.' });
      let filename;
      if (url.pathname === '/') filename = path.join(project, 'src/web/index.html');
      else if (/^\/(app\.(js|css)|fonts\/[\w.-]+\.woff2)$/.test(url.pathname))
        filename = path.join(project, 'dist', url.pathname.slice(1));
      else if (/^\/icons\/[a-z0-9-]+\.svg$/.test(url.pathname))
        filename = path.join(iconDirectory, path.basename(url.pathname));
      else if (url.pathname === '/favicon.svg') filename = path.join(project, 'src/web/favicon.svg');
      else return send(404, { error: 'File not found.' });
      const bytes = await readFile(filename);
      response.writeHead(200, {
        'Content-Type': types[path.extname(filename)],
        'Cache-Control': 'no-cache',
      });
      response.end(bytes);
    } catch (error) {
      send(error.status ?? (error.code === 'ENOENT' ? 404 : 400), {
        error: error.message,
        ...(error.code ? { code: error.code } : {}),
        ...(error.details?.length ? { details: error.details } : {}),
      });
    }
  });
  return server;
}

export async function startViewer(subject, settings, onListening = console.log) {
  const workspace = createWorkspace();
  const releaseLock = await workspace.acquireServerLock(subject);
  let ready = Promise.resolve();
  let stopping;
  const lifecycle = {
    initializing: true,
    error: '',
    stop(drained = Promise.resolve()) {
      if (!stopping) {
        const closed = new Promise(resolve => server.close(resolve));
        stopping = Promise.all([ready, drained, closed]).finally(releaseLock);
      }
      return stopping;
    },
  };
  const server = createApp(workspace, '', lifecycle);
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(Number(process.env.CTHRU_PORT || 4317), '127.0.0.1', resolve);
    });
  } catch (error) {
    await releaseLock();
    throw error;
  }
  const stop = () => lifecycle.stop();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  server.once('close', () => {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  });
  onListening('Cthru is running at http://127.0.0.1:' + server.address().port);
  ready = workspace.initialize(subject, settings).catch(error => {
    lifecycle.error = error.message;
    console.error('Initial scan:', error.message);
  }).finally(() => { lifecycle.initializing = false; });
  await ready;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    await startViewer(process.argv[2], process.env.CTHRU_INITIAL_SCAN_SETTINGS
      ? JSON.parse(process.env.CTHRU_INITIAL_SCAN_SETTINGS) : undefined);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
