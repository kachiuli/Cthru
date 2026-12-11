import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

import { createApp } from '../src/server/http.js';
import { createWorkspace } from '../src/server/workspace.js';

const chromeCandidates = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

async function availableChrome() {
  for (const candidate of chromeCandidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the next conventional installation path.
    }
  }
  return null;
}

async function waitFor(check, label) {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    try {
      const value = await check();
      if (value) return value;
    } catch {
      // The browser can briefly reject commands while navigating.
    }
    await pause(100);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

const chromePath = await availableChrome();
if (!chromePath) {
  console.log('Browser navigation check skipped because Chrome or Chromium was not found.');
  process.exit(0);
}

const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'cthru-browser-navigation-'));
const subjectRoot = path.join(temporaryRoot, 'subject');
const sourceRoot = path.join(subjectRoot, 'src');
await mkdir(sourceRoot, { recursive: true });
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
  ].join('\n'),
);
await writeFile(
  path.join(sourceRoot, 'helper.ts'),
  'export function helper(value: string) { return value; }\n',
);

const workspace = createWorkspace(path.join(temporaryRoot, 'analysis'));
await workspace.scan(subjectRoot);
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
  const mapState = () =>
    evaluate('Object.fromEntries(new URLSearchParams(location.hash.slice(1)))');
  const camera = () =>
    evaluate('document.querySelector("#map-window .graph-stage").style.transform');

  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 940,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send('Page.navigate', {
    url: `http://127.0.0.1:${server.address().port}`,
  });
  try {
    await waitFor(
      () => evaluate('!!document.querySelector(".arch-node.can-open")'),
      'an expandable architecture node',
    );
  } catch (error) {
    const diagnostic = await evaluate(`({ text:document.body.innerText.slice(0,1200), html:document.querySelector('#app')?.innerHTML.slice(0,1200) })`);
    throw new Error(error.message + '\nBrowser state: ' + JSON.stringify(diagnostic));
  }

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
  await evaluate(`(() => { const input = document.querySelector('#search-query'); input.value = 'start';
    input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'start'})); })()`);
  await waitFor(
    () => evaluate(`!!document.querySelector('#search-results [data-kind=symbol]')`),
    'server-backed declaration search',
  );
  await evaluate(`[...document.querySelectorAll('#search-results [data-kind=symbol]')]
    .find(button => button.querySelector('strong')?.textContent === 'start').click()`);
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

  console.log('Back and Forward restored focus, selection, pan and zoom. An omitted external dependency and a deferred declaration search opened with source detail.');
  await send('Browser.close').catch(() => {});
} finally {
  socket?.close();
  if (chrome.exitCode === null) chrome.kill();
  await Promise.race([chromeExit, pause(2000)]);
  await new Promise((resolve) => server.close(resolve));
  await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 });
}
