import assert from 'node:assert/strict';
import test from 'node:test';

import {extractDiagramFacts} from '../src/analysis/diagram-facts.js';

const file = (path, symbols = []) => ({id:'file:' + encodeURIComponent(path), path, symbols});

test('class diagrams preserve explicit members and heritage with source evidence', () => {
  const source = [
    'interface Store { get(id: string): string }',
    'class Base {}',
    'class Checkout extends Base implements Store {',
    '  private token: string;',
    '  get(id: string): string { return id }',
    '}',
  ].join('\n');
  const subject = file('src/model.ts', [
    {id:'symbol:store',name:'Store',kind:'interface',startLine:1,endLine:1},
    {id:'symbol:base',name:'Base',kind:'class',startLine:2,endLine:2},
    {id:'symbol:checkout',name:'Checkout',kind:'class',startLine:3,endLine:6},
  ]);
  const [diagram] = extractDiagramFacts({kind:'class',file:subject,text:source});
  assert.equal(diagram.nodes.find(node => node.label === 'Checkout').refId, 'symbol:checkout');
  assert.deepEqual(diagram.edges.map(edge => edge.label), ['extends','implements']);
  assert.notEqual(diagram.edges[0].id, diagram.edges[1].id);
  assert.match(diagram.nodes.find(node => node.label === 'Checkout').members.join('\n'), /- token: string/);
  assert.deepEqual(diagram.edges[0].evidence[0], {fileId:subject.id,startLine:3,endLine:3});
});

test('class diagrams leave external parent declaration kinds unproven', () => {
  const [diagram] = extractDiagramFacts({
    kind:'class',
    file:file('src/child.ts'),
    text:'import type { Parent } from "./parent.js"; export interface Child extends Parent { value: number }',
  });

  const parent = diagram.nodes.find(node => node.label === 'Parent');
  assert.equal(parent.kind, 'external-type');
  assert.match(parent.detail, /kind has not been verified/i);
  assert.deepEqual(diagram.edges.map(edge => [edge.label, edge.target]), [['extends', parent.id]]);
});

test('UML distinguishes optional members from optional parameters', () => {
  const [diagram] = extractDiagramFacts({kind:'class', file:file('options.ts'), text:`
    interface Options {
      port: number;
      limit?: number;
      onReady?(): void;
      onError?(reason?: string): void;
    }
    class Defaults { protected limit?: number; }`});
  assert.deepEqual(diagram.nodes[0].members, [
    '+ port: number', '+ limit?: number', '+ onReady?(): void', '+ onError?(reason?: string): void',
  ]);
  assert.deepEqual(diagram.nodes[1].members, ['# limit?: number']);
});

test('UML keeps static ownership, accessors, readonly properties and callable signatures', () => {
  const [diagram] = extractDiagramFacts({kind:'class', file:file('jobs.ts'), text:`
    class Job {
      static run() {}
      run() {}
      get ready(): boolean { return true; }
      set ready(value: boolean) {}
      private static readonly key = "never-copy-this";
    }
    interface Reader {
      readonly id: number;
      (value: number): string;
    }`});
  assert.deepEqual(diagram.nodes[0].members, [
    '+ static run()', '+ run()', '+ get ready(): boolean', '+ set ready(value: boolean)', '- static readonly key',
  ]);
  assert.deepEqual(diagram.nodes[1].members, ['+ readonly id: number', '+ (value: number): string']);
});

test('class diagrams distinguish native private members from public and protected members', () => {
  const [js] = extractDiagramFacts({kind:'class', file:file('vault.mjs'), text:`
    export class Vault {
      #secret = 1;
      #read() { return this.#secret; }
      reveal() { return this.#read(); }
    }`});
  assert.deepEqual(js.nodes[0].members, ['- #secret', '- #read()', '+ reveal()']);

  const [ts] = extractDiagramFacts({kind:'class', file:file('vault.ts'), text:`
    class Vault {
      private value: number;
      protected read() { return this.value; }
      public reveal() { return this.read(); }
    }`});
  assert.deepEqual(ts.nodes[0].members, ['- value: number', '# read()', '+ reveal()']);
});

test('an expression-bodied method shows its implicit return without copying a literal', () => {
  const [flow] = extractDiagramFacts({kind:'activity', file:file('src/math.ts'),
    text:'const math = { twice: x => 2 * x };'});
  assert.equal(flow.nodes.find(node => node.kind === 'step').label,'Return 2 * x');
});

test('activity diagrams expose branches and returns without inventing called behavior', () => {
  const text = [
    'export function checkout(order: Order) {',
    '  validate(order);',
    '  if (order.total > 0) {',
    '    return submit(order);',
    '  } else {',
    '    notify("empty");',
    '  }',
    '  return null;',
    '}',
  ].join('\n');
  const subject = file('src/checkout.ts', [
    {id:'symbol:checkout',name:'checkout',kind:'function',startLine:1,endLine:9},
  ]);
  const [diagram] = extractDiagramFacts({kind:'activity',file:subject,text,symbolId:'symbol:checkout'});
  assert.equal(diagram.nodes.find(node => node.kind === 'decision').label, 'order.total > 0');
  assert.ok(diagram.edges.some(edge => edge.label === 'Yes'));
  assert.ok(diagram.edges.some(edge => edge.label === 'No'));
  assert.match(diagram.nodes.find(node => node.label.startsWith('Return submit')).label, /submit\(order\)/);
  assert.match(diagram.notes.join(' '), /without assuming/);
});

test('a selected event handler receives its own activity diagram', () => {
  const text = [
    'export function attach(res) {',
    "  res.on('aborted', () => {",
    '    if (ready) finish();',
    '    else cancel();',
    '  });',
    '}',
  ].join('\n');
  const subject = file('src/attach.ts', [{
    id:'symbol:handler',
    name:'on aborted handler',
    kind:'handler',
    startLine:2,
    endLine:5,
  }]);

  const [flow] = extractDiagramFacts({
    kind:'activity',
    file:subject,
    text,
    symbolId:'symbol:handler',
  });

  assert.equal(flow.title, 'Activity · on aborted handler');
  assert.equal(flow.nodes.find(node => node.kind === 'decision').label, 'ready');
  assert.ok(flow.nodes.every(node => node.refId === 'symbol:handler'));
  assert.deepEqual(new Set(flow.edges.map(edge => edge.label).filter(Boolean)), new Set(['Yes','No']));
});

test('state diagrams require explicit literal case transitions', () => {
  const text = [
    'function next(state: string) {',
    '  switch (state) {',
    '    case "idle": return "loading";',
    '    case "loading": state = "done"; break;',
    '    default: return computeState();',
    '  }',
    '}',
  ].join('\n');
  const subject = file('src/state.ts', [
    {id:'symbol:next',name:'next',kind:'function',startLine:1,endLine:7},
  ]);
  const [diagram] = extractDiagramFacts({kind:'state',file:subject,text,symbolId:'symbol:next'});
  assert.deepEqual(diagram.edges.map(edge => [diagram.nodes.find(node => node.id === edge.source).label,
    diagram.nodes.find(node => node.id === edge.target).label]), [['idle','loading'],['loading','done']]);
  assert.doesNotMatch(diagram.nodes.map(node => node.label).join(' '), /computeState/);
  assert.equal(diagram.basis, 'inferred');
  assert.deepEqual(diagram.edges.map(edge => edge.basis), ['inferred','extracted']);
});

test('state diagrams suppress inferred returns outside a closed switched-property domain', () => {
  const text = [
    'type Mode = "a" | "b";',
    'type View = "card" | "list";',
    'function viewFor(m: { phase: Mode }): View {',
    '  switch (m.phase) {',
    '    case "a": return "card";',
    '    case "b": return "list";',
    '  }',
    '}',
  ].join('\n');
  assert.deepEqual(extractDiagramFacts({kind:'state', file:file('src/view.ts'), text}), []);
});

test('state diagrams use interface property unions as contradictory transition evidence', () => {
  const text = [
    'type Phase = "idle" | "running";',
    'interface Model { phase: Phase }',
    'function labelFor(model: Model) {',
    '  switch (model.phase) {',
    '    case "idle": return "Waiting";',
    '    case "running": return "In progress";',
    '  }',
    '}',
  ].join('\n');
  assert.deepEqual(extractDiagramFacts({kind:'state', file:file('src/model.ts'), text}), []);
});

test('state diagrams resolve named object annotations on arrow-function parameters', () => {
  const text = [
    'type Phase = "open" | "closed";',
    'type Model = { phase: Phase };',
    'const iconFor = (model: Model) => {',
    '  switch (model.phase) {',
    '    case "open": return "expanded";',
    '    case "closed": return "collapsed";',
    '  }',
    '};',
  ].join('\n');
  assert.deepEqual(extractDiagramFacts({kind:'state', file:file('src/icon.ts'), text}), []);
});

test('numeric states do not become string display labels with the same spelling', () => {
  const text = `function label(phase: 1 | 2) {
    switch (phase) { case 1: return "1"; case 2: return "2"; }
  }`;
  assert.deepEqual(extractDiagramFacts({kind:'state', file:file('labels.ts'), text}), []);
});

test('closed state unions keep matching returns, terminal states and explicit mutations', () => {
  const text = [
    'type Phase = "idle" | "running" | "done" | "failed";',
    'function next(phase: Phase) {',
    '  switch (phase) {',
    '    case "idle": return "running";',
    '    case "running": return "done";',
    '    case "failed": phase = "archived"; break;',
    '  }',
    '}',
  ].join('\n');
  const [diagram] = extractDiagramFacts({kind:'state', file:file('src/phase.ts'), text});
  assert.deepEqual(diagram.edges.map(edge => [edge.source, edge.target, edge.basis]), [
    ['state:idle','state:running','inferred'],
    ['state:running','state:done','inferred'],
    ['state:failed','state:archived','extracted'],
  ]);
});

test('message formatters on event discriminators do not create state machines', () => {
  const text = `
    function label(event) {
      switch (event.type) {
        case "open": return "Welcome to the lobby!";
        case "close": return "The window is closed.";
      }
    }
    function localized(event) {
      switch (event.kind) {
        case "open": return "ようこそ";
        case "close": return "Fenêtre fermée";
      }
    }
    function title(actionType) {
      switch (actionType) { case "save": return "Save changes"; }
    }`;
  const diagrams = extractDiagramFacts({kind:'state', file:file('labels.js'), text});
  assert.deepEqual(diagrams.map(item => item.title), []);
});

test('event switches keep case-to-case returns and explicit assignments, including terminal states', () => {
  const text = [
    'function next(event) {',
    '  switch (event.type) {',
    '    case "idle": return "active";',
    '    case "active": return "idle";',
    '    case "stop": event.type = "処理 完了"; break;',
    '    case "help": return "Display help";',
    '  }',
    '}',
    'function finish(orderState) {',
    '  switch (orderState) { case "en attente": return "livraison terminée"; }',
    '}',
  ].join('\n');
  const [events, order] = extractDiagramFacts({kind:'state', file:file('transitions.js'), text});
  function transitions(diagram) {
    const labels = new Map(diagram.nodes.map(node => [node.id,node.label]));
    return diagram.edges.map(edge =>
      [labels.get(edge.source),labels.get(edge.target),edge.basis,edge.evidence[0].startLine]);
  }
  assert.deepEqual(transitions(events), [
    ['idle','active','inferred',3], ['active','idle','inferred',4], ['stop','処理 完了','extracted',5],
  ]);
  assert.deepEqual(transitions(order), [['en attente','livraison terminée','inferred',10]]);
});

test('state diagrams do not reinterpret arbitrary return values and stop at exits', () => {
  const color = [
    'function render(color: string) {',
    '  switch (color) {',
    '    case "red": return "#ff0000";',
    '    case "blue": return "#0000ff";',
    '  }',
    '}',
  ].join('\n');
  assert.deepEqual(extractDiagramFacts({
    kind:'state', file:file('src/color.ts', [
      {id:'symbol:render',name:'render',kind:'function',startLine:1,endLine:6},
    ]), text:color,
  }), []);

  const explicit = [
    'function move(currentState: string) {',
    '  switch (currentState) {',
    '    case "idle": currentState = "running"; break; currentState = "wrong";',
    '    case "running": return "done"; return "wrong";',
    '  }',
    '}',
  ].join('\n');
  const [diagram] = extractDiagramFacts({
    kind:'state', file:file('src/move.ts', [
      {id:'symbol:move',name:'move',kind:'function',startLine:1,endLine:6},
    ]), text:explicit,
  });
  assert.deepEqual(diagram.edges.map(edge => [edge.source,edge.target,edge.basis]),
    [['state:idle','state:running','extracted'],['state:running','state:done','inferred']]);
  assert.doesNotMatch(diagram.nodes.map(node => node.label).join(' '), /wrong/);
});

test('same-line duplicate names retain distinct symbol identities', () => {
  const text = 'function run(){ return 1 } function run(){ return 2 }';
  const subject = file('src/duplicates.js', [
    {id:'symbol:run:1',name:'run',kind:'function',startLine:1,endLine:1},
    {id:'symbol:run:2',name:'run',kind:'function',startLine:1,endLine:1},
  ]);
  const diagrams = extractDiagramFacts({kind:'activity',file:subject,text});
  assert.deepEqual(diagrams.map(diagram => diagram.nodes[0].refId), ['symbol:run:1','symbol:run:2']);
  assert.equal(new Set(diagrams.map(diagram => diagram.id)).size, 2);
});

test('activity diagrams distinguish values, async values and property names at their source lines', () => {
  const text = [
    'async function load(xs, stream) {',
    '  for (const tag of xs) keep(tag);',
    '  for await (const event of stream) accept(event);',
    '  for (const key in xs) log(key);',
    '}',
  ].join('\n');
  const subject = file('load.js');
  const [flow] = extractDiagramFacts({kind:'activity', file:subject, text});
  const loops = flow.nodes.filter(node => node.kind === 'decision');
  assert.deepEqual(loops.map(node => node.label), [
    'for (const tag of xs)', 'for await (const event of stream)', 'for (const key in xs)',
  ]);
  for (const [index, loop] of loops.entries()) {
    assert.deepEqual(loop.evidence, [{fileId:subject.id, startLine:index + 2, endLine:index + 2}]);
    const body = flow.edges.find(edge => edge.source === loop.id && edge.label === 'Repeat').target;
    assert.ok(flow.edges.some(edge => edge.source === body && edge.target === loop.id && edge.label === 'Next iteration'));
    assert.ok(flow.edges.some(edge => edge.source === loop.id && edge.label === 'Done'));
  }
});

test('an omitted for condition repeats until an explicit exit', () => {
  const [pump, poll, stop, drain] = extractDiagramFacts({kind:'activity', file:file('pump.js'), text:`
    function pump() { for (;;) { tick(); } finished(); }
    function poll() { for (;;) { if (bad) throw error; if (ready) return value; continue; } }
    function stop() { for (;;) { if (done) break; tick(); } finished(); }
    function drain() { for (; more;) tick(); finished(); }
  `});
  assert.deepEqual(pump.nodes.map(n => n.label), ['Start', 'for (;;)', 'tick()']);
  assert.deepEqual(pump.edges.map(e => e.label), ['', 'Repeat', 'Next iteration']);
  assert.ok(!poll.edges.some(e => e.label === 'Done'));
  assert.ok(poll.edges.some(e => e.label === 'No' && e.target === poll.nodes.find(n => n.kind === 'decision').id));
  assert.equal(poll.edges.filter(e => e.target === poll.nodes.find(n => n.kind === 'end').id).length, 2);
  assert.match(stop.notes.join(' '), /single steps/);
  assert.ok(stop.nodes.some(n => n.label === 'finished()'));
  assert.ok(drain.edges.some(e => e.label === 'Done' && e.target === drain.nodes.find(n => n.label === 'finished()').id));
});

test('a literal true polling loop has a back edge and no normal exit', () => {
  const [flow] = extractDiagramFacts({kind:'activity', file:file('poll.mjs'), text:`
    export function poll() {
      while (true) { work(); }
      unreachable();
    }`});
  const labels = new Map(flow.nodes.map(node => [node.id, node.label]));
  assert.deepEqual([...labels.values()], ['Start', 'true', 'work()']);
  assert.deepEqual(flow.edges.map(edge => [labels.get(edge.source), labels.get(edge.target), edge.label]), [
    ['Start', 'true', ''], ['true', 'work()', 'Repeat'], ['work()', 'true', 'Next iteration'],
  ]);
});

test('comments, inner breaks and continue cannot end a polling loop', () => {
  const [flow] = extractDiagramFacts({kind:'activity', file:file('poll.mjs'), text:`
    function poll() {
      while (true) {
        /* Do not break the outer loop. */
        while (busy) { if (ready) break; wait(); }
        if (idle) continue;
        work();
      }
      unreachable();
    }`});
  assert.ok(!flow.nodes.some(node => node.kind === 'end' || node.label === 'unreachable()'));
  const repeat = flow.nodes.find(node => node.label === 'true');
  const idle = flow.nodes.find(node => node.label === 'idle');
  assert.ok(flow.edges.some(edge => edge.source === idle.id && edge.target === repeat.id && edge.label === 'Yes'));
});

test('only real exits from a true loop reach the end, and conditional loops still finish', () => {
  const [poll, drain, stop] = extractDiagramFacts({kind:'activity', file:file('poll.ts'), text:`
    function poll() {
      while ((true)) {
        if (failed) throw error;
        if (ready) return value;
        work();
      }
    }
    function drain() { while (ready) { work(); } finish(); }
    function stop() { while (true) { if (done) break; work(); } finish(); }
  `});
  const end = poll.nodes.find(node => node.kind === 'end');
  assert.deepEqual(poll.edges.filter(edge => edge.target === end.id)
    .map(edge => poll.nodes.find(node => node.id === edge.source).label), ['Throw error', 'Return value']);
  const finish = drain.nodes.find(node => node.label === 'finish()');
  assert.ok(drain.edges.some(edge => edge.label === 'Done' && edge.target === finish.id));
  assert.ok(stop.nodes.some(node => node.label === 'finish()'));
  assert.match(stop.notes.join(' '), /single steps.*possible exits/);
});

test('loops with early exits or a trailing test stay intact instead of showing an incorrect back edge', () => {
  const text = [
    'function processQueue() {',
    '  do { poll() } while (waiting);',
    '  while (ready) { if (stopped) break; send() }',
    '  while (work) { finish() }',
    '}',
  ].join('\n');
  const [flow] = extractDiagramFacts({kind:'activity',file:file('queue.ts'),text});
  assert.deepEqual(flow.nodes.filter(n => n.kind === 'decision').map(n => n.label), ['work']);
  assert.deepEqual(flow.nodes.filter(n => n.kind === 'activity').map(n => n.evidence[0].startLine), [2,3,4]);
});

test('a guaranteed exit inside one compact activity step cannot lead to the next statement', () => {
  const diagrams = extractDiagramFacts({kind:'activity', file:file('exits.ts'), text:`
    function read(ready: boolean) { switch (ready) { case true: return 1; default: return 2; } failed(); }
    function save() { try { return 1; } finally { flush(); } failed(); }
    function override() { try { return 1; } finally { if (cancel) return 2; } failed(); }
    function cancel() { try { flush(); } finally { throw error; } failed(); }
    function block() { { return 1; } failed(); }
    function once() { do { return 1; } while (true); failed(); }
  `});
  assert.equal(diagrams.length, 6);
  for (const diagram of diagrams) {
    assert.ok(!diagram.nodes.some(n => n.label === 'failed()'), diagram.title);
    const step = diagram.nodes.find(n => n.kind === 'activity');
    const end = diagram.nodes.find(n => n.kind === 'end');
    assert.ok(diagram.edges.some(e => e.source === step.id && e.target === end.id), diagram.title);
  }
});

test('compact statements with a possible exit keep the continuation visibly uncertain', () => {
  const diagrams = extractDiagramFacts({kind:'activity', file:file('uncertain.ts'), text:`
    function read(key) { switch (key) { case 0: break; default: return; } next(); }
    function skip(key) { switch (key) { case 0: return; } next(); }
    function save() { try { throw error; } catch { recover(); } finally { flush(); } next(); }
    function write() { try { flush(); } finally { if (cancel) return; } next(); }
  `});
  assert.equal(diagrams.length, 4);
  for (const diagram of diagrams) {
    const next = diagram.nodes.find(n => n.label === 'next()');
    assert.ok(diagram.edges.some(e => e.target === next.id && e.label === 'May continue'), diagram.title);
  }
});

test('activity labels redact URLs and credential-shaped literals', () => {
  const text = [
    'function connect() {',
    '  const token = "real-secret";',
    '  fetch("https://private.example.test/path");',
    '}',
  ].join('\n');
  const [diagram] = extractDiagramFacts({kind:'activity',file:file('src/connect.ts'),text});
  const labels = diagram.nodes.map(node => node.label).join(' ');
  assert.doesNotMatch(labels, /real-secret|private\.example/);
  assert.match(labels, /\[value\]/);
});

test('portable class and activity labels keep identifiers without copying literal values', () => {
  const text = [
    'class Session {',
    '  connect(credential: string = "super-secret-123", retries = 7): void {}',
    '}',
    'function login(status: string) {',
    '  const credential = "super-secret-123";',
    '  send("private-value");',
    '  if (status === "ready") return true;',
    '}',
  ].join('\n');
  const subject = file('src/session.ts');
  const [classes] = extractDiagramFacts({kind:'class',file:subject,text});
  const activity = extractDiagramFacts({kind:'activity',file:subject,text})
    .find(diagram => diagram.title === 'Activity · login');
  const members = classes.nodes.flatMap(node => node.members).join(' ');
  const labels = activity.nodes.map(node => node.label).join(' ');

  assert.doesNotMatch(members + labels, /super-secret-123|private-value|\bready\b|\b7\b/);
  assert.match(labels,/Return true/);
  assert.match(members, /connect\(credential: string = \[default\], retries = \[default\]\)/);
  assert.match(labels, /credential/);
  assert.match(labels, /send\(\[value\]\)/);
  assert.match(labels, /status === \[value\]/);
});

test('activity extraction remains bounded for deeply nested and many functions', () => {
  const nested = 'function nested(value) {' +
    'if (value) {'.repeat(50) + 'return 1;' + '}'.repeat(50) + '}';
  const [diagram] = extractDiagramFacts({kind:'activity',file:file('src/nested.ts'),text:nested});
  assert.ok(diagram.nodes.length <= 160);
  assert.ok(diagram.edges.length <= 240);
  assert.match(diagram.notes.join(' '), /nesting limit/);

  const many = Array.from({length:45}, (_, index) => `function fn${index}(){ return ${index}; }`).join('\n');
  const diagrams = extractDiagramFacts({kind:'activity',file:file('src/many.ts'),text:many});
  assert.equal(diagrams.length, 40);
  assert.match(diagrams[0].notes.join(' '), /first 40 functions/);
});

test('Prisma entity diagrams use explicit primary keys and relations', () => {
  const text = [
    'model User {',
    '  id String @id',
    '  posts Post[]',
    '}',
    'model Post {',
    '  id String @id',
    '  authorId String',
    '  author User @relation(fields: [authorId], references: [id])',
    '}',
  ].join('\n');
  const subject = file('prisma/schema.prisma');
  const [diagram] = extractDiagramFacts({kind:'entity',file:subject,text});
  assert.match(diagram.nodes.find(node => node.label === 'User').members[0], /\[PK\]/);
  assert.deepEqual(diagram.edges.map(edge => [edge.source,edge.target,edge.label]),
    [['entity:Post','entity:User','authorId → id']]);
  assert.deepEqual(diagram.edges[0].evidence, [{fileId:subject.id,startLine:8,endLine:8}]);
});

test('Compose deployment diagrams use list and mapping depends_on syntax', () => {
  const text = [
    'services:',
    '  web:',
    '    environment:',
    '      PRIVATE_URL: https://private.example.test',
    '      API_TOKEN: real-secret',
    '    depends_on:',
    '      - api',
    '  api:',
    '    depends_on:',
    '      db:',
    '        condition: service_healthy',
    '  db:',
    '    image: postgres',
  ].join('\n');
  const subject = file('compose.yaml');
  const [diagram] = extractDiagramFacts({kind:'deployment',file:subject,text});
  assert.deepEqual(diagram.edges.map(edge => [edge.source,edge.target]),
    [['service:web','service:api'],['service:api','service:db']]);
  assert.deepEqual(diagram.edges.map(edge => edge.evidence[0].startLine),[7,10]);
  assert.match(diagram.notes.join(' '), /does not prove network traffic/);
  assert.doesNotMatch(JSON.stringify(diagram), /real-secret|private\.example/);
});

test('unsupported sources and oversized inputs return no diagrams', () => {
  assert.deepEqual(extractDiagramFacts({kind:'class',file:file('README.md'),text:'# Doc'}), []);
  assert.deepEqual(extractDiagramFacts({kind:'deployment',file:file('config.yaml'),text:'services: {}'}), []);
  assert.deepEqual(extractDiagramFacts({kind:'class',file:file('src/a.ts'),text:'x'.repeat(2 * 1024 * 1024 + 1)}), []);
});
