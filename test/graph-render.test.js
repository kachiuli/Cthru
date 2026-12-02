import assert from "node:assert/strict";
import test from "node:test";

import { buildIndex } from "../src/web/items.js";
import {
  edgeRenderRecords,
  fitGraphTransform,
  graphRenderBounds,
  graphTextSummary,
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
    independentLayout.height < 1200,
    `wrapped height was ${independentLayout.height}`,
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
      evaluations: [],
      dependencyContext: [],
    },
    idx,
    { analysis, mode: "semantic" },
  );

  assert.deepEqual(controller.model.nodes.map((node) => node.id), ["group:feature"]);
  assert.equal(controller.model.nodes[0].overlay.coverage, "1/2");
  assert.match(host.innerHTML, /1\/2 governed/);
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
