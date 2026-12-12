import { pointerClick, requireChrome, waitFor as until } from './browser-harness.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createWorkspace } from '../src/server/workspace.js';
import { createApp } from '../src/server/http.js';
import { runDesignCli } from '../src/design-cli.js';

const chrome = await requireChrome();
const temp = await mkdtemp(path.join(os.tmpdir(), 'cthru-design-browser-'));
const subject = path.join(temp, 'subject');
const downloads = path.join(temp, 'downloads');
await cp(new URL('../examples/checkout/subject/', import.meta.url), subject, { recursive: true });
const checkoutPath = path.join(subject, 'checkout/checkout.js');
const splitCheckout = (await readFile(checkoutPath, 'utf8')).replaceAll('\r\n', '\n');
const directOrders = "import { submitOrder } from '../storage/storage.js';";
const directReceipts = "import { readReceipt } from '../storage/storage.js';";
const sharedImport = "import { submitOrder, readReceipt } from '../storage/storage.js';";
const sharedCheckout = splitCheckout.replace(directOrders + '\n' + directReceipts, sharedImport + '\n');
assert.notEqual(sharedCheckout, splitCheckout);
await writeFile(checkoutPath, sharedCheckout);
await mkdir(downloads);
await mkdir(path.join(subject, 'unused'));
await writeFile(path.join(subject, 'unused/never-opened.js'),
  'export function neverOpenedTarget(value) { return value; }\n');
async function session(perform, {prepare, explore} = {}) {
  const workspace = createWorkspace(path.join(temp, 'workspace'));
  await workspace.initialize(subject);
  if (prepare) await prepare(workspace);
  const server = createApp(workspace);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const profile = await mkdtemp(path.join(temp,'browser-'));
  const child = spawn(chrome, ['--headless=new','--disable-gpu','--disable-extensions','--no-first-run',
    '--remote-debugging-port=0','--user-data-dir=' + profile,'about:blank'], {stdio:'ignore'});
  const exited = once(child,'exit');
  let socket;
  try {
    const port = await until(async()=>Number((await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]),'Chrome');
    const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    socket = new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{socket.onopen=resolve; socket.onerror=reject;});
    let counter=0, chooser, unexpectedDialog;
    const confirmations = [];
    const pending=new Map();
    socket.onmessage = ({data})=>{
      const m=JSON.parse(data);
      if (m.method==='Runtime.exceptionThrown') console.error(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      if (m.method==='Page.fileChooserOpened') chooser=m.params;
      if (m.method==='Page.javascriptDialogOpening') {
        const expected = confirmations[0]?.message.test(m.params.message) ? confirmations.shift() : null;
        if (!expected) unexpectedDialog = Error('Unexpected browser dialog: ' + m.params.message);
        socket.send(JSON.stringify({id:++counter,method:'Page.handleJavaScriptDialog',params:{accept:expected?.accept ?? false}}));
      }
      if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    };
    async function send(method,params={}) {
      const id=++counter;
      const reply=new Promise(resolve=>pending.set(id,resolve));
      socket.send(JSON.stringify({id,method,params}));
      const m=await reply;
      if(m.error) throw Error(m.error.message);
      if(unexpectedDialog) { const error=unexpectedDialog; unexpectedDialog=undefined; throw error; }
      return m.result;
    }
    async function screenshot(name) {
      const capture=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
      const filename=path.join(temp,name);
      await writeFile(filename,Buffer.from(capture.data,'base64'));
      return filename;
    }
    async function ev(expression) {
      const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:true});
      if(r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    }
    const realClick = pointerClick(send, ev);
    const d=selector=>'document.querySelector(' + JSON.stringify(selector) + ')';
    const click=selector=>ev(d(selector)+'.dispatchEvent(new MouseEvent("click",{bubbles:true}))');
    async function point(selector) {
      return ev('(()=>{const e='+d(selector)+';if(!e)throw Error("Missing drag target '+
        CSSescape(selector)+'");e.scrollIntoView({block:"nearest",inline:"center"});const r=e.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};})()');
    }
    async function drag(fromSelector,toSelector) {
      // Scroll both ends first, then measure them together. Measuring the source
      // before scrollIntoView moves the destination can leave a stale source
      // coordinate on a horizontally scrollable design canvas.
      const [from,to]=await ev('(()=>{const a='+d(fromSelector)+',b='+d(toSelector)+';'+
        'if(!a||!b)throw Error("Missing drag endpoint");'+
        'a.scrollIntoView({block:"nearest",inline:"nearest"});b.scrollIntoView({block:"nearest",inline:"nearest"});'+
        'const p=e=>{const r=e.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}};return[p(a),p(b)]})()');
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x,y:from.y});
      await send('Input.dispatchMouseEvent',{type:'mousePressed',x:from.x,y:from.y,button:'left',buttons:1,clickCount:1});
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:to.x,y:to.y,button:'left',buttons:1});
      await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:to.x,y:to.y,button:'left',buttons:0,clickCount:1});
    }
    async function dragBy(selector,dx,dy) {
      const from=await point(selector), to={x:from.x+dx,y:from.y+dy};
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x,y:from.y});
      await send('Input.dispatchMouseEvent',{type:'mousePressed',x:from.x,y:from.y,button:'left',buttons:1,clickCount:1});
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:to.x,y:to.y,button:'left',buttons:1});
      await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:to.x,y:to.y,button:'left',buttons:0,clickCount:1});
    }
    async function key(selector,key,code=key) {
      await ev(d(selector)+'.focus()');
      await send('Input.dispatchKeyEvent',{type:'keyDown',key,code});
      await send('Input.dispatchKeyEvent',{type:'keyUp',key,code});
    }
    async function wheel(selector,deltaX,deltaY) {
      const at=await point(selector);
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:at.x,y:at.y});
      await send('Input.dispatchMouseEvent',{type:'mouseWheel',x:at.x,y:at.y,deltaX,deltaY});
    }
    async function panBy(selector,dx,dy) {
      const from=await ev('(()=>{const root='+d(selector)+';const r=root.getBoundingClientRect();for(let y=r.bottom-24;y>r.top+90;y-=24)for(let x=r.right-24;x>r.left+90;x-=24){const hit=document.elementFromPoint(x,y);if(root.contains(hit)&&!hit.closest(".design-node,.design-edge,.design-port,[data-design-endpoint]"))return{x,y}}throw Error("No blank canvas point")})()');
      const to={x:from.x+dx,y:from.y+dy};
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x,y:from.y});
      await send('Input.dispatchMouseEvent',{type:'mousePressed',x:from.x,y:from.y,button:'left',buttons:1,clickCount:1});
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:to.x,y:to.y,button:'left',buttons:1});
      await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:to.x,y:to.y,button:'left',buttons:0,clickCount:1});
    }
    const action=name=>click('[data-design-action="'+name+'"]');
    async function form(kind,fields) {
      const selector='form[data-design-form="'+kind+'"]';
      await ev('(()=>{const f='+d(selector)+'; for(const [k,v] of Object.entries('+JSON.stringify(fields)+')) {const x=f.elements.namedItem(k); if (!x) throw Error("Missing field "+k); if (x.tagName==="SELECT" && !Array.from(x.options).some(o=>o.value===v)) {const search=f.querySelector("[data-design-endpoint-search="+k+"]"); if(search){search.value=v; search.dispatchEvent(new Event("input",{bubbles:true}));}} x.value=v; if(x.value!==v) throw Error("Unavailable "+k+" "+v);} f.requestSubmit();})()');
    }
    async function chooseFile(actionName, filename) {
      chooser=null;
      await action(actionName);
      await until(()=>chooser,'file chooser');
      await send('DOM.setFileInputFiles',{files:[filename],backendNodeId:chooser.backendNodeId});
      if (confirmations.length) await until(() => confirmations.length === 0, 'repository identity confirmation');
    }
    const importFile = filename => chooseFile('import', filename);
    await send('Page.enable'); await send('Runtime.enable');
    await send('Page.setInterceptFileChooserDialog',{enabled:true});
    await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloads});
    await send('Emulation.setDeviceMetricsOverride',{width:1500,height:960,deviceScaleFactor:1,mobile:false});
    // Exercise the supported upload/download route in a real browser.
    await send('Page.addScriptToEvaluateOnNewDocument',{source:`window.showSaveFilePicker=undefined;window.showOpenFilePicker=undefined;
      window.__cthruDesign=()=>{const keys=Object.keys(localStorage).filter(key=>key.startsWith('cthru.design'));
        const current=Object.values(sessionStorage).find(value=>value.startsWith('cthru.design'));
        const selected=current&&localStorage.getItem(current)?current:keys.sort((a,b)=>{
          const left=JSON.parse(localStorage.getItem(a))?.doc?.updatedAt||'';
          const right=JSON.parse(localStorage.getItem(b))?.doc?.updatedAt||'';return left.localeCompare(right)}).at(-1);
        return selected?JSON.parse(localStorage.getItem(selected)).doc:null};`});
    await send('Page.navigate',{url:'http://127.0.0.1:'+server.address().port});
    await until(()=>ev('!!document.querySelector(".arch-node")'),'observed map');
    if (explore) await explore({ev, click, realClick});
    await click('[data-action=page][data-id="Architecture design"]');
    await until(()=>ev('!!document.querySelector(".design-workspace")'),'design editor');
    const expectConfirmation = (message, accept) => { confirmations.push({message, accept}); };
    await perform({ev,d,click,realClick,drag,dragBy,key,wheel,panBy,action,form,chooseFile,importFile,screenshot,send,expectConfirmation,workspace});
    assert.equal(confirmations.length, 0, 'An expected confirmation must actually appear');
  } finally {
    socket?.close();
    child.kill();
    await Promise.race([exited,pause(1500)]);
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
}

const downloaded = async count => until(async()=>{
  const names=(await readdir(downloads)).filter(name=>name.endsWith('.cthru.json'));
  return names.length>=count && names;
},'saved portable file');
let draftFile;
let completeFile;
let verifiedFile;
async function submitCheckoutTrace(workspace) {
  const state = workspace.state();
  const file = path => state.snapshot.files.find(item => item.path === path);
  const check = file('check.mjs'), checkout = file('checkout/checkout.js'), storage = file('storage/storage.js');
  const endpoint = (item, name) => item.symbols.find(symbol => symbol.name === name).id;
  const citation = (item, startLine, endLine) => ({fileId:item.id, startLine, endLine});
  const steps = [
    {id:'relationship:place-example-order', sourceId:check.id, targetId:endpoint(checkout, 'checkout'),
      operation:'Submit the example order', description:'The Checkout check passes an order with an ID and total to checkout.',
      evidence:[citation(check,5,5), citation(checkout,4,6)]},
    {id:'relationship:store-example-order', sourceId:endpoint(checkout,'checkout'), targetId:endpoint(storage,'submitOrder'),
      operation:'Store the submitted order', description:'Checkout delegates the order to the storage function and returns its result.',
      evidence:[citation(checkout,4,6),citation(storage,3,7)]},
    {id:'relationship:retrieve-example-receipt', sourceId:endpoint(checkout,'receipt'), targetId:endpoint(storage,'readReceipt'),
      operation:'Retrieve the saved receipt', description:'Checkout delegates receipt lookup to the storage function.',
      evidence:[citation(checkout,8,10),citation(storage,9,11)]},
  ].map(record => ({...record, type:'call', basis:'inferred'}));
  await workspace.submitAnalysis({schemaVersion:1,repositoryId:state.repositoryId,stateRevision:state.stateRevision,
    snapshotRevision:state.snapshot.revision,relationships:steps});
}
async function submitLargeOperationBundle(workspace) {
  const state = workspace.state();
  const checkout = state.snapshot.files.find(item => item.path === 'checkout/checkout.js');
  const storage = state.snapshot.files.find(item => item.path === 'storage/storage.js');
  const relationships = Array.from({ length: 95 }, (_, index) => ({
    id: 'relationship:paged-operation-' + index,
    sourceId: checkout.id,
    targetId: storage.id,
    type: 'call',
    operation: 'pagedOperation' + String(index).padStart(2, '0'),
    description: 'Synthetic browser paging operation ' + index + '.',
    basis: 'inferred',
    evidence: [
      { fileId: checkout.id, startLine: 4, endLine: 4 },
      { fileId: storage.id, startLine: 3, endLine: 3 },
    ],
  }));
  await workspace.submitAnalysis({
    schemaVersion: 1,
    repositoryId: state.repositoryId,
    stateRevision: state.stateRevision,
    snapshotRevision: state.snapshot.revision,
    relationships,
  });
}
async function exploreCheckout({ev, click}) {
  async function saveTrace(title) {
    await ev('(()=>{const f=document.querySelector("[data-save-trace]");f.closest("details").open=true;f.elements.title.value='+JSON.stringify(title)+';f.requestSubmit()})()');
    await until(()=>ev('document.querySelector("[data-save-status]")?.textContent.includes("Workflow saved")'),'saved workflow '+title);
  }
  const selector = '.connections [data-action="select-graph"]';
  await until(() => ev('Array.from(document.querySelectorAll(' + JSON.stringify(selector) +
    ')).some(e=>e.textContent.includes("submitOrder") && e.textContent.includes("readReceipt"))'), 'named import bundle');
  await ev('Array.from(document.querySelectorAll(' + JSON.stringify(selector) +
    ')).find(e=>e.textContent.includes("submitOrder") && e.textContent.includes("readReceipt")).click()');
  await until(() => ev('document.querySelector(".inspector")?.innerText.includes("submitOrder")'), 'Checkout import inspector');
  assert.match(await ev('document.querySelector(".inspector").innerText'), /readReceipt/);
  await click('[data-action=page][data-id="Static analysis"]');
  await until(() => ev('document.querySelector("main").innerText.includes("readReceipt")'), 'scoped Static analysis');
  const selectedImports = await ev('document.querySelector("[data-lens-list=selected-relations]").innerText');
  assert.match(selectedImports, /submitOrder/);
  assert.match(selectedImports, /readReceipt/);
  assert.match(selectedImports, /line 1/i);
  assert.doesNotMatch(selectedImports, /check\.mjs/);
  assert.match(await ev('document.querySelector("[data-lens-list=edges]").innerText'), /check\.mjs → checkout\/checkout\.js/);
  await click('[data-action=page][data-id="Architecture map"]');
  await click('.connections [data-action=trace-workflow]');
  assert.equal(await ev('!!document.querySelector(\'[data-step="relationship:place-example-order"]\')'), false);
  await click('[data-trace-all]');
  await click('[data-step="relationship:place-example-order"]');
  await ev(`(() => {
    const f = document.querySelector('[data-save-trace]');
    f.closest('details').open = true;
    f.elements.title.value = 'Submit an order';
    f.elements.title.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  await click('[data-step="relationship:store-example-order"]');
  assert.equal(await ev('document.querySelector("[data-save-trace]").elements.title.value'), 'Submit an order');
  assert.equal(await ev('document.querySelector("[data-save-trace]").closest("details").open'), true);
  assert.match(await ev('document.querySelector(".workflow-trace").innerText'), /Evidence ends here/);
  await click('[data-source-step="1"][data-citation="0"]');
  await until(() => ev('Array.from(document.querySelectorAll(".trace-source pre")).some(e=>e.textContent.includes("return submitOrder(order)"))'), 'cited Checkout implementation');
  await saveTrace('Submit an order');
  await click('#dialog [data-action=close]');
  await click('[data-action=search]');
  await ev('(()=>{const input=document.querySelector("#search-query");input.value="receipt";input.dispatchEvent(new Event("input",{bubbles:true}));})()');
  const receiptChoice = 'Array.from(document.querySelectorAll("#search-results [data-kind=symbol]")).find(b=>b.querySelector("strong")?.textContent==="receipt")';
  await until(() => ev('!!(' + receiptChoice + ')'), 'receipt function');
  await ev(receiptChoice + '.click()');
  await until(() => ev('document.querySelector(".connections")?.innerText.includes("receipt calls readReceipt in storage.js")'), 'exact function call on the map');
  await click('.connections [data-action=trace-workflow]');
  assert.deepEqual(await ev('Array.from(document.querySelectorAll("[data-step]"), button=>button.dataset.step)'),
    ['relationship:retrieve-example-receipt']);
  await click('[data-step="relationship:retrieve-example-receipt"]');
  await click('[data-source-step="0"][data-citation="0"]');
  await until(() => ev('Array.from(document.querySelectorAll(".trace-source pre")).some(e=>e.textContent.includes("readReceipt"))'), 'cited receipt implementation');
  await saveTrace('Retrieve a receipt');
  await click('#dialog [data-action=close]');
  await click('.map-toolbar [data-action=review-change]');
  await until(()=>ev('document.querySelector(".change-review")?.textContent.includes("Retrieve a receipt")'),'saved receipt workflow in scoped review');
  assert.doesNotMatch(await ev('document.querySelector(".change-review").textContent'),/Submit an order/);
  await ev(`(() => {
    const f = document.querySelector('[data-endorse]');
    f.closest('details').open = true;
    f.elements.reviewer.value = 'Checkout reviewer';
    f.elements.decision.value = 'disputed';
    f.elements.reason.value = 'Confirm the receipt path';
    f.elements.reason.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await click('[data-depth]');
  await until(()=>ev('document.querySelector("[data-depth]")?.textContent.includes("Show direct impact")'), 'expanded review depth');
  const restored = await ev(`Array.from(document.querySelectorAll('[data-endorse]')).find(f=>f.elements.reviewer.value === 'Checkout reviewer')?.elements.reason.value`);
  assert.equal(restored,'Confirm the receipt path');
  await ev(`Array.from(document.querySelectorAll('[data-endorse]')).find(f=>f.elements.reviewer.value === 'Checkout reviewer').requestSubmit()`);
  await until(()=>ev('document.querySelector(".change-review")?.dataset.dirty === "false"'), 'review saved after depth change');
  await click('[data-mark]');
  await until(()=>ev('document.querySelector(".change-review")?.textContent.includes("Compared with the scan marked reviewed")'),'explicit comparison baseline');
  await ev('(()=>{const f=document.querySelector("[data-ask]");f.elements.question.value="Who provides direct receipt lookup?";f.requestSubmit()})()');
  await until(()=>ev(`document.querySelector(".change-review textarea[readonly]")?.value.includes("cli.js' review-save FILE")`),'tracked investigation handoff');
  await click('#dialog [data-action=close]');
  await click('.crumbs [data-id="repository"]');
  await until(() => ev('document.querySelector(".crumbs [aria-current]").dataset.id === "repository"'), 'return to the application overview');
  await until(() => ev(`(()=>{const group=Array.from(document.querySelectorAll('g[role="img"]')).find(item=>
    /checkout/i.test(item.getAttribute('aria-label')||'')&&/storage/i.test(item.getAttribute('aria-label')||''));
    const hit=group?.querySelector('.edge-hit');if(!hit)return false;hit.dispatchEvent(new MouseEvent('click',{bubbles:true}));return true})()`),
  'selected Checkout to Storage connection before Design');
}
try {
  await session(async({ev,d,click,drag,dragBy,key,wheel,panBy,action,form,screenshot,send,expectConfirmation})=>{
    assert.equal(await ev('performance.getEntriesByType("resource").filter(entry=>entry.name.includes("/api/design-catalog")).length'), 1,
      'A new design reuses its opening catalog instead of loading the same scope twice');
    assert.match(await ev('document.querySelector(".design-selection-inspector")?.innerText'), /Checkout.*Storage/is,
      'Design opens with the currently selected map dependency');
    assert.ok(await ev('document.querySelectorAll("input[name=design-ref]").length >= 2'),
      'The selected map dependency keeps its underlying references');
    await click('.design-node [data-design-select-node]');
    await action('add-dependency');
    assert.equal(await ev('document.querySelector("select[name=type] option[value=runtime-import]")?.textContent'), 'Runtime import',
      'Design forms describe dependency types in human-readable language');
    assert.equal(await ev('Array.from(document.querySelectorAll("select[name=targetId] option"),o=>o.textContent).some(x=>x.includes("neverOpenedTarget"))'), false,
      'A declaration outside the visible area is not shipped in the opening design catalog');
    await ev('(()=>{const x=document.querySelector("[data-design-endpoint-search=targetId]");x.value="neverOpenedTarget";x.dispatchEvent(new Event("input",{bubbles:true}))})()');
    await until(()=>ev('Array.from(document.querySelectorAll("select[name=targetId] option"),o=>o.textContent).some(x=>x.includes("neverOpenedTarget"))'),
      'whole-repository endpoint search');
    assert.match(await ev('Array.from(document.querySelectorAll("select[name=targetId] option"),o=>o.textContent).find(x=>x.includes("neverOpenedTarget"))'),
      /neverOpenedTarget · Function/);
    assert.match(await ev('document.querySelector("[data-design-endpoint-status=targetId]").textContent'), /repository match/);
    await action('cancel-form');
    await ev('document.querySelector("[data-design-action=add-module]").focus()');
    await action('add-module');
    assert.equal(await ev('document.querySelector(".design-popover")?.getAttribute("role")'),'dialog');
    assert.equal(await ev('document.querySelector(".design-popover")?.getAttribute("aria-modal")'),'true');
    assert.ok(await ev('document.querySelector(".design-popover").contains(document.activeElement)'),
      'The change dialog moves focus inside itself');
    assert.ok(await ev('!!document.querySelector(".design-popover-backdrop")'),'The modal dialog has a backdrop');
    await key('.design-popover input','Escape','Escape');
    assert.equal(await ev('!!document.querySelector(".design-popover")'),false);
    assert.equal(await ev('document.activeElement?.dataset.designAction'),'add-module');
    await action('add-module');
    await form('new-module',{name:'Order Service',path:'services/order-service.js',
      responsibility:'Submit checkout orders to storage using the existing submitOrder operation.',notes:'Draft service boundary.'});
    const proposed=await until(()=>ev('document.querySelector(".design-node.proposed")?.dataset.designNode'),'proposed module');
    assert.ok(await ev('(()=>{const proposed=document.querySelector(".design-node.proposed").getBoundingClientRect();return Array.from(document.querySelectorAll(".design-node:not(.proposed)"),node=>node.getBoundingClientRect()).every(rect=>rect.right<=proposed.left||rect.left>=proposed.right||rect.bottom<=proposed.top||rect.top>=proposed.bottom)})()'),
      'A proposed module starts in an empty canvas cell');
    const movedNode=await ev('Array.from(document.querySelectorAll(".design-node"),n=>n).find(n=>n.textContent.includes("storage"))?.dataset.designNode');
    const keyboardSource=await ev('Array.from(document.querySelectorAll(".design-node"),n=>n).find(n=>n.textContent.includes("checkout"))?.dataset.designNode');
    const keyboardTarget=proposed;
    const sourcePort='[data-design-node="'+CSSescape(keyboardSource)+'"] [data-design-port="source"]';
    const targetPort='[data-design-node="'+CSSescape(keyboardTarget)+'"] [data-design-port="target"]';
    assert.ok(await ev('(()=>{const r=document.querySelector('+JSON.stringify(sourcePort)+').getBoundingClientRect();return r.width>=24&&r.height>=24})()'),
      'Connection ports expose at least a 24px pointer target');
    await key(sourcePort,'Enter','Enter');
    assert.equal(await ev('document.querySelector('+JSON.stringify(sourcePort)+').getAttribute("aria-pressed")'),'true');
    await key(targetPort,' ','Space');
    const drawnConnection = 'window.__cthruDesign().changes.find(c=>c.kind==="add" && c.type==="unknown")';
    const keyboardChange=await until(()=>ev(drawnConnection),'keyboard-created connection');
    assert.equal(keyboardChange.sourceId,keyboardSource);
    assert.equal(keyboardChange.targetId,keyboardTarget);
    await action('undo');
    await drag(sourcePort,'[data-design-node="'+CSSescape(keyboardTarget)+'"] .design-node-main');
    const pointerChange=await until(()=>ev(drawnConnection),'pointer-created connection');
    assert.equal(pointerChange.sourceId,keyboardSource);
    assert.equal(pointerChange.targetId,keyboardTarget);
    // The next layout edit must not crowd this architectural connection out of Undo.
    const revisionBeforeMove=await ev('window.__cthruDesign().revision');
    await dragBy('[data-design-node="'+CSSescape(movedNode)+'"] .design-node-main',75,65);
    const movedPosition=await until(()=>ev('window.__cthruDesign().layout.positions['+
      JSON.stringify(movedNode)+']'),'saved node position');
    assert.ok(movedPosition.x>300 && movedPosition.y>80,'Pointer movement persists the node layout');
    assert.equal(await ev('window.__cthruDesign().revision'),
      revisionBeforeMove,'Layout-only movement does not advance the semantic revision');
    await action('undo');
    assert.equal(await ev(drawnConnection), undefined, 'Undo after moving a module still reverts the last architecture change');
    assert.deepEqual(await ev('window.__cthruDesign().layout.positions['+
      JSON.stringify(movedNode)+']'), movedPosition, 'Architectural undo preserves the latest layout');
    // Select the bundle that contains the two direct imports.
    const edgeIds=await ev('Array.from(document.querySelectorAll("[data-design-select-edge]"),e=>e.dataset.designSelectEdge)');
    let orderRef,receiptRef;
    for (const id of edgeIds) {
      await click('[data-design-select-edge="'+CSSescape(id)+'"]');
      const refs=await ev('Array.from(document.querySelectorAll("input[name=design-ref]"),x=>({id:x.value,label:x.closest("th").textContent}))');
      if (refs.some(r=>r.label.includes('submitOrder')) && refs.some(r=>r.label.includes('readReceipt'))) {
        orderRef=refs.find(r=>r.label.includes('submitOrder')).id;
        receiptRef=refs.find(r=>r.label.includes('readReceipt')).id;
        assert.equal(refs.length, 2, 'Order and receipt have one operation selector each');
        const insertButton = 'document.querySelector("[data-design-action=insert-module]").disabled';
        await action('clear-references');
        assert.equal(await ev(insertButton), true, 'Inserting a module needs a selected operation');
        await ev('for(const x of document.querySelectorAll("input[name=design-ref]")){x.checked=x.value==='+JSON.stringify(orderRef)+';x.dispatchEvent(new Event("change",{bubbles:true}))}');
        assert.equal(await ev(insertButton), false, 'Selecting the order enables insertion without redrawing');
        await action('fit');
        assert.deepEqual(
          await ev('Array.from(document.querySelectorAll("input[name=design-ref]:checked"),x=>x.value)'),
          [orderRef],
          'Fit preserves the deliberately selected underlying dependency',
        );
        await ev('(()=>{const input=document.querySelector("[data-design-reference-filter]");input.value="readReceipt";input.dispatchEvent(new Event("input",{bubbles:true}))})()');
        assert.equal(await ev('Array.from(document.querySelectorAll("[data-reference-search]"),row=>!row.hidden).filter(Boolean).length'), 1,
          'Underlying dependencies are searchable without changing the selection');
        assert.deepEqual(await ev('Array.from(document.querySelectorAll("input[name=design-ref]:checked"),x=>x.value)'), [],
          'An off-page selection remains in editor state without keeping a hidden row in the DOM');
        assert.match(await ev('document.querySelector("[data-design-reference-selection]").textContent'), /1 hidden selected/);
        expectConfirmation(/selected reference is hidden/, false);
        await action('preserve-references');
        assert.equal(await ev('!!document.querySelector(".design-popover")'), false);
        await ev('(()=>{const input=document.querySelector("[data-design-reference-filter]");input.value="";input.dispatchEvent(new Event("input",{bubbles:true}))})()');
        assert.deepEqual(await ev('Array.from(document.querySelectorAll("input[name=design-ref]:checked"),x=>x.value)'), [orderRef],
          'Clearing the search restores the off-page selection');
        assert.ok(await ev('document.querySelector(".design-sidebar").firstElementChild.classList.contains("design-selection-inspector")'),
          'The selected connection inspector is the first sidebar section');
        assert.ok(await ev('document.querySelector(".design-selection-inspector")===document.activeElement'),
          'Selecting a connection focuses its inspector');
        break;
      }
    }
    assert.ok(orderRef,'A selectable bundle must distinguish order submission from receipt retrieval');
    assert.notEqual(orderRef, receiptRef, 'One import declaration offers a separate edit for each operation');
    await action('redirect');
    await ev('document.querySelector("form[data-design-form=redirect]").requestSubmit()');
    await until(() => ev('document.querySelector("form[data-design-form=redirect] .design-form-error")?.textContent.includes("different source or target")'),
      'no-op redirect explanation');
    await ev('(()=>{const form=document.querySelector("form[data-design-form=redirect]");for(const [name,pattern] of [["sourceId",/checkout/i],["targetId",/storage/i]]){const select=form.elements.namedItem(name);const option=Array.from(select.options).find(item=>item.value&&!item.value.startsWith("__")&&pattern.test(item.textContent));if(!option)throw Error("Missing original "+name);select.value=option.value}form.requestSubmit()})()');
    await until(() => ev('document.querySelector("form[data-design-form=redirect] .design-form-error")?.textContent.includes("different source or target")'),
      'explicit original endpoint no-op explanation');
    expectConfirmation(/Discard the unfinished architectural change/, true);
    await action('cancel-form');
    const sourceTarget=proposed;
    assert.deepEqual(await ev('({endpoint:!!document.querySelector("[data-design-endpoint=source]"),target:!!document.querySelector('+JSON.stringify('[data-design-node="'+CSSescape(sourceTarget)+'"] .design-node-main')+')})'),
      {endpoint:true,target:true}, 'No-op redirect leaves its selected connection and target visible');
    await drag('[data-design-endpoint="source"]','[data-design-node="'+CSSescape(sourceTarget)+'"] .design-node-main');
    const sourceRedirect=await until(()=>ev('window.__cthruDesign().changes.find(c=>c.kind==="redirect")'),'source endpoint redirect');
    assert.deepEqual(sourceRedirect.refIds,[orderRef]);
    assert.equal(sourceRedirect.sourceId,sourceTarget);
    await action('undo');
    await ev('for(const x of document.querySelectorAll("input[name=design-ref]")){x.checked=x.value==='+JSON.stringify(receiptRef)+';x.dispatchEvent(new Event("change",{bubbles:true}))}');
    const targetNode=proposed;
    await drag('[data-design-endpoint="target"]','[data-design-node="'+CSSescape(targetNode)+'"] .design-node-main');
    const targetRedirect=await until(()=>ev('window.__cthruDesign().changes.find(c=>c.kind==="redirect")'),'target endpoint redirect');
    assert.deepEqual(targetRedirect.refIds,[receiptRef]);
    assert.equal(targetRedirect.targetId,targetNode);
    await action('undo');
    await ev('for(const x of document.querySelectorAll("input[name=design-ref]")){x.checked=x.value==='+JSON.stringify(orderRef)+';x.dispatchEvent(new Event("change",{bubbles:true}))}');
    assert.equal(await ev('document.querySelector("[data-design-endpoint=source]")?.getAttribute("aria-label")'),
      'Redirect source endpoint');
    assert.equal(await ev('document.querySelector("[data-design-endpoint=target]")?.getAttribute("aria-label")'),
      'Redirect target endpoint');
    assert.ok(await ev('(()=>{const r=document.querySelector("[data-design-endpoint=source]").getBoundingClientRect();return r.width>=28&&r.height>=28})()'),
      'Selected endpoint handles expose a 28px pointer target');
    await action('redirect');
    await form('redirect',{targetId:proposed});
    await ev('(()=>{const x=document.querySelector("textarea[name=objective]");x.value="keep receipt retrieval direct";x.dispatchEvent(new Event("input",{bubbles:true}))})()');
    await click('[data-design-mode=changes]');
    assert.equal(await ev('window.__cthruDesign().intent.objective'),
      'keep receipt retrieval direct','Switching design views preserves pending design text');
    const routes = await ev('document.querySelectorAll(".design-edge").length');
    assert.ok(routes >= 2, 'Changes shows the removed route and its replacement');
    await action('undo'); await action('redo');
    await action('rescan');
    await until(()=>ev('!!document.querySelector(".design-report .design-change-state.outstanding")'),'verification report');
    assert.match(await ev('document.querySelector(".design-report").textContent'),/Structural progress/);
    assert.equal(await ev('document.activeElement.classList.contains("design-report")'), true, 'Verification brings the result into focus');
    assert.match(await ev('document.querySelector(".design-report").textContent'),/Outstanding/);
    await action('checkpoint');
    const checkpoint=await until(()=>ev('window.__cthruDesign().verification?.verifiedAt'),'verification checkpoint');
    assert.ok(checkpoint,'A verification checkpoint is recorded from the visible report');
    await action('save');
    const names=await downloaded(1); draftFile=path.join(downloads,names[0]);
    assert.match(await ev('document.querySelector(".design-save-state").textContent'), /^Download requested/);
    assert.match(await ev('document.querySelector(".design-recovery-menu").textContent'), /Recovery copies \(1\).*download recovery/is,
      'A requested download retains a dated, removable browser recovery copy');
    const saved=JSON.parse(await readFile(draftFile,'utf8'));
    assert.equal(saved.modules[0].notes,'Draft service boundary.');
    assert.deepEqual(saved.changes[0].refIds,[orderRef]);
    assert.equal(saved.changes[0].targetId,proposed);
    assert.ok(saved.layout.positions[proposed]);
    await click('[data-design-mode=proposed]');
    const revisionBeforeZoom=await ev('window.__cthruDesign().revision');
    const zoomBefore=await ev('window.__cthruDesign().layout.zoom');
    await action('zoom-out');
    assert.equal(await ev('window.__cthruDesign().layout.zoom'),Math.max(.55,Math.round((zoomBefore-.1)*10)/10));
    assert.equal(await ev('window.__cthruDesign().revision'),revisionBeforeZoom,
      'Zoom is a layout-only edit');
    await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
    await ev('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    await action('fit');
    const fitted = await ev(`(()=>{const viewport=document.querySelector('.design-canvas-scroll');const bounds=viewport.getBoundingClientRect();
      const content=[...document.querySelectorAll('.design-node,.design-edge')].map(item=>item.getBoundingClientRect());
      return {clientWidth:viewport.clientWidth,scrollWidth:viewport.scrollWidth,clientHeight:viewport.clientHeight,scrollHeight:viewport.scrollHeight,
        reachable:content.every(rect=>rect.left>=bounds.left-3&&rect.right<=bounds.right+3&&rect.top>=bounds.top-3&&rect.bottom<=bounds.bottom+3)}})()`);
    const collisions = await ev(`(() => {
      const labels = [...document.querySelectorAll('.design-edge text')];
      const nodes = [...document.querySelectorAll('.design-node')];
      function overlaps(a, b) {
        const x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
        return x.top < y.bottom && x.bottom > y.top && x.left < y.right && x.right > y.left;
      }
      return labels.flatMap((label, i) => [...nodes, ...labels.slice(i+1)]
        .filter(other => overlaps(label, other))
        .map(other => [label.textContent, other.textContent]));
    })()`);
    assert.deepEqual(collisions, [], 'After Fit each route label clears other labels and modules');
    assert.ok(fitted.reachable, 'Fit keeps every small-graph module and connection reachable at 1280 × 800');
    assert.ok(fitted.scrollWidth <= fitted.clientWidth + 3 && fitted.scrollHeight <= fitted.clientHeight + 3,
      'Fit does not leave inaccessible overflow on a standard laptop');
    const normalCanvasWidth = await ev('document.querySelector(".design-canvas-scroll").clientWidth');
    await action('toggle-canvas');
    const expandedCanvasWidth = await ev('document.querySelector(".design-canvas-scroll").clientWidth');
    assert.ok(expandedCanvasWidth > normalCanvasWidth, 'Expand canvas gives the architecture more horizontal room');
    assert.equal(await ev('document.querySelector(".design-sidebar")?.offsetParent'), null,
      'The details panel is intentionally hidden only while the canvas is expanded');
    await action('toggle-canvas');
    assert.ok(await ev('document.querySelector(".design-sidebar")?.offsetParent !== null'),
      'Show details restores the inspector');
    await screenshot('design-desktop.png');
    await send('Emulation.setDeviceMetricsOverride',{width:430,height:900,deviceScaleFactor:1,mobile:false});
    await ev('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const mobile=await ev('({viewport:innerWidth,page:document.documentElement.scrollWidth,sidebar:document.querySelector(".design-sidebar").getBoundingClientRect().width,canvasClient:document.querySelector(".design-canvas-scroll").clientWidth,canvasScroll:document.querySelector(".design-canvas-scroll").scrollWidth})');
    assert.ok(mobile.page<=mobile.viewport,'The mobile editor does not overflow the page');
    assert.ok(mobile.sidebar<=mobile.viewport,'The mobile inspector fits the viewport');
    assert.ok(mobile.canvasScroll>mobile.canvasClient,'The fixed design surface remains independently scrollable on mobile');
    await action('toggle-tools');
    assert.equal(await ev('document.querySelector("[data-design-action=rescan]").offsetWidth>0'), true);
    await action('toggle-tools');
    await action('to-details');
    assert.equal(await ev('document.activeElement.classList.contains("design-sidebar")'), true);
    await action('to-canvas');
    await wheel('.design-canvas-scroll',180,80);
    await key('.design-canvas-scroll','ArrowRight','ArrowRight');
    const pan=await until(()=>ev('(()=>{const p=window.__cthruDesign().layout.pan;return p&&(p.x>0||p.y>0)?p:null})()'),'persisted canvas pan');
    assert.match(await ev('document.querySelector(".design-save-state").textContent'), /Unsaved changes/,
      'Panning immediately updates the file-state indicator');
    await ev('document.querySelector(".design-canvas-scroll").scrollTo({left:0,top:0})');
    await until(()=>ev('(()=>{const p=window.__cthruDesign().layout.pan;return p&&p.x===0&&p.y===0})()'), 'reset canvas pan');
    await panBy('.design-canvas-scroll',-64,-40);
    await until(()=>ev('(()=>{const p=window.__cthruDesign().layout.pan;return p&&(p.x>0||p.y>0)?p:null})()'),'pointer-dragged canvas pan');
    await action('fit');
    const mobileLabelHeight = await ev('Math.min(...Array.from(document.querySelectorAll(".design-edge text"), text => text.getBoundingClientRect().height).filter(Boolean))');
    assert.ok(mobileLabelHeight >= 7.5,
      'Fit keeps dependency labels readable on a narrow screen instead of shrinking the whole map below 80%');
    await screenshot('design-mobile.png');
  }, {prepare:submitCheckoutTrace, explore:exploreCheckout});
  const reconciliationDesign = JSON.parse(await readFile(draftFile, 'utf8'));
  const reconciliationChange = reconciliationDesign.changes.find(change => change.kind === 'redirect');
  const reconciliationOriginalId = reconciliationChange.refIds[0];
  const reconciliationMissingId = 'edge:missing-order-reference';
  const reconciliationBaseline = reconciliationDesign.baseline.refs[reconciliationOriginalId];
  delete reconciliationDesign.baseline.refs[reconciliationOriginalId];
  reconciliationDesign.baseline.refs[reconciliationMissingId] = {
    ...reconciliationBaseline,
    id: reconciliationMissingId,
    specifier: '../missing-order-provider.js',
    operation: 'missingOrderProvider',
    bindings: [{ imported: 'missingOrderProvider', local: 'missingOrderProvider', typeOnly: false }],
  };
  reconciliationChange.refIds = [reconciliationMissingId];
  reconciliationDesign.revision += 1;
  reconciliationDesign.updatedAt = new Date().toISOString();
  const reconciliationFile = path.join(temp, 'reconciliation-search.cthru.json');
  await writeFile(reconciliationFile, JSON.stringify(reconciliationDesign));
  await session(async({ev, importFile}) => {
    await importFile(reconciliationFile);
    const search = await until(() => ev('document.querySelector("[data-reconciliation-kind=reference]")?.dataset.designReconciliationSearch'),
      'missing dependency reconciliation search');
    await ev('(()=>{const input=document.querySelector('+JSON.stringify('[data-design-reconciliation-search="'+CSSescape(search)+'"]')+');input.value="submitOrder";input.dispatchEvent(new Event("input",{bubbles:true}))})()');
    await until(() => ev('document.querySelector('+JSON.stringify('[data-design-reconciliation-status="'+CSSescape(search)+'"]')+')?.textContent.includes("repository match")'),
      'repository-wide dependency reconciliation candidates');
    assert.match(await ev('document.querySelector('+JSON.stringify('[data-design-binding="'+CSSescape(search)+'"]')+').innerText'), /submitOrder/,
      'A missing dependency can be relinked to a current reference outside the visible canvas');
  });
  await session(async ({ev, click}) => {
    await ev(`(() => { const input=document.querySelector('[data-design-edge-filter]');
      input.value='pagedOperation94'; input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await until(() => ev('document.querySelectorAll("[data-design-browse-edge]").length===1'),
      'large operation bundle search');
    await click('[data-design-browse-edge]');
    await until(() => ev('document.querySelector("[data-design-reference-selection]")?.textContent.includes("1–40 of 97")'),
      'first dependency page');
    assert.match(await ev('document.querySelector("[data-design-reference-count]").textContent'), /0 of 97 selected/,
      'A large connection requires an explicit scope instead of selecting every operation by default');
    assert.equal(await ev('document.querySelectorAll(".design-reference-row").length'), 40,
      'Design renders one bounded operation page');
    await click('[data-design-reference-page="next"]');
    await until(() => ev('document.querySelector("[data-design-reference-selection]")?.textContent.includes("41–80 of 97")'),
      'second dependency page');
    await ev(`(() => { const input=document.querySelector('[data-design-reference-filter]');
      input.value='pagedOperation94'; input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await until(() => ev('document.querySelectorAll(".design-reference-row").length===1'),
      'filtered dependency page');
    await click('.design-reference-row input[name="design-ref"]');
    assert.match(await ev('document.querySelector("[data-design-reference-count]").textContent'), /1 of 97 selected/);
    assert.ok(await ev('document.querySelector(".design-reference-counts").textContent.includes("97 editable occurrences")'));
    console.log('Paged and searched a 95-operation connection while keeping a precise selection.');
  }, { prepare: submitLargeOperationBundle });
  console.log('Saved a selectively redirected import. Restarting both the browser and the local service.');
  const originalCheckout = sharedCheckout.replace('submitOrder, readReceipt', 'readReceipt, submitOrder');
  await writeFile(checkoutPath, originalCheckout);
  await session(async({ev,click,action,form,importFile,expectConfirmation})=>{
    await importFile(draftFile);
    const proposed=await until(()=>ev('document.querySelector(".design-node.proposed")?.dataset.designNode'),'imported module');
    await click('[data-design-mode="current"]');
    const currentEdges = await ev('Array.from(document.querySelectorAll("[data-design-select-edge]"), e=>e.dataset.designSelectEdge)');
    let selectedReceipt;
    for (const id of currentEdges) {
      await click('[data-design-select-edge="'+CSSescape(id)+'"]');
      const refs = await ev('Array.from(document.querySelectorAll("input[name=design-ref]"), x=>({id:x.value,label:x.closest("th").textContent}))');
      selectedReceipt = refs.find(ref => ref.label.includes('readReceipt'))?.id;
      if (selectedReceipt) break;
    }
    assert.ok(selectedReceipt, 'Can keep receipt retrieval direct after reordering the named imports');
    await ev('for(const x of document.querySelectorAll("input[name=design-ref]")){x.checked=x.value==='+JSON.stringify(selectedReceipt)+';x.dispatchEvent(new Event("change",{bubbles:true}))}');
    await action('preserve-references');
    await form('preserve', {});
    await click('[data-design-mode="proposed"]');
    await action('add-dependency');
    await form('dependency',{sourceId:proposed,targetId:'file:storage%2Fstorage.js',type:'runtime-import',description:'Submit orders through the storage adapter.'});
    await form('intent',{status:'ready',objective:'keep receipt retrieval direct',preserve:'Keep receipt retrieval direct and run node check.mjs.'});
    await click('[data-design-select-node="'+CSSescape(proposed)+'"]');
    await ev('document.querySelector("textarea[name=scope]").value="Checkout and order submission"');
    await ev('document.querySelector("form[data-design-form=module] textarea[name=notes]").value="Pending inline module note"');
    const proposedParent = await ev('(()=>{const select=document.querySelector("form[data-design-form=module] select[name=parentId]");const option=Array.from(select.options).find(option=>/checkout/i.test(option.textContent));if(!option)throw Error("Checkout parent is missing");select.value=option.value;return option.value})()');
    await action('save-as');
    const names=await downloaded(2);
    const alternative=path.join(downloads,names.find(n=>path.join(downloads,n)!==draftFile));
    completeFile = alternative;
    const complete=JSON.parse(await readFile(alternative,'utf8'));
    assert.equal(complete.changes.length,3);
    const preserved = complete.changes.find(change => change.kind === 'preserve');
    assert.deepEqual(preserved.refIds, [selectedReceipt]);
    assert.equal(complete.baseline.refs[selectedReceipt].bindings[0].name, 'readReceipt');
    assert.equal(complete.status,'ready');
    assert.equal(complete.intent.objective,'keep receipt retrieval direct');
    assert.equal(complete.intent.scope,'Checkout and order submission');
    assert.equal(complete.modules[0].notes,'Pending inline module note');
    assert.equal(complete.modules[0].parentId,proposedParent, 'Save As includes an unsubmitted parent choice');
    assert.match(complete.intent.preserve,/receipt/);
    assert.notEqual(complete.id,JSON.parse(await readFile(draftFile,'utf8')).id);
    // This fixture service is intentionally top-level. The saved-byte assertion above
    // covers pending parent persistence without changing the later architecture target.
    delete complete.modules[0].parentId;
    complete.revision += 1;
    complete.updatedAt = new Date().toISOString();
    await writeFile(alternative, JSON.stringify(complete, null, 2));
    await action('prompt');
    await until(()=>ev('Array.from(document.querySelectorAll("textarea")).some(t=>t.value.includes("submitOrder") && t.value.includes("receipt"))'),'implementation handoff');
    await ev(`(() => {
      const notes = document.querySelector('textarea[name=notes]');
      notes.value = 'Keep receipt retrieval direct.';
      notes.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    assert.equal(await ev('!!document.querySelector(".design-prompt")'),false);
    assert.doesNotMatch(await ev('document.querySelector("[data-design-revision]").textContent'), /Evidence/);
    await action('prompt');
    await until(()=>ev('document.querySelector(".design-prompt textarea")?.value.includes("unsaved Cthru design")'),
      'an edited design cannot refer to a previously saved attachment');
    assert.equal(await ev('!!document.querySelector(".design-prompt [data-design-action=export]")'),true);
    expectConfirmation(/Discard the unsaved edits/, true);
    await importFile(draftFile);
    await until(()=>ev('document.querySelector("textarea[name=preserve]")?.value===""'),'independent first draft');
    assert.equal(await ev('!!document.querySelector(".design-prompt")'), false,
      'Opening another design clears the previous design prompt');
    assert.equal(JSON.parse(await readFile(alternative,'utf8')).changes.length,3);
    await click('[data-design-mode="proposed"]');
    await action('add-dependency');
    await form('dependency',{sourceId:'file:checkout%2Fcheckout.js',targetId:'',type:'unknown',
      description:'Destination still needs a design decision.'});
    const incomplete=await ev('window.__cthruDesign().changes.at(-1).id');
    await click('[data-design-select-change="'+CSSescape(incomplete)+'"]');
    await until(()=>ev('!!document.querySelector("form[data-design-form=edit-change]")'),'editable unfinished relationship');
    await form('edit-change',{targetId:'file:storage%2Fstorage.js',type:'api',inputs:'Order request',
      outputs:'Order result',preserve:'Keep receipt retrieval direct.'});
    const continued=await ev('window.__cthruDesign().changes.find(x=>x.id==='+JSON.stringify(incomplete)+')');
    assert.equal(continued.targetId,'file:storage%2Fstorage.js');
    assert.equal(continued.inputs,'Order request');
    assert.match(continued.preserve,/receipt retrieval/);
    console.log('Restored notes, layout and references. Save As preserved the first draft and the handoff included receipt retrieval.');
  });
  await mkdir(path.join(subject, 'services'));
  await writeFile(path.join(subject, 'services/order-service.js'), "export { submitOrder } from '../storage/storage.js';\n");
  const implementedCheckout = splitCheckout.replace(directOrders, "import { submitOrder } from '../services/order-service.js';");
  await writeFile(checkoutPath, implementedCheckout);
  const receiptsPass = () => assert.match(execFileSync(process.execPath, ['check.mjs'], {cwd:subject,encoding:'utf8'}), /receipt retrieval/);
  receiptsPass();
  const completedDesign = JSON.parse(await readFile(completeFile, 'utf8'));
  const serviceRequirementId = completedDesign.modules.find(module => module.path === 'services/order-service.js')?.id;
  assert.ok(serviceRequirementId, 'The completed design retains its proposed service requirement');
  const receiptRequirementId = completedDesign.changes.find(change => change.kind === 'preserve').id;
  const fingerprintReport = await runDesignCli(['verify', completeFile, '--repo', subject, '--confirm-repository']);
  const receiptRequirementFingerprint = fingerprintReport.results.find(item => item.id === receiptRequirementId)?.requirementFingerprint;
  assert.ok(receiptRequirementFingerprint, 'The verifier exposes a stable receipt requirement fingerprint');
  completedDesign.acceptanceChecks = [{
    id: 'acceptance:receipt-behavior', requirementId: receiptRequirementId,
    title: 'Receipt retrieval behavior remains unchanged', level: 'required',
    requirementFingerprint: receiptRequirementFingerprint,
    executionId: 'verification:checkout-browser', testCaseId: 'case:receipt-retrieval',
  }];
  completedDesign.revision += 1;
  completedDesign.updatedAt = new Date().toISOString();
  await writeFile(completeFile, JSON.stringify(completedDesign, null, 2));
  const assessedReport = await runDesignCli(['verify', completeFile, '--repo', subject, '--confirm-repository']);
  const assessmentPath = path.join(temp, 'service-assessment.json');
  const assessedFile = path.join(temp, 'receipt-specific-assessed.cthru.json');
  const addId = completedDesign.changes.find(change => change.kind === 'add').id;
  const assessment = {
    id:'assessment:order-service-responsibility', kind:'assessment', requirementId:serviceRequirementId,
    outcome:'supported', text:'The service forwards order submission to the storage adapter.',
    designId:assessedReport.designId, designRevision:assessedReport.designRevision,
    designFingerprint:assessedReport.designFingerprint, snapshotRevision:assessedReport.snapshotRevision,
    evidence:[{fileId:'file:services%2Forder-service.js',startLine:1,endLine:1}],
    createdAt:'2026-12-10T00:00:00.000Z',
  };
  if (assessedReport.stateRevision != null) assessment.stateRevision = assessedReport.stateRevision;
  const receiptEvidence = [
    {fileId:'file:checkout%2Fcheckout.js',startLine:2,endLine:2},
    {fileId:'file:checkout%2Fcheckout.js',startLine:8,endLine:10},
    {fileId:'file:storage%2Fstorage.js',startLine:10,endLine:12},
  ];
  const assessments = [assessment, {
    ...assessment, id:'assessment:submission-purpose', requirementId:addId,
    text:'The service re-exports submitOrder. Its storage implementation stores the order ID and total.',
    evidence:[...assessment.evidence,{fileId:'file:storage%2Fstorage.js',startLine:3,endLine:7}],
  }, {
    ...assessment, id:'assessment:receipt-objective', requirementId:'intent:objective',
    text:'Checkout still imports readReceipt directly from Storage and calls it with the receipt ID.', evidence:receiptEvidence,
  }, {
    ...assessment, id:'assessment:receipt-preservation', requirementId:'intent:preserve',
    text:'The receipt lookup remains direct. The executed Checkout check asserts the missing and saved receipt cases.',
    evidence:[...receiptEvidence,{fileId:'file:check.mjs',startLine:4,endLine:7}],
  }];
  for (const [i, item] of assessments.entries()) {
    await writeFile(assessmentPath, JSON.stringify(item));
    const output = i === assessments.length - 1 ? assessedFile : path.join(temp, 'assessed-'+i+'.cthru.json');
    await runDesignCli(['attach', completeFile, assessmentPath, '--repo', subject, '--confirm-repository', '--out', output]);
    completeFile = output;
  }
  // Implement only the saved redirect in this disposable subject, then check the
  // actual browser report before and after a passing-but-regressed implementation.
  await session(async({ev, click, action, importFile, workspace}) => {
    await importFile(completeFile);
    await until(async () => {
      const report = await ev('document.querySelector(".design-report")?.innerText');
      if (report && !report.includes('Structural progress · 100%')) throw Error(report);
      return report;
    }, 'all Checkout requirements, including purpose and objective');
    assert.match(await ev('document.querySelector(".design-report").innerText'), /Evidence verdict · Verified/);
    const verifiedRows = await ev(`Array.from(document.querySelectorAll('.design-report .dependency-comparison tbody tr'),
      row => [row.querySelector('th').textContent, row.querySelector('.dependency-verification').textContent])`);
    for (const operation of ['submitOrder', 'readReceipt']) {
      assert.ok(verifiedRows.some(([label, status]) => label.includes(operation) && /implemented/i.test(status)),
        'Verification identifies the checked route for ' + operation + ' ' + JSON.stringify(verifiedRows));
    }
    const acceptanceText = await ev('document.querySelector(".design-acceptance").innerText');
    assert.match(acceptanceText, /Receipt retrieval behavior remains unchanged/);
    assert.match(acceptanceText, /IMPLEMENTED/);
    await click('[data-design-replace-check="acceptance:receipt-behavior"]');
    assert.equal(await ev('document.querySelector("[data-design-acceptance-submit]").textContent'), 'Replace linked evidence');
    assert.equal(await ev('document.querySelector("form[data-design-form=acceptance] [name=evidenceKind]").value'), 'behavior');
    await ev('document.querySelector("form[data-design-form=acceptance]").requestSubmit()');
    await until(() => ev('document.querySelector(".design-acceptance")?.innerText.includes("IMPLEMENTED")'),
      'replacement acceptance evidence');
    const replacedAcceptance = await ev('window.__cthruDesign().acceptanceChecks.find(check=>check.id==="acceptance:receipt-behavior")');
    assert.equal(replacedAcceptance.evidenceKind, 'behavior');
    assert.equal(replacedAcceptance.requirementFingerprint, receiptRequirementFingerprint,
      'Replacing evidence keeps the current requirement fingerprint');
    await action('review-changes');
    await until(() => ev('document.querySelector("#dialog[open]")?.innerText.includes("Design verification")'), 'shared change review from Design');
    const sharedReview = await ev('document.querySelector("#dialog[open]").innerText');
    assert.match(sharedReview, /verified/i);
    assert.match(sharedReview, /Receipt retrieval behavior remains unchanged[\s\S]*implemented/i);
    await click('#dialog [data-action=close]');
    const previousWorkspace = process.env.CTHRU_WORKSPACE;
    process.env.CTHRU_WORKSPACE = path.join(temp, 'workspace');
    let cliReview;
    try {
      cliReview = await runDesignCli(['verify', completeFile, '--repo', subject, '--confirm-repository']);
    } finally {
      if (previousWorkspace === undefined) delete process.env.CTHRU_WORKSPACE;
      else process.env.CTHRU_WORKSPACE = previousWorkspace;
    }
    assert.equal(cliReview.evidenceVerdict.status, 'verified');
    assert.equal(cliReview.acceptanceChecks.find(item => item.id === 'acceptance:receipt-behavior')?.status,
      'implemented', 'browser and CLI use the same requirement-specific evidence verdict');
    assert.match(await ev('document.querySelector(".design-report").innerText'), /submitOrder/);
    assert.doesNotMatch(await ev('document.querySelector(".design-agent-result").textContent'), /Needs refresh/);
    const proposedSelector = await until(() => ev('Array.from(document.querySelectorAll("[data-design-select-node]"),node=>node).find(node=>node.textContent.includes("Order Service"))?.dataset.designSelectNode'), 'verified Order Service node');
    await click('[data-design-select-node="' + CSSescape(proposedSelector) + '"]');
    const selectedBeforeEvidence = await ev('document.querySelector(".design-selection-inspector h3")?.textContent');
    const verifiedEvidenceExpression = 'document.querySelector(' +
      JSON.stringify('[data-design-result="'+CSSescape(addId)+'"]') + ')?.closest("li")?.querySelector("[data-design-source]")';
    const verifiedEvidence = await until(() => ev(verifiedEvidenceExpression + '?.outerHTML'), 'verified dependency evidence link');
    assert.match(verifiedEvidence, /submitOrder|checkout\.js/);
    await ev(verifiedEvidenceExpression + '.click()');
    await until(() => ev('document.querySelector("#dialog[open] .source-code")?.innerText.includes("submitOrder")'), 'verified dependency source');
    assert.equal(await ev('document.querySelector("#dialog .source-code>div:first-child>span")?.textContent'), '1');
    await click('#dialog [data-action=close]');
    assert.equal(await ev('document.querySelector(".design-selection-inspector h3")?.textContent'), selectedBeforeEvidence,
      'Opening verified source evidence preserves the design selection');
    await ev('document.querySelector(".design-agent-result")?.closest("details")?.setAttribute("open","")');
    const assessmentEvidence = await until(() => ev('document.querySelector(".design-agent-result [data-design-source]")?.textContent'), 'agent assessment evidence link');
    assert.match(assessmentEvidence, /services\/order-service\.js:1/);
    await click('.design-agent-result [data-design-source]');
    await until(() => ev('document.querySelector("#dialog[open] .source-code")?.innerText.includes("export { submitOrder }")'), 'agent-cited source');
    await click('#dialog [data-action=close]');
    assert.equal(await ev('document.querySelector(".design-selection-inspector h3")?.textContent'), selectedBeforeEvidence,
      'Opening agent evidence preserves the active design and selection');
    const state = workspace.state();
    await workspace.saveRule([
      'id: unrelated-docs-rule',
      'title: Keep documentation focused',
      'requirement: Documentation should remain focused.',
      'categories: [Prose]',
      'scope:',
      '  include: [docs/**]',
      '  exclude: []',
      'rationale: This unrelated rule exercises targeted design-assessment freshness.',
    ].join('\n'), null, null, state.stateRevision);
    await click('[data-action=refresh]');
    await until(() => ev('document.querySelector("#notice")?.innerText.includes("Loaded saved analysis and workspace rules")'),
      'workspace refresh after unrelated rule edit');
    const assessmentAfterRule = await until(() => ev('document.querySelector(".design-agent-result")?.textContent'),
      'the imported assessment in the refreshed verification report');
    assert.doesNotMatch(assessmentAfterRule, /Needs refresh/,
      'An unrelated rule edit does not invalidate cited design evidence');
    await until(() => ev('!!document.querySelector(".design-governance [name=ruleId][value=unrelated-docs-rule]")'),
      'new Poteto rule in design governance');
    await ev('(()=>{const details=document.querySelector(".design-governance");details.open=true;const box=details.querySelector("[name=ruleId][value=unrelated-docs-rule]");box.checked=true;box.dispatchEvent(new Event("change",{bubbles:true}));const reason=details.querySelector("[data-exception-rule=unrelated-docs-rule]");reason.value="The Checkout acceptance fixture has no documentation scope.";reason.dispatchEvent(new Event("input",{bubbles:true}))})()');
    await action('rescan');
    await until(() => ev('!!document.querySelector(".design-report")'), 'verification after governance edit');
    await action('checkpoint');
    const beforeVerifiedSave = new Set(await readdir(downloads));
    await action('save');
    const verifiedNames = await until(async() => {
      const names = (await readdir(downloads)).filter(name => name.endsWith('.cthru.json') && !beforeVerifiedSave.has(name));
      return names.length ? names : null;
    }, 'verified design download');
    verifiedFile = path.join(downloads, verifiedNames[0]);
    const verified = JSON.parse(await readFile(verifiedFile, 'utf8'));
    assert.equal(verified.intent.objective, 'keep receipt retrieval direct');
    assert.ok(verified.verification?.verifiedAt);
    assert.equal(verified.agentResults[0].assessmentFingerprint.startsWith('sha256:'), true);
    assert.deepEqual(verified.governance.ruleIds, ['unrelated-docs-rule']);
    assert.equal(verified.governance.exceptions[0].reason,
      'The Checkout acceptance fixture has no documentation scope.');
    await writeFile(checkoutPath, originalCheckout);
    receiptsPass();
    await action('rescan');
    await until(() => ev('document.querySelector(".design-report")?.innerText.includes("Architectural drift")'), 'regressed order route');
    assert.doesNotMatch(await ev('document.querySelector(".design-report")?.innerText'), /Evidence verdict · Verified/,
      'architectural drift prevents a false verified verdict even when receipt behavior still passes');
    await ev('(()=>{const p=document.querySelector("[data-design-purpose]");p.value="follow-up";p.dispatchEvent(new Event("change",{bubbles:true}))})()');
    await action('prompt');
    await until(() => ev('Array.from(document.querySelectorAll("textarea")).some(t=>t.value.includes("follow-up") && t.value.includes("submitOrder"))'), 'targeted follow-up');
    console.log('Verified the implementation in Chrome, preserved receipt retrieval, detected the restored order import and generated its follow-up.');
  }, { prepare: async workspace => {
    const verificationState = workspace.state();
    await workspace.importVerification({
      schemaVersion: 1, id: 'verification:checkout-browser',
      repositoryId: verificationState.repositoryId,
      snapshotRevision: verificationState.snapshot.revision,
      stateRevision: verificationState.stateRevision,
      command: 'node check.mjs', status: 'passed', scope: { nodeId: 'repository' },
      summary: 'Checkout order and receipt behavior passed in the disposable acceptance fixture.',
      testCases: [{
        id: 'case:receipt-retrieval', title: 'receipt retrieval behavior',
        fileId: 'file:check.mjs', status: 'passed', startLine: 4, endLine: 7,
      }],
    });
  } });
  // Keep the implemented route but break Storage's receipt result in the disposable checkout.
  const storagePath = path.join(subject, 'storage/storage.js');
  const goodStorage = await readFile(storagePath, 'utf8');
  const brokenStorage = goodStorage.replace('return receipts.get(id) ?? null;', 'return receipts.get(id)?.total ?? null;');
  assert.notEqual(brokenStorage, goodStorage);
  await writeFile(checkoutPath, implementedCheckout);
  await writeFile(storagePath, brokenStorage);
  const failure = spawnSync(process.execPath, ['check.mjs'], {cwd:subject, encoding:'utf8'});
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /AssertionError/);
  assert.match(failure.stderr, /check\.mjs:6:/, 'The saved receipt assertion actually failed');
  const failedFile = path.join(temp, 'failed-receipt.cthru.json');
  const failedDesign = JSON.parse(await readFile(verifiedFile, 'utf8'));
  failedDesign.acceptanceChecks[0].executionId = 'verification:failed-receipt';
  failedDesign.revision++;
  await writeFile(failedFile, JSON.stringify(failedDesign));
  await session(async({ev, click, importFile, action}) => {
    await importFile(failedFile);
    await until(() => ev('document.querySelector(".design-report")?.innerText.includes("Evidence verdict · Conflicting")'), 'failed receipt evidence');
    const failure = await ev('document.querySelector(".design-report [role=alert]")?.innerText');
    assert.match(failure, /failed\. The direct import is intact\./);
    const choice = 'document.querySelector(".design-acceptance select[name=execution]")';
    const linked = encodeURIComponent('verification:failed-receipt') + '/' + encodeURIComponent('case:receipt-retrieval');
    assert.equal(await ev(choice + '.options.length'), 41, 'Choose later plus one bounded page');
    await click('[data-design-replace-check="acceptance:receipt-behavior"]');
    assert.equal(await ev(choice + '.value'), linked, 'A linked failure stays selected outside page one');
    await click('[data-case-next]');
    const evidenceCount = 'document.querySelector("[data-case-count]").innerText';
    await until(() => ev(evidenceCount + '.startsWith("41–")'), 'the last evidence page');
    assert.equal(await ev(evidenceCount), '41–44 of 44 choices', 'Both the passing and failing runs remain available');
    assert.equal(await ev(choice + '.value'), linked);
    await ev(`(() => { const input=document.querySelector('[data-case-search]');
      input.value='receipt retrieval behavior'; input.dispatchEvent(new Event('input', {bubbles:true})); })()`);
    await until(() => ev(evidenceCount + '.startsWith("1–")'), 'filter recorded cases');
    assert.equal(await ev(evidenceCount), '1–2 of 2 choices', 'Find the same case in each run');
    assert.equal(await ev(choice + '.value'), linked);
    await click('[data-design-cancel-replace]');
    assert.equal(await ev(evidenceCount), '1–40 of 44 choices', 'Cancel clears the search and restores page one');
    assert.equal(await ev(choice + '.value'), '');
    assert.match(failure, /Expected outcome[\s\S]*Saved order object[\s\S]*Observed outcome[\s\S]*Only its numeric total/);
    await action('follow-up');
    const prompt = await until(() => ev('document.querySelector(".design-prompt textarea")?.value'), 'receipt repair prompt');
    assert.match(prompt, /Expected outcome.*Saved order object.*Observed outcome.*Only its numeric total/);
    assert.match(prompt, /receipt retrieval behavior.*failed.*case:receipt-retrieval.*node check.mjs/i);
    assert.match(prompt, /Required acceptance checks passed: 0 of 1/);
    assert.match(prompt, /Keep these direct dependencies[\s\S]*readReceipt/);
    assert.doesNotMatch(prompt, /no applicable changes remain/i);
    console.log('The direct receipt dependency survived. A real failed receipt assertion appeared in the browser follow-up prompt with its case and command.');
  }, {prepare: async workspace => {
    const state = workspace.state();
    await workspace.importVerification({
      schemaVersion:1, id:'verification:failed-receipt', repositoryId:state.repositoryId,
      snapshotRevision:state.snapshot.revision, stateRevision:state.stateRevision,
      scope:{nodeId:'repository'}, command:'node check.mjs', status:'failed', exitCode:failure.status,
      summary:'The receipt assertion expected the saved order and received only its total.',
      // Synthetic skipped entries put the real failed assertion on a later page.
      testCases:[...Array.from({ length: 40 }, (_, index) => ({
        id: 'case:padding-' + index, title: 'Synthetic skipped case ' + index, status: 'skipped', fileId: 'file:check.mjs',
      })), {id:'case:receipt-retrieval', title:'receipt retrieval behavior', fileId:'file:check.mjs',
        startLine:6, endLine:6, status:'failed',
        expected:'Saved order object', observed:'Only its numeric total'}],
    });
  }});
  await writeFile(storagePath, goodStorage);
  await writeFile(checkoutPath, originalCheckout);
  await session(async ({ev, click, realClick, action, form, chooseFile}) => {
    const edgeIds = await ev('[...new Set(Array.from(document.querySelectorAll("[data-design-select-edge]"), edge => edge.dataset.designSelectEdge))]');
    let orderRef;
    let receiptRef;
    let selectedRoute;
    for (const id of edgeIds) {
      await click('[data-design-select-edge="' + CSSescape(id) + '"]');
      const operations = await ev(`Array.from(document.querySelectorAll('[data-plan-id]'), button => ({
        id: button.dataset.planId, label: button.textContent
      }))`);
      orderRef = operations.find(item => item.label.includes('submitOrder'))?.id;
      receiptRef = operations.find(item => item.label.includes('readReceipt'))?.id;
      if (orderRef && receiptRef) { selectedRoute = id; break; }
    }
    assert.ok(orderRef && receiptRef, 'The one-step insertion starts from the two-operation Checkout route');
    await realClick('text[data-design-select-edge="' + CSSescape(selectedRoute) + '"]');
    assert.match(await ev('document.querySelector(".design-selection-inspector h3").textContent'), /checkout.*storage/i,
      'The visible route label selects the wire it names');
    await realClick('[data-plan-id="' + CSSescape(orderRef) + '"]');
    assert.deepEqual(await ev('Array.from(document.querySelectorAll("input[name=design-ref]:checked"), input => input.value)'),
      [orderRef], 'Clicking an operation label selects only that underlying dependency');
    await realClick('[data-design-action="insert-module"]');
    const preview = await ev('document.querySelector("form[data-design-form=insert-module]").innerText');
    assert.match(preview, /Affected operations[\s\S]*submitOrder/);
    assert.match(preview, /Stays direct[\s\S]*readReceipt/);
    assert.deepEqual(await ev('Array.from(document.querySelectorAll("form[data-design-form=insert-module] input[name=refId]:checked"), input => input.value)'),
      [orderRef], 'The insertion form keeps the single operation selected on the connection');
    await form('insert-module', {
      name: 'Order Service', path: 'services/order-service.js',
      responsibility: 'Receive order submissions before they reach Storage.',
      description: 'Route only order submission through the service.',
    });
    const inserted = await ev('window.__cthruDesign()');
    const service = inserted.modules.find(module => module.name === 'Order Service');
    const originalTarget = inserted.baseline.refs[orderRef].targetId;
    assert.ok(service, 'Insert module creates the planned boundary');
    assert.deepEqual(inserted.changes.map(change => [change.kind, change.refIds, change.sourceId, change.targetId]), [
      ['redirect', [orderRef], undefined, service.id],
      ['add', [], service.id, originalTarget],
    ]);
    assert.equal(inserted.changes[1].type, 'unknown', 'The second leg remains explicit but does not invent a mechanism');
    assert.equal(inserted.changes.some(change => change.refIds.includes(receiptRef)), false,
      'Receipt retrieval stays direct');
    const comparisonFile = path.join(temp, 'insert-module-alternative.cthru.json');
    await writeFile(comparisonFile, JSON.stringify(inserted, null, 2));
    await action('undo');
    assert.deepEqual(await ev('({modules:window.__cthruDesign().modules.length,changes:window.__cthruDesign().changes.length})'),
      {modules:0, changes:0}, 'One Undo removes both route legs and the new module');
    await chooseFile('compare-file', comparisonFile);
    const comparison = await until(() => ev('document.querySelector(".design-alternative-comparison")?.innerText'),
      'browser alternative comparison');
    assert.match(comparison, /Added · Order Service/);
    assert.match(comparison, /Architecture changes/);
    assert.deepEqual(await ev('({modules:window.__cthruDesign().modules.length,changes:window.__cthruDesign().changes.length})'),
      {modules:0, changes:0}, 'Comparing an alternative does not replace the active draft');
    await action('close-comparison');
    console.log('Inserted a module on one operation, preserved receipt retrieval, undid it atomically and compared the saved alternative.');
  }, { explore: async ({ ev, realClick }) => {
    const row = await ev(`[...document.querySelectorAll('.connections .edge-row-main')]
      .find(button => button.textContent.includes('submitOrder') && button.textContent.includes('readReceipt'))?.dataset.id`);
    assert.ok(row, 'Checkout has one import statement with two named operations');
    await realClick('.connections .edge-row-main[data-id="' + CSSescape(row) + '"]');
    const target = await until(() => ev(`[...document.querySelectorAll('.inspector tr[data-dependency-id]')]
      .find(tr => tr.querySelector('.dependency-operation')?.textContent === 'readReceipt')
      ?.querySelector('[data-action=design-connection]')?.dataset.id`), 'Plan this operation for readReceipt');
    await realClick('.inspector [data-action=design-connection][data-id="' + CSSescape(target) + '"]');
    await until(() => ev('!!document.querySelector("input[name=design-ref]:checked")'), 'receipt plan');
    assert.deepEqual(await ev('Array.from(document.querySelectorAll("input[name=design-ref]:checked"), el => el.value)'),
      [target], 'Plan this operation excludes submitOrder even in a shared import statement');
  }});
  await session(async({ev, importFile, expectConfirmation, action}) => {
    const initialStages = await ev('Array.from(document.querySelectorAll("select[name=status] option"), option => option.textContent)');
    assert.deepEqual(initialStages, ['Draft', 'Ready', 'Implementing'],
      'new designs offer author workflow stages rather than evidence verdicts');
    const old = JSON.parse(await readFile(completeFile, 'utf8'));
    old.status = 'verified';
    delete old.baseline.repository.localId;
    old.baseline.snapshotRevision = 'sha256:older-checkout-snapshot';
    const legacyPath = path.join(temp, 'portable-layout-only.cthru.json');
    await writeFile(legacyPath, JSON.stringify(old));
    const name = () => ev('document.querySelector(".design-name")?.value');
    const originalName = await name();
    expectConfirmation(/same package layout/, false);
    await importFile(legacyPath);
    await until(() => ev('!document.querySelector(".design-node.proposed")'), 'cancelled comparison');
    assert.equal(await name(), originalName);
    expectConfirmation(/same package layout/, true);
    await importFile(legacyPath);
    await until(() => ev('!!document.querySelector(".design-node.proposed")'), 'explicitly matched older design');
    const legacyStages = await ev('Array.from(document.querySelectorAll("select[name=status] option"), option => option.textContent)');
    assert.ok(legacyStages.includes('Verified · legacy saved stage'));
    assert.equal(legacyStages.includes('Partial'), false,
      'legacy verdict-like stages remain readable but are not offered for a new author choice');
    await action('prompt');
    await until(() => ev('Array.from(document.querySelectorAll("textarea")).some(t=>t.value.includes("submitOrder"))'), 'confirmed prompt');
  });
  await session(async({ ev, click, action, send, expectConfirmation }) => {
    await action('add-dependency');
    const input = '[data-design-endpoint-search=targetId]';
    const endpoint = '[data-design-endpoint-select=targetId]';
    const status = '[data-design-endpoint-status=targetId]';
    const search = term => ev(`(()=>{const input=document.querySelector(${JSON.stringify(input)});input.value=${JSON.stringify(term)};input.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    await search('node:path');
    await until(() => ev(`document.querySelector('${endpoint} option[value="external:node:path"]') && document.querySelector('${status}').textContent.includes('repository match')`), 'external endpoint');
    await search('branchLeaf');
    await until(() => ev(`document.querySelector('${status}').textContent.includes("1–30 of 47")`), 'first endpoint page');
    await click('[data-endpoint-pages=targetId] [data-endpoint-page=next]');
    await until(() => ev(`document.querySelector('${status}').textContent.includes("31–47 of 47") && document.querySelector('${endpoint}').textContent.includes("branchLeaf46")`), 'later endpoint options');
    await click('[data-endpoint-pages=targetId] [data-endpoint-page=previous]');
    await until(() => ev(`document.querySelector('${status}').textContent.includes("1–30 of 47")`), 'previous endpoint page');
    await action('cancel-form');
    await action('save');
    await until(() => ev('document.querySelector(".design-save-state").textContent.startsWith("Download requested")'), 'requested draft download');
    await ev('(()=>{const e=document.querySelector("textarea[name=objective]");e.focus();e.value="Keep receipt retrieval direct after a reload.";e.dispatchEvent(new Event("input",{bubbles:true}));})()');
    assert.match(await ev('document.querySelector(".design-save-state").textContent'), /Unsaved changes/);
    expectConfirmation(/^$/, true);
    expectConfirmation(/Continue the locally recovered design/, true);
    await send('Page.reload');
    await until(() => ev('performance.getEntriesByType("navigation")[0]?.type === "reload" && document.querySelector("textarea[name=objective]")?.value === "Keep receipt retrieval direct after a reload."'), 'recovered field before blur');
    console.log('Recovered typing on immediate reload and paged to external and previously hidden endpoints.');
  }, { prepare: async workspace => {
    await writeFile(path.join(subject, 'unused/many.js'), "import 'node:path';\n" +
      Array.from({length:47}, (_, i) => 'export function branchLeaf'+String(i).padStart(2,'0')+'() {}').join('\n'));
    await workspace.scan(subject);
  } });

  const lifecycleSources = [
    path.join(subject, 'checkout/checkout.js'),
    path.join(subject, 'storage/storage.js'),
    path.join(subject, 'services/order-service.js'),
  ];
  const lifecycleSourceBefore = await Promise.all(lifecycleSources.map(file => readFile(file, 'utf8')));
  const existingDownloads = new Set((await readdir(downloads)).filter(name => name.endsWith('.cthru.json')));
  await session(async({ ev, click, action, form, importFile }) => {
    await action('add-module');
    await form('new-module', {
      name: 'Billing draft', path: 'services/billing',
      responsibility: 'Prepare checkout charges.', notes: 'First half of the planned boundary.',
    });
    const billing = await until(() => ev(`Array.from(document.querySelectorAll('.design-node.proposed'))
      .find(node => node.textContent.includes('Billing draft'))?.dataset.designNode`), 'billing draft module');
    await action('add-module');
    await form('new-module', {
      name: 'Order draft', path: 'services/orders',
      responsibility: 'Coordinate order submission.', notes: 'Second half of the planned boundary.',
    });
    const orders = await until(() => ev(`Array.from(document.querySelectorAll('.design-node.proposed'))
      .find(node => node.textContent.includes('Order draft'))?.dataset.designNode`), 'order draft module');

    await action('combine-modules');
    await until(() => ev('!!document.querySelector("form[data-design-form=combine-modules]")'), 'combine modules form');
    await ev(`(()=>{const ids=${JSON.stringify([billing, orders])}; for(const id of ids){
      const box=Array.from(document.querySelectorAll('form[data-design-form="combine-modules"] [name="moduleId"]'))
        .find(input=>input.value===id); if(!box) throw Error('Missing module '+id); if(!box.checked) box.click(); }})()`);
    assert.equal(await ev(`document.querySelectorAll('form[data-design-form="combine-modules"] [name="moduleId"]:checked').length`), 2);
    await form('combine-modules', {
      targetId: '__new__', name: 'Commerce service', path: 'services/commerce',
      responsibility: 'Own checkout charging and order submission.',
      preserve: 'Keep receipt retrieval direct.',
      description: 'Unify two planned service boundaries before implementation.',
    });
    const commerce = await until(() => ev(`Array.from(document.querySelectorAll('.design-node.proposed'))
      .find(node => node.textContent.includes('Commerce service'))?.dataset.designNode`), 'combined module');
    let design = await ev('window.__cthruDesign()');
    assert.deepEqual(design.changes.find(change => change.kind === 'combine-modules').moduleIds.sort(), [billing, orders].sort());
    assert.equal(design.changes.find(change => change.kind === 'combine-modules').targetId, commerce);

    await action('undo');
    design = await ev('window.__cthruDesign()');
    assert.equal(design.changes.some(change => change.kind === 'combine-modules'), false,
      'Undo should remove the combined-boundary change. Current changes: ' + design.changes.map(change => change.kind).join(', '));
    assert.equal(await ev(`Array.from(document.querySelectorAll('.design-node.proposed'), node=>node.textContent)
      .filter(text=>text.includes('Billing draft')||text.includes('Order draft')).length`), 2);
    await action('redo');
    await until(() => ev(`window.__cthruDesign().changes.some(change=>change.kind==='combine-modules')`), 'redo module combination');

    await ev(`(()=>{const input=document.querySelector('.design-name');input.value='Module lifecycle acceptance';
      input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await action('save');
    const names = await downloaded(existingDownloads.size + 1);
    const lifecycleName = names.find(name => !existingDownloads.has(name));
    const lifecycleFile = path.join(downloads, lifecycleName);
    const portable = JSON.parse(await readFile(lifecycleFile, 'utf8'));
    assert.equal(portable.changes.find(change => change.kind === 'combine-modules').targetId, commerce);
    assert.match(portable.intent.preserve + portable.changes.map(change => change.preserve).join(' '), /receipt retrieval direct/i);
    await action('close');
    await importFile(lifecycleFile);
    await until(() => ev(`window.__cthruDesign().changes.some(change=>change.kind==='combine-modules')`), 'reopened module combination');
    await until(() => ev(`Array.from(document.querySelectorAll('.design-node.proposed'))
      .some(node=>node.textContent.includes('Commerce service'))`), 'reopened combined module');

    await click('[data-design-mode=current]');
    const observedStorage = await until(() => ev(`Array.from(document.querySelectorAll('.design-node:not(.proposed)'))
      .find(node=>node.textContent.toLowerCase().includes('storage'))?.dataset.designNode`), 'observed storage module');
    await click('[data-design-select-node="' + CSSescape(observedStorage) + '"]');
    await action('retire-module');
    await form('retire-module', {
      description: 'Fold the old storage boundary into the new ownership model.',
      preserve: 'Keep receipt retrieval behavior available.',
    });
    assert.equal(await ev(`!!document.querySelector('[data-design-node="${CSSescape(observedStorage)}"]')`), false,
      'Proposed view removes the observed boundary');
    await click('[data-design-mode=current]');
    assert.equal(await ev(`!!document.querySelector('[data-design-node="${CSSescape(observedStorage)}"]')`), true,
      'Current view keeps the observed boundary');
    assert.equal(await ev('document.querySelector("[data-design-mode=current]").getAttribute("aria-pressed")'), 'true');
    await action('add-module');
    await form('new-module', {
      name: 'Temporary draft', path: 'services/temporary', responsibility: 'Explore a discarded alternative.', notes: '',
    });
    const temporary = await until(() => ev(`Array.from(document.querySelectorAll('.design-node.proposed'))
      .find(node=>node.textContent.includes('Temporary draft'))?.dataset.designNode`), 'temporary draft module');
    await action('remove-module');
    await until(() => ev('!!document.querySelector("form[data-design-form=discard-module]")'), 'delete draft confirmation');
    await form('discard-module', {});
    assert.equal(await ev(`window.__cthruDesign().modules.some(module=>module.id===${JSON.stringify(temporary)})`), false);
    await action('undo');
    await until(() => ev(`window.__cthruDesign().modules.some(module=>module.id===${JSON.stringify(temporary)})`), 'undo draft deletion');
    await action('redo');
    assert.equal(await ev(`window.__cthruDesign().modules.some(module=>module.id===${JSON.stringify(temporary)})`), false);
    console.log('Combined and reopened planned modules, compared an observed retirement, and safely deleted a draft module.');
  });
  // Substitute only the chooser. Chrome provides real file handles in its
  // isolated, origin-private directory. No file on the user's desktop is used.
  await session(async ({ev, action}) => {
    await ev(`(async () => {
      const dir = await navigator.storage.getDirectory();
      const handle = await dir.getFileHandle('Plan.cthru.json', { create: true });
      window.showSaveFilePicker = async () => handle;
      window.showOpenFilePicker = async () => [handle];
      window.testHandle = handle;
    })()`);
    await action('save');
    const saved = 'document.querySelector(".design-save-state").textContent.includes("Saved · Plan.cthru.json")';
    await until(() => ev(saved), 'native Save');
    const disk = 'testHandle.getFile().then(file => file.text())';
    assert.equal(JSON.parse(await ev(disk)).schemaVersion, 1);
    await action('open');
    await until(() => ev('!!document.querySelector(".design-report")'), 'native Open');
    await ev(`(async () => {
      const input = document.querySelector('.design-name');
      input.value = 'Keep my changes';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const writer = await testHandle.createWritable();
      await writer.write('edited outside Cthru');
      await writer.close();
    })()`);
    await action('save');
    await until(() => ev('document.querySelector("#notice").textContent.includes("changed outside Cthru")'), 'external edit protection');
    assert.equal(await ev(disk), 'edited outside Cthru');
    assert.equal(await ev('document.querySelector(".design-name").value'), 'Keep my changes');
    console.log('Chrome file handles saved, reopened and protected an externally edited design.');
  });
  assert.deepEqual(
    await Promise.all(lifecycleSources.map(file => readFile(file, 'utf8'))),
    lifecycleSourceBefore,
    'Architecture module editing leaves repository source unchanged',
  );
} finally {
  if (process.argv.includes('--keep')) {
    console.log('Browser artifacts:',temp);
    if (verifiedFile) console.log('Receipt-specific verified design:', verifiedFile);
  }
  // Chrome can keep its Crashpad metrics file open briefly after the browser
  // process exits on Windows. Give those helpers time to release the profile.
  else await rm(temp,{recursive:true,force:true,maxRetries:15,retryDelay:250});
}

function CSSescape(value) { return value.replaceAll('\\','\\\\').replaceAll('"','\\"'); }
