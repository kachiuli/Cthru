import assert from "node:assert/strict";
import test from "node:test";

import { buildIndex } from "../src/web/items.js";
import {
  edgeRenderRecords,
  fitGraphTransform,
  graphRenderBounds,
  graphTextSummary,
  initialGraphTransform,
  layoutDirectedGraph,
  mountArchitectureGraph,
  renderRulePreviewGraph,
} from "../src/web/graph.js";

function graph(nodes, edges) {
  return {
    nodes: nodes.map((node) => ({
      kind: "component",
      subtitle: "Fixture component",
      ...node,
    })),
    edges,
    items: new Map(nodes.map((node) => [node.id, { title: node.title }])),
  };
}

function assertFitContains(bounds, transform, viewport, tolerance = 0.001) {
  const left = transform.x + bounds.minX * transform.scale;
  const top = transform.y + bounds.minY * transform.scale;
  const right = transform.x + bounds.maxX * transform.scale;
  const bottom = transform.y + bounds.maxY * transform.scale;
  assert.ok(left >= -tolerance, `left ${left} should be visible`);
  assert.ok(top >= -tolerance, `top ${top} should be visible`);
  assert.ok(
    right <= viewport.width + tolerance,
    `right ${right} should be visible`,
  );
  assert.ok(
    bottom <= viewport.height + tolerance,
    `bottom ${bottom} should be visible`,
  );
}

function renderMarkup(model, interactive = true) {
  let markup = '';
  const stage = { style: {} };
  const hint = { setAttribute() {}, removeAttribute() {} };
  const viewport = {
    clientWidth: 640,
    clientHeight: 400,
    classList: { add() {}, remove() {} },
    addEventListener() {},
    getBoundingClientRect: () => ({ width: 640, height: 400, left: 0, top: 0 }),
  };
  const host = {
    get innerHTML() { return markup; },
    set innerHTML(value) { markup = value; },
    querySelector(selector) {
      if (selector === '.graph-viewport') return viewport;
      if (selector === '.graph-readable-hint') return hint;
      return stage;
    },
    querySelectorAll() { return []; },
  };
  mountArchitectureGraph(host, model, { interactive, navigable: false });
  return markup;
}

test('uses the primary node action to open real children and keeps details independently reachable', () => {
  const model = graph(
    [
      {
        id: 'directory:src',
        kind: 'directory',
        title: 'src',
        childCount: 3,
        childLabel: '3 items',
        childBreakdown: '2 folders · 1 file',
      },
      { id: 'symbol:leaf', kind: 'symbol', title: 'load', childCount: 0, childLabel: '' },
    ],
    []
  );
  const markup = renderMarkup(model);
  assert.match(
    markup,
    /class="node-select"[^>]*data-action="drill-graph" data-id="directory:src" data-kind="directory"/
  );
  assert.match(markup, /class="node-child-count" title="2 folders · 1 file">3 items<\/small>/);
  assert.match(markup, /aria-label="Open src\. 2 folders · 1 file\. Fixture component"/);
  assert.match(markup, /title="Open src · 2 folders · 1 file"/);
  assert.match(
    markup,
    /class="node-details"[^>]*data-action="inspect-graph" data-id="directory:src" data-kind="directory">Details<\/button>/
  );
  assert.match(
    markup,
    /class="node-select"[^>]*data-action="inspect-graph" data-id="symbol:leaf" data-kind="symbol"/
  );
  assert.doesNotMatch(markup, /node-details[^>]*data-id="symbol:leaf"/);

  const preview = renderMarkup(model, false);
  assert.doesNotMatch(preview, /data-action="(?:drill|inspect)-graph"/);
  assert.match(preview, /class="node-select"[^>]*disabled/);
});

test("wraps wide layers and fits an entire 46-node chain in a compact viewport", () => {
  const independent = graph(
    Array.from({ length: 34 }, (_, index) => ({
      id: `free:${index}`,
      title: `Free ${index}`,
    })),
    [],
  );
  const independentLayout = layoutDirectedGraph(independent);
  assert.ok(
    independentLayout.height < 700,
    `balanced height was ${independentLayout.height}`,
  );
  assert.ok(independentLayout.width > 620);

  const chainNodes = Array.from({ length: 46 }, (_, index) => ({
    id: `chain:${index}`,
    title: `Chain ${index}`,
  }));
  const chain = graph(
    chainNodes,
    chainNodes.slice(0, -1).map((node, index) => ({
      id: `edge:${index}`,
      source: node.id,
      target: chainNodes[index + 1].id,
      type: "import",
      origin: "extracted",
      members: [],
      count: 1,
    })),
  );
  const layout = layoutDirectedGraph(chain);
  const records = edgeRenderRecords(chain, layout);
  const bounds = graphRenderBounds(layout, records);
  const viewport = { width: 300, height: 440 };
  const transform = fitGraphTransform({ ...layout, bounds }, viewport);
  assert.ok(
    transform.scale < 0.04,
    `long chain needed scale ${transform.scale}`,
  );
  assertFitContains(bounds, transform, viewport);
});

test("starts a large interactive graph at readable scale while Fit still shows all", () => {
  const bounds = { minX: -20, minY: -10, maxX: 1380, maxY: 480, width: 1400, height: 490 };
  const layout = { width: 1360, height: 470, bounds };
  const viewport = { width: 900, height: 510 };
  const start = initialGraphTransform(layout, viewport);
  const fit = fitGraphTransform(layout, viewport);

  assert.equal(start.scale, 0.9);
  assert.equal(start.clipped, true);
  assert.ok(start.x > 0);
  assert.ok(fit.scale < start.scale);
  assert.equal(fit.fitted, true);
  assertFitContains(bounds, fit, viewport);
});

test("routes three same-column parallels independently and bounds every label", () => {
  const model = graph(
    [
      { id: "node:a", title: "A" },
      { id: "node:b", title: "B" },
    ],
    [
      ["agent:one", "POST /orders/with/a/very/long/contract/name"],
      ["agent:two", "PATCH /orders/:id"],
      ["agent:three", "DELETE /orders/:id"],
    ]
      .map(([id, operation]) => ({
        id,
        source: "node:a",
        target: "node:b",
        type: "api request",
        origin: "agent",
        members: [],
        count: 1,
        operation,
      }))
      .concat({
        id: "cycle",
        source: "node:b",
        target: "node:a",
        type: "call",
        origin: "agent",
        members: [],
        count: 1,
      }),
  );
  const layout = layoutDirectedGraph(model);
  assert.equal(
    layout.positions.get("node:a").x,
    layout.positions.get("node:b").x,
  );
  const records = edgeRenderRecords(model, layout);
  const parallel = records.filter((record) => record.edge.source === "node:a");
  assert.equal(new Set(parallel.map((record) => record.path)).size, 3);
  assert.deepEqual(
    parallel.map((record) => record.parallelSlot).sort((a, b) => a - b),
    [-1, 0, 1],
  );
  const bounds = graphRenderBounds(layout, records);
  for (const record of records) {
    assert.ok(record.bounds.minX >= bounds.minX);
    assert.ok(record.bounds.minY >= bounds.minY);
    assert.ok(record.bounds.maxX <= bounds.maxX);
    assert.ok(record.bounds.maxY <= bounds.maxY);
  }
  const viewport = { width: 420, height: 300 };
  assertFitContains(
    bounds,
    fitGraphTransform({ ...layout, bounds }, viewport),
    viewport,
  );
});

test("separates mixed extracted and agent paths and explains aggregate semantics", () => {
  const model = graph(
    [
      { id: "frontend", title: "Frontend" },
      { id: "backend", title: "Backend" },
    ],
    [
      {
        id: "imports",
        source: "frontend",
        target: "backend",
        type: "import",
        origin: "extracted",
        members: ["edge:import"],
        count: 2,
      },
      {
        id: "requests",
        source: "frontend",
        target: "backend",
        type: "api request",
        origin: "agent",
        members: ["relationship:create", "relationship:update"],
        count: 2,
        operations: ["POST /orders", "PATCH /orders/:id"],
        bases: ["documented", "inferred"],
        staleCount: 1,
        currentCount: 1,
        mixedOperation: true,
        mixedBasis: true,
        mixedStale: true,
      },
    ],
  );
  const records = edgeRenderRecords(model, layoutDirectedGraph(model));
  assert.equal(new Set(records.map((record) => record.path)).size, 2);
  const relationship = records.find((record) => record.edge.origin === "agent");
  assert.match(relationship.label, /2 operations/i);
  assert.match(relationship.label, /mixed basis/i);
  assert.match(relationship.label, /mixed freshness/i);
  assert.match(relationship.ariaLabel, /1 stale and 1 current/i);
  const summary = graphTextSummary(model);
  assert.deepEqual(
    summary.nodes.map((node) => node.title),
    ["Frontend", "Backend"],
  );
  assert.match(
    summary.connections.find((edge) => edge.origin === "agent").label,
    /mixed basis/i,
  );
});

test("renders selectable overflow connections for a whole-module boundary anchor", () => {
  const model = graph(
    [
      {
        id: "group:module",
        kind: "group",
        title: "Module",
        boundaryAnchor: true,
      },
    ],
    [],
  );
  const omitted = {
    id: "connection:boundary",
    source: "group:module",
    target: "component:server",
    type: "api",
    origin: "agent",
    members: ["relationship:module-server"],
    count: 1,
    operation: "POST /module",
  };
  model.boundaryAnchorId = "group:module";
  model.omittedNodes = [
    { id: "component:server", title: "Server", kind: "component" },
  ];
  model.omittedBoundaryEdges = [omitted];
  model.items.set(omitted.id, {
    id: "relationship:module-server",
    title: "POST /module",
  });

  let markup = "";
  const viewport = { getBoundingClientRect: () => ({ width: 640, height: 400 }) };
  const stage = { style: {} };
  const host = {
    get innerHTML() {
      return markup;
    },
    set innerHTML(value) {
      markup = value;
    },
    querySelector(selector) {
      return selector === ".graph-viewport" ? viewport : stage;
    },
    querySelectorAll() {
      return [];
    },
  };
  mountArchitectureGraph(host, model, {
    interactive: true,
    navigable: false,
    transform: { x: 0, y: 0, scale: 1 },
  });

  assert.match(markup, /1 whole-module boundary connection beyond the display limit/);
  assert.match(markup, /Module → Server · POST \/module/);
  assert.match(
    markup,
    /data-action="select-graph" data-id="connection:boundary" data-kind="connection"/,
  );
  assert.doesNotMatch(markup, /data-action="drill-graph"/);
});

test("renders semantic groups with partial coverage in rule previews", () => {
  const snapshot = {
    name: "preview",
    packages: [],
    components: [
      {
        id: "component:src",
        name: "src",
        path: "src",
        fileIds: ["file:a", "file:b"],
      },
    ],
    files: [
      { id: "file:a", path: "src/a.js", componentId: "component:src", supported: true, language: "javascript", symbols: [], exports: [] },
      { id: "file:b", path: "src/b.js", componentId: "component:src", supported: true, language: "javascript", symbols: [], exports: [] },
    ],
    edges: [],
  };
  const analysis = {
    groups: [
      {
        id: "group:feature",
        title: "Feature",
        parentId: "repository",
        fileIds: ["file:a", "file:b"],
        evidence: [],
      },
    ],
    roles: [],
    relationships: [],
    assessments: [],
  };
  const idx = buildIndex(snapshot, analysis);
  const viewport = {
    classList: { add() {}, remove() {} },
    addEventListener() {},
    getBoundingClientRect: () => ({ width: 640, height: 400, left: 0, top: 0 }),
  };
  const stage = { style: {} };
  const host = {
    innerHTML: "",
    querySelector(selector) {
      return selector === ".graph-viewport" ? viewport : stage;
    },
    querySelectorAll() {
      return [];
    },
  };
  const controller = renderRulePreviewGraph(
    host,
    snapshot,
    {
      included: ["file:a"],
      excluded: [],
      added: [],
      removed: [],
      findings: [],
      findingChanges: {
        removed: [{ fileId: "file:a", before: { status: "violation-found" } }],
        changed: [],
      },
      evaluations: [],
      dependencyContext: [],
    },
    idx,
    { analysis, mode: "semantic" },
  );

  assert.deepEqual(controller.model.nodes.map((node) => node.id), ["group:feature"]);
  assert.equal(controller.model.nodes[0].overlay.coverage, "1/2");
  assert.equal(controller.model.nodes[0].overlay.counts["finding-removed"], 1);
  assert.match(host.innerHTML, /1\/2 governed/);
  assert.match(host.innerHTML, /draft-cleared findings/);
});

test("includes negative forward-curve extrema in fit bounds", () => {
  const model = graph(
    [
      { id: "left", title: "Left" },
      { id: "right", title: "Right" },
    ],
    Array.from({ length: 9 }, (_, index) => ({
      id: `parallel:${index}`,
      source: "left",
      target: "right",
      type: `event ${index}`,
      origin: "agent",
      members: [],
      count: 1,
    })),
  );
  const layout = layoutDirectedGraph(model);
  const records = edgeRenderRecords(model, layout);
  const bounds = graphRenderBounds(layout, records);
  assert.ok(Math.min(...records.map((record) => record.bounds.minY)) < 0);
  assert.ok(bounds.minY < 0);
  const viewport = { width: 360, height: 240 };
  assertFitContains(
    bounds,
    fitGraphTransform({ ...layout, bounds }, viewport),
    viewport,
  );
});

test("keeps a selected node's neighborhood legible in a busy canvas", () => {
  const nodes = Array.from({ length: 15 }, (_, index) => ({
    id: `node:${index}`,
    title: `Area ${index}`,
  }));
  const model = graph(
    nodes,
    Array.from({ length: 14 }, (_, index) => ({
      id: `edge:${index}`,
      source: `node:${index}`,
      target: `node:${index + 1}`,
      type: "api request",
      origin: "agent",
      members: [],
      count: 1,
      operation: index === 0
        ? "POST /a/very/long/operation/name/that/would/dominate/the/canvas/label"
        : `operation ${index}`,
    })),
  );
  let markup = "";
  const host = {
    get innerHTML() { return markup; },
    set innerHTML(value) { markup = value; },
    querySelector(selector) {
      if (selector === ".graph-viewport")
        return { getBoundingClientRect: () => ({ width: 640, height: 400 }) };
      return { style: {} };
    },
    querySelectorAll() { return []; },
  };
  mountArchitectureGraph(host, model, {
    selectedId: "node:1",
    navigable: false,
    transform: { x: 0, y: 0, scale: 1, fitted: false },
  });

  assert.match(markup, /graph-viewport[^>]*dense/);
  assert.match(markup, /15 nodes/);
  assert.match(markup, /14 connections/);
  assert.match(markup, /2 connected relationships/);
  assert.match(markup, /arch-node focus-related[^>]*data-node-id="node:0"/);
  assert.match(markup, /arch-node focus-muted[^>]*data-node-id="node:3"/);
  assert.match(markup, /arch-edge edge-agent focus-related/);
  assert.match(markup, /arch-edge edge-agent focus-muted/);
  assert.match(markup, /POST \/a\/very\/long\/operation\/name\/that\/would\/dominate\/the\/canvas\/label/);
  assert.match(markup, />requests · 1<\/text>/);
  assert.doesNotMatch(markup, />POST \/a\/very\/long\/operation\/name\/that\/would\/dominate\/…<\/text>/);
});

test("hides a concise canvas label that would cover a node while preserving its full accessible detail", () => {
  const model = graph(
    [
      { id: "source", title: "Source" },
      { id: "middle", title: "Middle" },
      { id: "target", title: "Target" },
    ],
    [{
      id: "dependency", source: "source", target: "target", type: "runtime import",
      origin: "extracted", members: ["edge:one"], count: 3,
    }],
  );
  const positions = new Map([
    ["source", { x: 0, y: 0, width: 100, height: 80 }],
    ["middle", { x: 220, y: 0, width: 100, height: 80 }],
    ["target", { x: 440, y: 0, width: 100, height: 80 }],
  ]);
  const [record] = edgeRenderRecords(model, { positions, width: 540, height: 80 });
  assert.equal(record.visualLabel, "imports · 3");
  assert.equal(record.labelCollision, true);
  assert.match(record.ariaLabel, /Source to Target/);
  assert.match(record.label, /3 runtime import references/i);
});

test("uses stable concise node names without hiding semantic responsibilities", () => {
  const model = graph(
    [
      {
        id: "group:admin-ai",
        kind: "group",
        title: "Admin AI operations landing page",
        item: { role: { title: "Introduces administrators to AI operations" } },
        partial: true,
      },
      { id: "package:mobile", kind: "package", title: "@shello/mobile" },
      { id: "package:admin-a", kind: "package", title: "@shello/admin" },
      { id: "package:admin-b", kind: "package", title: "@other/admin" },
    ],
    [],
  );
  let markup = "";
  const host = {
    get innerHTML() { return markup; },
    set innerHTML(value) { markup = value; },
    querySelector(selector) {
      if (selector === ".graph-viewport")
        return { getBoundingClientRect: () => ({ width: 640, height: 400 }) };
      if (selector === ".graph-readable-hint")
        return { setAttribute() {}, removeAttribute() {} };
      return { style: {} };
    },
    querySelectorAll() { return []; },
  };
  mountArchitectureGraph(host, model, { navigable: false });

  assert.match(markup, />Admin AI operations landing page<\/strong>/);
  assert.match(markup, />Introduces administrators to AI operations<\/small>/);
  assert.match(markup, /title="@shello\/mobile"[^>]*>[\s\S]*?<strong>mobile<\/strong>/);
  assert.match(markup, /<strong>@shello\/admin<\/strong>/);
  assert.match(markup, /<strong>@other\/admin<\/strong>/);
  assert.match(markup, /Some files elsewhere/);
  assert.match(markup, /Some files are grouped elsewhere at this level/);
});

test("preserves a panned selection and keeps overflow guidance on remount", () => {
  const model = graph(
    Array.from({ length: 6 }, (_, index) => ({ id: `area:${index}`, title: `Area ${index}` })),
    [],
  );
  const mount = (transform, selectedId = '') => {
    let markup = '';
    const stage = { style: {} };
    const hint = {
      hidden: true,
      setAttribute(name) { if (name === 'hidden') this.hidden = true; },
      removeAttribute(name) { if (name === 'hidden') this.hidden = false; },
    };
    const viewport = { getBoundingClientRect: () => ({ width: 480, height: 300 }) };
    const host = {
      get innerHTML() { return markup; },
      set innerHTML(value) { markup = value; },
      querySelector(selector) {
        if (selector === '.graph-viewport') return viewport;
        if (selector === '.graph-readable-hint') return hint;
        return stage;
      },
      querySelectorAll() { return []; },
    };
    const controller = mountArchitectureGraph(host, model, {
      selectedId,
      navigable: false,
      transform,
    });
    return { controller, stage, hint, markup };
  };

  const first = mount({ x: -320, y: 22, scale: 0.9, fitted: false });
  const second = mount(first.controller.state, 'area:4');
  assert.equal(second.stage.style.transform, 'translate(-320px,22px) scale(0.9)');
  assert.equal(second.hint.hidden, false);
  assert.match(second.markup, /arch-node selected focus-related[^>]*data-node-id="area:4"/);
});

test("reveals offscreen relationship endpoints without moving an already visible selection", () => {
  const model = graph(
    [
      { id: 'area:client', title: 'Client' },
      { id: 'area:api', title: 'API' },
      { id: 'area:database', title: 'Database' },
    ],
    [
      {
        id: 'edge:request',
        source: 'area:client',
        target: 'area:api',
        type: 'api request',
        origin: 'agent',
        members: ['relationship:request'],
        count: 1,
      },
      {
        id: 'edge:query',
        source: 'area:api',
        target: 'area:database',
        type: 'data access',
        origin: 'agent',
        members: ['relationship:query'],
        count: 1,
      },
    ],
  );
  const stage = { style: {} };
  let width = 520;
  const count = {};
  const viewport = { getBoundingClientRect: () => ({ width, height: 320 }) };
  const host = {
    innerHTML: '',
    querySelector(selector) {
      if (selector === '.graph-viewport') return viewport;
      if (selector === '[data-graph-count]') return count;
      if (selector === '.graph-readable-hint')
        return { setAttribute() {}, removeAttribute() {} };
      return stage;
    },
    querySelectorAll() { return []; },
  };
  const controller = mountArchitectureGraph(host, model, {
    selectedId: 'relationship:request',
    navigable: false,
    transform: { x: -1000, y: 18, scale: 0.9, fitted: false },
  });

  assert.equal(controller.revealSelection(), true);
  assert.equal(controller.state.scale, 0.9);
  const visible = (id) => {
    const position = controller.layout.positions.get(id);
    return {
      left: controller.state.x + position.x * controller.state.scale,
      right: controller.state.x + (position.x + position.width) * controller.state.scale,
      top: controller.state.y + position.y * controller.state.scale,
      bottom: controller.state.y + (position.y + position.height) * controller.state.scale,
    };
  };
  for (const id of ['area:client', 'area:api']) {
    const rect = visible(id);
    assert.ok(rect.left >= 14 && rect.right <= 506);
    assert.ok(rect.top >= 14 && rect.bottom <= 306);
  }
  const revealed = { ...controller.state };
  assert.equal(controller.revealSelection('edge:request'), false);
  assert.deepEqual(controller.state, revealed);

  width = 340;
  assert.equal(controller.revealSelection('edge:request'), true, 'A narrower panel still shows the route');
  for (const id of ['area:client', 'area:api']) {
    const rect = visible(id);
    assert.ok(rect.left >= 13 && rect.right <= width - 13);
  }
  assert.equal(count.textContent, '2 of 3 in view');
  controller.fit();
  assert.equal(count.textContent, '3 nodes');
});
