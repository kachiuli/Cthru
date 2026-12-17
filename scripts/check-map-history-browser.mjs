import { pointerClick, requireChrome, waitFor } from './browser-harness.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

import { createApp } from '../src/server/http.js';
import { createWorkspace } from '../src/server/workspace.js';

const chromePath = await requireChrome();
const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'cthru-browser-navigation-'));
const subjectRoot = path.join(temporaryRoot, 'subject');
const sourceRoot = path.join(subjectRoot, 'src');
const emptyRoot = path.join(temporaryRoot, 'empty-subject');
await mkdir(sourceRoot, { recursive: true });
await mkdir(emptyRoot, { recursive: true });
await writeFile(
  path.join(subjectRoot, 'package.json'),
  JSON.stringify({ name: 'cthru-browser-navigation-fixture', private: true, type: 'module' }),
);
await writeFile(
  path.join(sourceRoot, 'app.ts'),
  [
    "import { helper } from './helper.js';",
    "import { createHash } from 'node:crypto';",
    ...Array.from({ length: 40 }, (_, index) => `import 'dependency-${String(index).padStart(2, '0')}';`),
    'export class Service {',
    '  run(value: string) { return helper(createHash("sha1").update(value).digest("hex")); }',
    '}',
    'export function start(value: string) { return new Service().run(value); }',
    "import 'dependency-40';",
    "import 'dependency-41';",
    ...Array.from({ length: 38 }, (_, i) => 'export function earlier' + i + '() {}'),
  ].join('\n'),
);
await writeFile(
  path.join(sourceRoot, 'helper.ts'),
  'export function helper(value: string) { return value; }\n',
);
await writeFile(
  path.join(emptyRoot, 'package.json'),
  JSON.stringify({ name: 'cthru-empty-browser-fixture', private: true }),
);

const workspace = createWorkspace(path.join(temporaryRoot, 'analysis'));
await createWorkspace(path.join(temporaryRoot, 'analysis')).scan(emptyRoot, {budgetMiB:85,scope:['checkout/**']});
const server = createApp(workspace);
server.listen(0, '127.0.0.1');
await once(server, 'listening');

const profileRoot = path.join(temporaryRoot, 'chrome');
const chrome = spawn(
  chromePath,
  [
    '--headless=new',
    '--disable-gpu',
    '--disable-extensions',
    '--disable-background-networking',
    '--no-first-run',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileRoot}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);
const chromeExit = once(chrome, 'exit').catch(() => {});
let socket;

try {
  const debugPort = await waitFor(
    async () => Number((await readFile(path.join(profileRoot, 'DevToolsActivePort'), 'utf8')).split('\n')[0]),
    'Chrome DevTools',
  );
  const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });

  let requestId = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Page.javascriptDialogOpening') {
      // The isolated fixture reloads with its other checkout's recoverable draft.
      send('Page.handleJavaScriptDialog', { accept: message.params.type === 'beforeunload' }).catch(() => {});
    }
    const resolve = pending.get(message.id);
    if (resolve) {
      pending.delete(message.id);
      resolve(message);
    }
  };
  socket.onclose = () => {
    for (const resolve of pending.values()) resolve({ error: { message: 'Chrome disconnected.' } });
    pending.clear();
  };
  async function send(method, params = {}) {
    const id = ++requestId;
    const reply = new Promise((resolve) => pending.set(id, resolve));
    socket.send(JSON.stringify({ id, method, params }));
    const message = await reply;
    if (message.error) throw new Error(message.error.message);
    return message.result;
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails)
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  const realClick = pointerClick(send, evaluate);
  const mapState = () =>
    evaluate('Object.fromEntries(new URLSearchParams(location.hash.slice(1)))');
  const camera = () =>
    evaluate('document.querySelector("#map-window .graph-stage").style.transform');

  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 940,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send('Page.navigate', {
    url: `http://127.0.0.1:${server.address().port}`,
  });
  async function key(key, modifiers = 0) {
    const code = { Enter: 13, Tab: 9, Escape: 27, ArrowDown: 40 }[key] ?? key.charCodeAt(0);
    for (const type of ['keyDown', 'keyUp'])
      await send('Input.dispatchKeyEvent', { type, key, modifiers, windowsVirtualKeyCode: code,
        text: type === 'keyDown' && key === 'Enter' ? '\r' : '' });
    await pause(40);
  }
  const focused = selector => evaluate(`document.activeElement.matches(${JSON.stringify(selector)})`);
  const enter = async selector => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await key('Enter');
  };
  async function checkControls(screen) {
    const { nodes } = await send('Accessibility.getFullAXTree');
    const controls = new Set(['button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio']);
    const unnamed = nodes.filter(node => !node.ignored && controls.has(node.role?.value) && !node.name?.value);
    assert.deepEqual(unnamed.map(node => node.backendDOMNodeId), [], screen + ' has unnamed controls');
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), screen + ' overflows the page');
  }
  await waitFor(() => evaluate('!!document.querySelector(".welcome")'), 'first visit');
  await checkControls('Welcome');
  assert.equal(await evaluate('document.querySelectorAll(".welcome [data-action=begin-task]").length'), 3);
  await send('Page.bringToFront');
  await key('Tab');
  assert.ok(await focused('.skip-content'), 'First Tab offers a route past navigation');
  await key('Enter');
  assert.ok(await focused('main h1'));
  await key('Tab');
  assert.ok(await focused('.page-actions [data-action=open]'));
  await key('Enter');
  assert.ok(await focused('#open-form input[name=path]'));
  await send('Input.insertText', { text: subjectRoot });
  await key('Enter');
  try {
    await waitFor(
      () => evaluate('!!document.querySelector(".arch-node.can-open")'),
      'an expandable architecture node',
    );
  } catch (error) {
    const diagnostic = await evaluate(`({ text:document.body.innerText.slice(0,1200), html:document.querySelector('#app')?.innerHTML.slice(0,1200) })`);
    throw new Error(error.message + '\nBrowser state: ' + JSON.stringify(diagnostic));
  }

  assert.equal(await evaluate(`!!document.querySelector('.start-here [data-action="start-trace"]')`), true);
  const resize = (width, height) => send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false,
  });
  await resize(640,400);
  await checkControls('Narrow overview');
  assert.ok(await evaluate(`document.querySelector('.graph-viewport').dispatchEvent(
    new KeyboardEvent('keydown', { ctrlKey:true, key:'+', cancelable:true, bubbles:true }))`), 'Preserve browser zoom shortcuts');
  assert.ok(await evaluate(`document.querySelector('.graph-viewport').dispatchEvent(
    new WheelEvent('wheel', { ctrlKey:true, cancelable:true, bubbles:true }))`), 'Preserve pinch zoom');
  await enter('[data-action=first-task]');
  await key('Escape');
  assert.ok(await focused('[data-action=first-task]'), 'Return to the opener');
  await enter('.mobile-menu');
  assert.ok(await focused('.nav-close'));
  await key('Tab', 8);
  assert.ok(await focused('.side-bottom button'), 'Backwards Tab stays in the navigation drawer');
  await key('Escape');
  assert.ok(await focused('.mobile-menu'));
  await resize(390,844);
  await waitFor(() => evaluate(`Array.from(document.querySelectorAll('.arch-node')).some(el => {
    const r=el.getBoundingClientRect();return r.top>=0 && r.bottom<innerHeight && r.left>=0 && r.right<innerWidth;
  })`), 'visible architecture node on a phone');
  await resize(1440,940);
  await evaluate('document.querySelector("[data-action=search]").click()');
  assert.equal(await evaluate(`document.querySelectorAll('[data-search-kind]').length >= 6`), true);
  await evaluate('document.querySelector("dialog [data-action=close]").click()');
  await evaluate('document.querySelector(".start-here [data-action=review-change]").click()');
  await waitFor(() => evaluate(`!!document.querySelector('.change-review [data-mark]')`), 'change review');
  await evaluate(`document.querySelector('.change-review [data-mark]').click()`);
  await waitFor(
    () => evaluate(`document.querySelector('.change-review')?.textContent.includes('Compared with the scan marked reviewed')`),
    'saved comparison baseline',
  );
  await evaluate(`(() => {const form = document.querySelector('[data-ask]');form.elements.question.value='Check the helper operation';form.requestSubmit()})()`);
  await waitFor(() => evaluate('!!document.querySelector("[data-copy-request]")'), 'saved question');
  assert.ok((await mapState()).request, 'Saved investigation is linkable');
  await send('Page.reload');
  await waitFor(() => evaluate('!!document.querySelector(".arch-node")'), 'reloaded map');
  await waitFor(() => evaluate('!!document.querySelector("dialog[open] [data-copy-request]")'), 'reopened investigation link');
  await evaluate('document.querySelector("dialog [data-action=close]").click()');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.connections .edge-row-actions button'),
      button => button.textContent.trim()).slice(0,4)`),
    ['Inspect', 'Trace', 'Review', 'Design'],
  );
  await evaluate(`document.querySelector('.connections [data-action="review-change"]').click()`);
  await waitFor(
    () => evaluate(`document.querySelector('.change-review h3')?.textContent === 'Selected connection'`),
    'individual connection change review',
  );
  assert.equal(
    await evaluate(`document.querySelector('.change-review')?.textContent.includes('Source dependencies')`),
    true,
  );
  await evaluate('document.querySelector("dialog [data-action=close]").click()');

  const nodeId = await evaluate('document.querySelector(".arch-node.can-open").dataset.nodeId');
  const nodeSelector = `.arch-node[data-node-id="${nodeId}"]`;
  const initial = await mapState();
  await evaluate(`document.querySelector(${JSON.stringify(`${nodeSelector} .node-details`)}).click()`);
  await waitFor(async () => (await mapState()).selection === nodeId, 'node selection');
  await evaluate(
    'document.querySelector("#map-window .graph-viewport").dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,key:"+"}))',
  );
  await evaluate(
    'document.querySelector("#map-window .graph-viewport").dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,key:"ArrowLeft"}))',
  );
  const parentCamera = await camera();

  await evaluate(`document.querySelector(${JSON.stringify(`${nodeSelector} .node-select`)}).click()`);
  await waitFor(async () => (await mapState()).focus === nodeId, 'node drill-down');
  await evaluate(
    'document.querySelector("#map-window .graph-viewport").dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,key:"+"}))',
  );
  const childCamera = await camera();
  assert.notEqual(childCamera, parentCamera);

  await evaluate('document.querySelector("button[data-action=map-back]").click()');
  await waitFor(
    async () => {
      const state = await mapState();
      return state.focus === initial.focus &&
        state.selection === nodeId &&
        (await camera()) === parentCamera;
    },
    'Back to restore focus, selection, and camera',
  );
  await evaluate('history.forward()');
  await waitFor(
    async () => {
      const state = await mapState();
      return state.focus === nodeId && (await camera()) === childCamera;
    },
    'Forward to restore focus and camera',
  );

  await evaluate('document.querySelector("[data-action=toggle-external]").click()');
  await waitFor(
    () => evaluate('!!document.querySelector("[data-action=inspect-omitted]")'),
    'omitted-node control',
  );
  await evaluate('document.querySelector("[data-action=inspect-omitted]").click()');
  await waitFor(
    () => evaluate('!!document.querySelector("#omitted-results .record")'),
    'omitted-node records',
  );
  assert.equal(
    await evaluate('document.querySelectorAll("#omitted-results .record:not(button)").length'),
    0,
  );
  const externalRow = '#omitted-results button[data-kind=external][data-action=inspect-graph]';
  await evaluate(`(() => {const filter=document.querySelector("#omitted-filter");
    filter.value="external";filter.dispatchEvent(new Event("input",{bubbles:true}))})()`);
  assert.ok(await evaluate(`!!document.querySelector(${JSON.stringify(externalRow)})`),
    await evaluate('document.querySelector("#omitted-results").textContent.slice(0,220)'));
  const externalName = await evaluate(`document.querySelector(${JSON.stringify(externalRow)}).querySelector('strong').textContent`);
  await evaluate(`document.querySelector(${JSON.stringify(externalRow)}).click()`);
  await waitFor(
    () => evaluate(`!document.querySelector('dialog[open]') &&
      document.querySelector('.inspector-body h2')?.textContent === ${JSON.stringify(externalName)} &&
      document.querySelector('.inspector-body').textContent.includes('Source dependency')`),
    'hidden dependency and its source in the inspector',
  );
  assert.equal((await mapState()).focus, nodeId);

  assert.equal(await evaluate(`fetch('/api/browser-state').then(response => response.json()).then(state =>
    state.snapshot.files.every(file => file.symbols.length === 0))`), true);
  await evaluate('document.querySelector("[data-action=search]").click()');
  console.log('Search · A delayed declaration query cannot activate the previous file');
  await realClick('[data-search-kind=file]');
  await waitFor(() => evaluate('!!document.querySelector("#search-results [data-kind=file]")'), 'file matches');
  await evaluate(`(() => {
    const send = window.fetch;
    window.fetch = async (...args) => {
      if (args[0] === '/api/query') {
        window.fetch = send;
        await new Promise(resolve => { window.releaseSearch = resolve; });
      }
      return send(...args);
    };
    document.querySelector('#search-query').value = 'start';
  })()`);
  await realClick('[data-search-kind=symbol]');
  await evaluate('document.querySelector("#search-query").focus()');
  await key('ArrowDown');
  assert.equal(await evaluate('document.querySelectorAll("#search-results .record").length'), 0);
  assert.ok(await focused('#search-query'));
  await evaluate('window.releaseSearch()');
  await waitFor(() => focused('#search-results [data-kind=symbol]'), 'the requested declaration gets focus');
  await evaluate(`(() => { const input = document.querySelector('#search-query'); input.focus(); input.value = 'start';
    input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'start'})); })()`);
  await waitFor(
    () => evaluate(`!!document.querySelector('#search-results [data-kind=symbol]')`),
    'server-backed declaration search',
  );
  await key('ArrowDown');
  assert.ok(await focused('#search-results [data-kind=symbol]'));
  await key('Enter');
  try {
    await waitFor(
      () => evaluate(`location.hash.includes('selection=symbol') &&
        document.querySelector('.inspector-body')?.textContent.includes('value: string')`),
      'searched declaration detail',
    );
  } catch (error) {
    const state = await evaluate(`({hash:location.hash, inspector:document.querySelector('.inspector-body')?.innerText,
      dialog:document.querySelector('dialog')?.innerText})`);
    throw new Error(error.message + '\nDeclaration state: ' + JSON.stringify(state));
  }

  await waitFor(() => focused('.inspector h2'), 'focus the selected declaration after closing search');
  const sourceButton = await evaluate(`!!document.querySelector('.inspector-body [data-action=source]')`);
  assert.equal(await evaluate(`[...document.querySelectorAll('.arch-node')].some(el =>
    el.dataset.nodeId === new URLSearchParams(location.hash.slice(1)).get('selection'))`), true,
    'a selected function beyond the diagram limit is drawn');
  assert.equal(sourceButton, true);
  await evaluate(`document.querySelector('.inspector-body [data-action=source]').click()`);
  await waitFor(() => evaluate(`!!document.querySelector('.source-search input')`), 'source search');
  await evaluate(`(() => { const input=document.querySelector('.source-search input'); input.value='value';
    input.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})); })()`);
  await waitFor(
    () => evaluate(`document.querySelector('.source-search-results')?.textContent.includes('matching line')`),
    'in-file source result',
  );
  assert.equal(await evaluate(`!!document.querySelector('[data-copy-source]')`), true);
  await evaluate('document.querySelector(".source-search-results button").click()');
  await waitFor(() => evaluate('!!document.querySelector(".source-code [aria-current=line]")'), 'source hit');
  assert.equal(await evaluate('document.querySelector(".source-search input").value'), 'value');
  assert.match(await evaluate('document.querySelector(".source-head a").href'), /:44$/);
  await evaluate(`(() => { const input = document.querySelector('.source-search input');
    input.value = ''; input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  assert.equal(await evaluate('document.querySelectorAll(".dialog-actions [data-action=source]").length'), 2);
  assert.match(await evaluate('document.querySelector(".source-head a").href'), /:46$/);
  await evaluate('document.querySelector("dialog [data-action=close]").click()');

  await evaluate(`document.querySelector('.workspace-menu summary').click(); document.querySelector('[data-action=scan-settings]').click()`);
  assert.equal(await evaluate(`!!document.querySelector('#scan-settings-form [name=scope]')`), true);
  assert.equal(await evaluate(`document.querySelector('#scan-settings-form [name=maxFiles]').value`), '10000');
  assert.equal(await evaluate(`document.querySelector('#scan-settings-form [name=maxFiles]').max`), '100000');
  await waitFor(() => evaluate(`document.querySelector('#scan-settings-form [role=status]').textContent
    .includes('Inventory limit ' + (10000).toLocaleString() + ' files')`),
    'independent inventory-limit preview');
  const knownCandidates = workspace.state().snapshot.coverage.inventoryCandidates;
  assert.match(await evaluate(`document.querySelector('#scan-settings-form [role=status]').textContent`),
    new RegExp(`${knownCandidates.toLocaleString()} of ${knownCandidates.toLocaleString()} known candidates retained`));
  await evaluate(`(() => {const input=document.querySelector('#scan-settings-form [name=maxFiles]');
    input.value='1';input.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await waitFor(() => evaluate(`/inventory limit 1 file[.]/i.test(document.querySelector('#scan-settings-form [role=status]').textContent)`),
    'lower inventory-limit preview');
  const preview = await evaluate(`document.querySelector('#scan-settings-form [role=status]').textContent`);
  assert.match(preview, /Parsing budget 30 MiB/);
  assert.match(preview, new RegExp(`1 of ${knownCandidates.toLocaleString()} known candidates retained`));
  assert.match(preview, new RegExp(`${(knownCandidates - 1).toLocaleString()} omitted by the file limit`));
  await evaluate(`(() => {const f=document.querySelector("#scan-settings-form");
    f.elements.maxFiles.value="12000";f.elements.scope.value="{src,other}/**";f.requestSubmit()})()`);
  await waitFor(() => evaluate('!document.querySelector("dialog[open]")'), 'scope update');
  assert.deepEqual(workspace.state().snapshot.scanSettings.scope,['{src,other}/**']);
  assert.equal(workspace.state().snapshot.scanSettings.maxFiles,12000);
  assert.equal(workspace.state().snapshot.coverage.parsedFiles,2);

  await writeFile(path.join(sourceRoot,'later.js'), 'export const later = true;');
  await workspace.refresh();
  const agentScan = workspace.state().snapshot.scannedAt;
  await evaluate('document.querySelector("[data-action=rescan]").click()');
  await waitFor(() => workspace.state().snapshot.scannedAt !== agentScan &&
    evaluate('document.querySelector("#notice").textContent.includes("rescanned")'), 'a coherent rescan after an agent inventory change');
  assert.equal(workspace.state().snapshot.coverage.parsedFiles, 3);
  // A synthetic run larger than one page exercises the transition from the
  // map's compact history to the recorded cases in the Verification lens.
  const current = workspace.state();
  const fileId = current.snapshot.files.find(file => file.path === 'src/app.ts').id;
  await workspace.importVerification({
    schemaVersion: 1, id: 'verification:large-browser-fixture', command: 'synthetic browser fixture',
    repositoryId: current.repositoryId, stateRevision: current.stateRevision,
    snapshotRevision: current.snapshot.revision, scope: { nodeId: 'repository' }, status: 'passed',
    testCases: Array.from({ length: 41 }, (_, index) => ({
      id: 'case:example-' + index, title: 'Example ' + String(index).padStart(2, '0'), status: 'passed', fileId,
    })),
  });
  await send('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port + '/?cases=1' });
  await waitFor(() => evaluate('location.search === "?cases=1" && !!document.querySelector(".arch-node")'), 'compact map');
  await realClick('[data-action=page][data-id="Verification"]');
  await waitFor(() => evaluate('document.querySelector(".poteto-named-cases")?.textContent.includes("Example 00")'),
    'recent case details on opening Verification');
  await realClick('[data-kind^="cases-"][data-id="1"]');
  assert.match(await evaluate('document.querySelector(".poteto-named-cases").textContent'), /Example 40/);

  // The filter stays in this tab. Back restores the actual investigation.
  await realClick('[data-action=page][data-id="Static analysis"]');
  await realClick('#lens-search');
  await send('Input.insertText', {text:'dependency-'});
  await realClick('[data-action=lens-page][data-kind=edges][data-id="1"]');
  await realClick('[data-lens-list=edges] [data-action=locate]');
  await waitFor(() => evaluate('!!document.querySelector(".graph-stage")'), 'inspect a filtered import');
  assert.ok(!await evaluate('new URLSearchParams(location.hash.slice(1)).has("filter")'));
  await evaluate('history.back()');
  await waitFor(() => evaluate('document.querySelector("#lens-search")?.value === "dependency-"'),
    'Back to the filtered second page');
  assert.match(await evaluate('document.querySelector("[data-lens-list=edges]").textContent'), /41–42 of 42/);
  console.log('Static analysis · Back restores the filtered second page without sharing the query');

  const staleUrl = new URLSearchParams({repository: workspace.state().repositoryId,
    selection: 'symbol:removed', focus: workspace.state().snapshot.files.find(f=>f.path==='src/app.ts').id});
  await send('Page.navigate', {url: `http://127.0.0.1:${server.address().port}/#${staleUrl}`});
  await waitFor(() => evaluate('!!document.querySelector("[data-action=retry-link]") && !!document.querySelector(".arch-node")'),
    'a stale symbol link keeps a usable map and recovery actions');

  await evaluate('document.querySelector("[data-action=open]").click()');
  await waitFor(() => evaluate('!!document.querySelector("#open-form")'), 'open repository form');
  assert.equal(await evaluate(`document.querySelector('#open-form [name=maxFiles]').value`), '10000');
  assert.equal(await evaluate(`document.querySelector('#open-form [name=maxFiles]').max`), '100000');
  await evaluate(`(() => { const form=document.querySelector('#open-form');
    form.elements.path.value=${JSON.stringify(emptyRoot)}; form.requestSubmit(); })()`);
  await waitFor(
    () => evaluate(`!!document.querySelector('.start-here.empty-project [data-action="start-design"]')`),
    'empty repository start actions',
  );
  assert.deepEqual(workspace.state().snapshot.scanSettings,{budgetMiB:85,maxFiles:10000,scope:['checkout/**']});
  await evaluate(`document.querySelector('.start-here [data-action="start-design"]').click()`);
  await waitFor(
    () => evaluate(`!!document.querySelector('form[data-design-form="new-module"]')`),
    'first proposed boundary form',
  );
  await evaluate(`(() => { const form=document.querySelector('form[data-design-form="new-module"]');
    form.elements.name.value='Application boundary';
    form.elements.path.value='src/application';
    form.elements.responsibility.value='Own the first user-facing behavior.';
    form.requestSubmit(); })()`);
  await waitFor(
    () => evaluate(`document.querySelector('.design-node.proposed')?.textContent.includes('Application boundary')`),
    'first proposed boundary',
  );
  await evaluate(`(() => { const form=document.querySelector('form[data-design-form="intent"]');
    form.elements.preserve.value='Keep the existing package entry point usable.';
    form.requestSubmit(); })()`);
  assert.equal(
    await evaluate(`document.querySelector('textarea[name="preserve"]')?.value`),
    'Keep the existing package entry point usable.',
  );
  await evaluate(`document.querySelector('[data-action=page][data-id="Architecture map"]').click()`);
  await waitFor(
    () => evaluate(`!!document.querySelector('.start-here.empty-project [data-action="new-rule"]')`),
    'empty repository rule action',
  );
  await evaluate(`document.querySelector('.start-here [data-action="new-rule"]').click()`);
  await waitFor(
    () => evaluate(`document.querySelector('.rule-editor .rule-starter')?.open`),
    'guided rule editor',
  );
  assert.ok(await evaluate(`document.querySelector('.rule-editor button[type=submit]').disabled`));
  await evaluate(`(() => {
    const form = document.querySelector('.rule-editor');
    form.elements.draftTitle.value = 'Keep receipts direct';
    form.elements.draftReason.value = 'Receipt retrieval must survive a service outage.';
    form.elements.draftRequirement.value = 'Checkout reads receipts directly.';
    form.elements.draftRequirement.dispatchEvent(new Event('input',{bubbles:true}));
    const confirm = window.confirm;
    try {
      window.confirm = () => false;
      form.querySelector('[data-action=close]').click();
    } finally { window.confirm = confirm; }
  })()`);
  assert.match(await evaluate(`document.querySelector('dialog[open] .rule-editor textarea[name=raw]').value`),
    /id: keep-receipts-direct/);
  await evaluate(`document.querySelector('[data-editor-action=preview]').click()`);
  await waitFor(() => evaluate(`document.querySelector('.rule-editor .editor-preview')?.textContent.includes('Draft scope')`),
    'empty repository rule preview');
  await evaluate(`(() => {
    const confirm = window.confirm;
    try {
      window.confirm = message => message.includes('No files are covered');
      document.querySelector('.rule-editor').requestSubmit();
    } finally { window.confirm = confirm; }
  })()`);
  await waitFor(
    () => evaluate(`!!document.querySelector('.rules-view [data-action="poteto-adoption-preview"]')`),
    'saved local rule and project setup action',
  );
  await evaluate(`document.querySelector('.rules-view [data-action="poteto-adoption-preview"]').click()`);
  await waitFor(
    () => evaluate(`document.querySelector('.poteto-adoption-preview')?.textContent.includes('Project patch')`),
    'Poteto adoption patch preview',
  );
  assert.equal(
    await evaluate(`(() => { const text=document.querySelector('.poteto-adoption-preview pre')?.textContent;
      return text.includes('.poteto/project.yaml') && text.includes('.poteto/rules/'); })()`),
    true,
  );
  assert.equal(await evaluate(`!!document.querySelector('.poteto-adoption-preview [data-download-adoption]')`), true);
  await evaluate('document.querySelector("dialog [data-action=close]").click()');

  // Use the bundled sample for the actual split-statement path into Design.
  await evaluate('document.querySelector("[data-action=open]").click()');
  await realClick('dialog [data-action=open-sample]');
  await waitFor(() => evaluate('!!document.querySelector(".checkout-switch[open]")'), 'protect the unsaved draft');
  await realClick('.checkout-switch [value=stay]');
  assert.equal(workspace.state().snapshot.root, emptyRoot);
  await realClick('dialog [data-action=open-sample]');
  await waitFor(() => evaluate('!!document.querySelector(".checkout-switch[open]")'), 'return to the draft choices');
  await realClick('.checkout-switch [value=recover]');
  await waitFor(() => evaluate('document.querySelector(".connections")?.textContent.includes("readReceipt")'), 'Checkout sample');
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  console.log('Checkout · Readable controls after resize and on first mobile load');
  const checkCheckoutTitle = async () => {
    await waitFor(() => evaluate(`Array.from(document.querySelectorAll('.arch-node strong')).some(el => {
      const box = el.getBoundingClientRect();
      const screen = document.querySelector('#map-window').getBoundingClientRect();
      const scale = Number(document.querySelector('.graph-stage').style.transform.match(/scale\\(([^)]+)/)?.[1]);
      return /checkout/i.test(el.textContent) && box.left >= screen.left - 1 && box.right <= screen.right + 1
        && parseFloat(getComputedStyle(el).fontSize)*scale >= 12;
    })`), 'a visible, legible Checkout label');
  };
  await resize(390,844);
  await checkCheckoutTitle();
  await evaluate('window.beforeReload=true');
  await send('Page.reload');
  await waitFor(() => evaluate('!window.beforeReload && !!document.querySelector(".graph-stage")'), 'mobile map');
  await checkCheckoutTitle();
  await resize(1440,940);
  const lens = name => click('[data-action=page][data-id="' + name + '"]');
  await lens('Diagrams');
  await waitFor(() => evaluate('!!document.querySelector(".diagram-component .diagram-edge")'), 'Checkout component diagram');
  await enter('.diagram-edge[aria-label$="from checkout to storage"]');
  assert.equal(await evaluate('document.querySelectorAll("#diagram-details .dg-cite").length'), 2,
    'the route keeps separate source links for order submission and receipt retrieval');
  await click('#diagram-details .dg-cite');
  await waitFor(() => evaluate('document.querySelector("dialog[open]")?.innerText.includes("submitOrder")'),
    'source of the first Checkout import');
  await click('dialog[open] [data-action=close]');
  // Exercise the JSON download and upload path in a fresh browser page.
  await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:temporaryRoot});
  await evaluate('window.showSaveFilePicker = undefined');
  const plan = name => realClick('[data-plan="' + name + '"]');
  const typeField = async (field, text) => {
    await evaluate(`document.querySelector('.dg-form [name=${field}]').select()`);
    await send('Input.insertText',{text});
  };
  await plan('reference');
  await waitFor(() => evaluate('!!document.querySelector(".dg-plan")'), 'portable diagram editor');
  await plan('intent');
  await typeField('name','Checkout proposal');
  await typeField('preserve','Keep receipt retrieval direct.');
  await realClick('.dg-form [type=submit]');
  await plan('node');
  await typeField('label','Order Service');
  await typeField('path','order-service');
  await realClick('.dg-form [type=submit]');
  await plan('undo');
  assert.equal(await evaluate(`!!document.querySelector('.diagram-item[aria-label="Order Service"]')`),false);
  await plan('redo');
  await enter('.diagram-edge[aria-label="submitOrder from checkout to storage"]');
  await plan('edit');
  await typeField('label','submitOrder only');
  await evaluate(`(() => {
    const select = document.querySelector('.dg-form select[name=target]');
    select.value = [...select.options].find(o => o.text === 'Order Service').value;
  })()`);
  await realClick('.dg-form [type=submit]');
  await plan('existing');
  assert.equal(await evaluate('document.querySelectorAll("#diagram-details .dg-cite").length'),1);
  assert.ok(await evaluate(`!!document.querySelector('.diagram-edge[aria-label="readReceipt from checkout to storage"]')`));
  await plan('intended');
  await checkControls('Intended diagram');
  await plan('save');
  const savedDiagram = path.join(temporaryRoot,'Checkout proposal.diagram.cthru.json');
  const savedPlan = await waitFor(async () => JSON.parse(await readFile(savedDiagram,'utf8')), 'editable diagram download');
  assert.equal(savedPlan.existing.nodes.length + 1,savedPlan.intended.nodes.length);
  assert.ok(savedPlan.repository.localId);
  assert.equal(savedPlan.intended.nodes.at(-1).path,'order-service');
  await click('.dg-menu summary');
  await plan('close');
  await evaluate('window.beforeReload = true');
  await send('Page.reload');
  await waitFor(() => evaluate('!window.beforeReload && !!document.querySelector("[data-plan=open]")'), 'live diagrams after reload');
  await evaluate('window.showOpenFilePicker = undefined');
  await send('Page.setInterceptFileChooserDialog',{enabled:true});
  await plan('open');
  await waitFor(() => evaluate('!!document.querySelector(\'input[type=file][accept*="cthru"]\')'), 'diagram file picker');
  const tree = await send('DOM.getDocument');
  const upload = await send('DOM.querySelector',{nodeId:tree.root.nodeId,selector:'input[type=file][accept*="cthru"]'});
  await send('DOM.setFileInputFiles',{nodeId:upload.nodeId,files:[savedDiagram]});
  await send('Page.setInterceptFileChooserDialog',{enabled:false});
  await waitFor(() => evaluate(`!!document.querySelector('.diagram-edge[aria-label$="from checkout to Order Service"]')`),'reopened arrow');
  await plan('prompt');
  const handoff = await evaluate('document.querySelector("#agent-request-text").value');
  assert.match(handoff,/Keep receipt retrieval direct\./);
  assert.match(handoff,/submitOrder only/);
  assert.match(handoff,/readReceipt/);
  assert.ok(await evaluate(`!!document.querySelector('.diagram-edge[aria-label="readReceipt from checkout to storage"]')`));
  assert.match(handoff,/checkout\/checkout.js:L1/);
  await click('dialog[open] [data-action=close]');
  await plan('verify');
  await waitFor(() => evaluate('!!document.querySelector(".dg-results")'),'diagram check against the current checkout');
  assert.match(await evaluate('document.querySelector(".dg-results").innerText'), /Outstanding.*Order Service/);
  await realClick('dialog [data-filter]');
  assert.match(await evaluate('document.querySelector(".dg-results").innerText'), /Source match.*readReceipt/);
  await realClick('dialog [data-locate]');
  assert.equal(await evaluate('document.querySelector("#diagram-details h3").innerText'),'Order Service');
  await plan('results');
  await realClick('dialog [data-follow]');
  const followUp = await evaluate('document.querySelector("#agent-request-text").value');
  assert.match(followUp,/Keep receipt retrieval direct/);
  assert.doesNotMatch(followUp,/readReceipt/,'the unchanged receipt dependency is not a follow-up task');
  await click('dialog[open] [data-action=close]');
  await plan('edit');
  await typeField('label','Order Service v2');
  await realClick('.dg-form [type=submit]');
  assert.equal(await evaluate('!!document.querySelector("[data-plan=results]")'),false,'editing invalidates the report');
  await plan('undo');
  await plan('browse');
  await waitFor(() => evaluate(`!!document.querySelector('.diagram-edge[aria-label$="from checkout to storage"]')`),'unchanged live diagram');
  console.log('Compared, saved and reopened the intended Checkout route and generated its implementation prompt.');
  await evaluate(`(() => {
    const select = document.querySelector('#diagram-kind');
    select.value = 'activity';
    select.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await waitFor(() => evaluate('!!document.querySelector(".diagram-activity .diagram-start")'), 'Checkout flowchart');
  await checkControls('Activity diagram');
  await lens('Architecture map');
  console.log('Diagrams · Checkout import citations and function flowchart');
  await enter('[data-action=first-task]');
  await enter('[data-start-tasks] [data-action=select-graph]');
  await waitFor(() => evaluate('document.querySelectorAll(".inspector .dependency-comparison tbody tr").length === 2'),
    'sample walkthrough opens both operations in Explore');
  await checkControls('Dependency inspector');
  await lens('Static analysis');
  console.log('Checkout · Editing the middle of a search preserves focus and cursor position');
  const heading = await evaluate('document.querySelector(".lens-context h2").innerText');
  assert.match(heading, /checkout.*uses.*storage/i);
  await realClick('#lens-search');
  await send('Input.insertText', { text:'reeipt' });
  await evaluate('document.querySelector("#lens-search").setSelectionRange(2,2)');
  await send('Input.insertText', { text:'c' });
  assert.deepEqual(await evaluate('[document.activeElement.value,document.activeElement.selectionStart]'), ['receipt',3]);
  await evaluate('document.activeElement.select()');
  await send('Input.dispatchKeyEvent', { type:'keyDown', key:'Backspace', windowsVirtualKeyCode:8 });
  await send('Input.dispatchKeyEvent', { type:'keyUp', key:'Backspace', windowsVirtualKeyCode:8 });
  assert.equal(await evaluate('document.activeElement.value'), '');
  const link = await mapState();
  assert.equal(link.lens, 'Static analysis');
  await evaluate('window.beforeReload=true');
  await send('Page.reload');
  await waitFor(() => evaluate('!window.beforeReload && document.querySelector("[data-lens-list=selected-relations]")?.textContent.includes("readReceipt")'),
    'reloaded link to connection in Static analysis');
  assert.deepEqual(await mapState(), link);
  await click('[data-action=new-rule]');
  assert.match(await evaluate('document.querySelector(".rule-decision").textContent'),
    /Guidance only.*checkout\/checkout\.js.*storage\/storage\.js shown for context/);
  assert.deepEqual(await evaluate(`(() => {const {draftPaths,draftLens}=document.querySelector('.rule-editor').elements;
    return [draftPaths.value,draftLens.value]})()`), ['checkout/checkout.js','Static analysis']);
  await click('dialog [data-action=close]');
  await click('[data-action=lens-context]');
  await click('[data-action=new-rule]');
  assert.match(await evaluate('document.querySelector("[name=draftPaths]").value'), /^\*\*\//);
  await click('dialog [data-action=close]');
  await lens('Architecture map');
  await evaluate(`[...document.querySelectorAll('.inspector [data-kind=edge]')].find(el=>el.textContent.includes('readReceipt')).click()`);
  await waitFor(async () => (await mapState()).selection.startsWith('edge:'), 'individual receipt import');
  for (const entry of ['sidebar', 'row']) {
    if (entry === 'sidebar') await lens('Architecture design');
    else await click('.edge-row.chosen [data-action=design-connection]');
    await waitFor(() => evaluate('!!document.querySelector("input[name=design-ref]:checked")'), 'selected import via ' + entry);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('input[name=design-ref]:checked')]
      .map(x => {
        const heading = x.closest('th');
        return [heading.querySelector('[data-plan-id]').textContent, heading.querySelector('small').textContent].join(' · ');
      })`), ['readReceipt · Runtime import · line 2 · ../storage/storage.js']);
    if (entry === 'sidebar') {
      await checkControls('Design');
      await resize(320,640);
      await checkControls('Narrow design');
      await resize(1440,940);
      await enter('[data-design-mode=current]');
      assert.ok(await focused('[data-design-mode=current]'), 'Switching views keeps keyboard focus');
      await enter('[data-design-mode=proposed]');
      await lens('Architecture map');
    }
  }
  await evaluate(`[...document.querySelectorAll('[data-plan-id]')].find(button=>button.textContent.includes('readReceipt')).click()`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('input[name=design-ref]:checked')]
    .map(input=>input.value)`), [await evaluate(`[...document.querySelectorAll('[data-plan-id]')]
      .find(button=>button.textContent.includes('readReceipt')).dataset.planId`)]);
  await click('[data-design-action=select-all-references]');
  await evaluate(`(() => {const filter=document.querySelector('[data-design-reference-filter]');
    filter.value='readReceipt';filter.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  assert.match(await evaluate('document.querySelector("[data-design-reference-selection]").textContent'), /1 hidden selected/);
  await click('[data-design-action=use-visible-references]');
  assert.equal(await evaluate('document.querySelectorAll("input[name=design-ref]:checked").length'), 1);
  await click('[data-design-action=preserve-references]');
  await evaluate(`(() => {
    const reason = document.querySelector('.design-popover [name=description]');
    reason.value='keep receipt retrieval direct';
    reason.dispatchEvent(new Event('input',{bubbles:true}));
    const confirm = window.confirm;
    window.confirm = () => false;
    try {
      reason.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      document.querySelector('.design-popover-backdrop').click();
      document.querySelector('[data-action=page][data-id=Rules]').click();
    }
    finally {window.confirm=confirm;}
  })()`);
  assert.equal(await evaluate('document.querySelector(".design-popover [name=description]").value'), 'keep receipt retrieval direct');
  await evaluate('document.querySelector(".design-popover").requestSubmit()');
  await waitFor(() => evaluate('!document.querySelector(".design-popover")'), 'saved direct receipt decision');
  await lens('Architecture map');
  await waitFor(() => evaluate('document.querySelector(".inspector .dependency-comparison")?.innerText.includes("keep receipt retrieval direct")'),
    'the same direct receipt decision in Explore');
  await enter('[data-action=drill-graph][data-id=repository]');
  await enter('[data-action=open-design]');
  console.log('Opening an invalid document leaves the Checkout draft and active repository intact');
  const { root } = await send('DOM.getDocument');
  const { nodeId: fileInput } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#open-form input[type=file]' });
  const bad = path.join(temporaryRoot, 'broken.cthru.json');
  const beforeImport = await mapState();
  const oldPath = workspace.state().snapshot.root;
  for (const data of ['{', '{"schemaVersion":999}', 'x'.repeat(2 * 1024 * 1024 + 1)]) {
    await writeFile(bad, data);
    await send('DOM.setFileInputFiles', { nodeId:fileInput, files:[bad] });
    await evaluate(`(() => { const form = document.querySelector("#open-form");
      form.elements.path.value = ${JSON.stringify(emptyRoot)}; form.requestSubmit(); })()`);
    await waitFor(() => evaluate('!!document.querySelector("#open-form .form-error")?.textContent'), 'an inline validation error');
    assert.equal(workspace.state().snapshot.root, oldPath);
    assert.deepEqual(await mapState(), beforeImport);
  }
  await send('DOM.setFileInputFiles', { nodeId: fileInput, files: [path.resolve('examples/checkout/unfinished.cthru.json')] });
  await waitFor(() => evaluate('!!document.querySelector("[data-design-summary]")?.textContent'), 'design preview before scan');
  await enter('#open-form button[type=submit]');
  await waitFor(() => evaluate('!!document.querySelector(".checkout-switch[open]")'), 'save choice before changing projects');
  await realClick('.checkout-switch [value=recover]');
  await waitFor(() => evaluate('!!document.querySelector("#open-form .form-error")?.textContent'), 'foreign repository mismatch');
  assert.equal(workspace.state().snapshot.root, oldPath);
  assert.deepEqual(await mapState(), beforeImport);
  await evaluate(`document.querySelector("#open-form").elements.path.value=${JSON.stringify(oldPath)}`);
  await send('DOM.setFileInputFiles', { nodeId: fileInput, files: [path.resolve('examples/checkout/unfinished.cthru.json')] });
  await evaluate('window.confirm = () => true');
  await enter('#open-form button[type=submit]');
  await waitFor(() => evaluate('document.querySelector(".design-name")?.value === "Checkout via Order Service"'),
    'opening an independent .cthru.json directly from Explore');
  await waitFor(() => evaluate('!!document.querySelector(".design-report")'), 'reopened design report');
  await checkControls('Reopened design');
  await workspace.scan(emptyRoot);
  await evaluate("window.dispatchEvent(new Event('focus'))");
  await waitFor(() => evaluate('!!document.querySelector("#checkout-change:not([hidden])")'), 'another tab changed checkout');
  await evaluate('window.confirm = () => false');
  await click('[data-action=refresh]');
  await waitFor(() => evaluate('!document.querySelector("[data-action=refresh]").disabled'), 'declined switch');
  assert.ok(await evaluate('!!document.querySelector(".design-workspace")'), 'Keep the design after declining another checkout');
  console.log('Verified keyboard navigation, named controls, narrow layouts, the walkthrough and design import.');
  console.log('Verified lens deep links, connection rule subjects, both Design entry points, hidden selections and cancel protection.');

  console.log('Back and Forward restored map state. Search filters, source search, editor location, scan settings, hidden dependencies, and deferred declarations remained usable. An empty repository produced a proposed boundary, preservation note, and optional Poteto project patch preview.');
  await send('Browser.close').catch(() => {});
} finally {
  socket?.close();
  // A graceful shutdown lets Chrome's Windows profile helpers release their files.
  await Promise.race([chromeExit, pause(2500)]);
  if (chrome.exitCode === null && chrome.signalCode === null) {
    chrome.kill();
    await Promise.race([chromeExit, pause(2000)]);
  }
  await new Promise((resolve) => server.close(resolve));
  await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 15, retryDelay: 250 });
}
