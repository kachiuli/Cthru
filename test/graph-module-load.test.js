import assert from "node:assert/strict";
import test from "node:test";
import { buildIndex, edgeLabel, moduleLoadLabel } from "../src/web/items.js";
import { projectGraph } from "../src/web/graph.js";
import { inspector } from "../src/web/inspector.js";
import { queryWorkspace } from "../src/server/query.js";

test("keeps runtime, erased, and uncertain module references distinct in the graph", () => {
  const snapshot = {
    name: "module-loads",
    packages: [{ id: "package:.", name: "module-loads", path: ".", fileIds: ["file:a", "file:b"] }],
    components: [
      { id: "component:a", name: "A", path: "src/a", fileIds: ["file:a"] },
      { id: "component:b", name: "B", path: "src/b", fileIds: ["file:b"] },
    ],
    files: [
      { id: "file:a", path: "src/a/index.ts", componentId: "component:a", symbols: [], exports: [] },
      { id: "file:b", path: "src/b/model.ts", componentId: "component:b", symbols: [], exports: [] },
    ],
    edges: [
      { id: "edge:runtime", sourceId: "file:a", targetId: "file:b", kind: "import", specifier: "../b/model.js", resolution: "internal", typeOnly: false, moduleLoad: "runtime" },
      { id: "edge:erased", sourceId: "file:a", targetId: "file:b", kind: "import", specifier: "../b/model.js", resolution: "internal", typeOnly: true, moduleLoad: "erased" },
      { id: "edge:uncertain", sourceId: "file:a", targetId: "file:b", kind: "import", specifier: "../b/model.js", resolution: "internal", typeOnly: false, moduleLoad: "uncertain", moduleLoadReason: "compiler-options-missing", line: 3, bindings: [{ name: "Model", typeOnly: true, explicitTypeOnly: true }] },
    ],
  };
  const idx = buildIndex(snapshot, {});
  const graph = projectGraph({ snapshot, idx, focus: idx.root });
  assert.deepEqual(
    graph.edges.map((edge) => edge.type).sort(),
    ["erased type import", "runtime import", "uncertain import"],
  );
  assert.equal(edgeLabel(snapshot.edges[0]), "Runtime import");
  assert.equal(edgeLabel(snapshot.edges[1]), "Erased type import");
  assert.equal(moduleLoadLabel(snapshot.edges[2]), "Runtime load uncertain");

  const view = { snapshot, agentAnalysis: { groups: [], roles: [], relationships: [], assessments: [] }, rules: [] };
  const html = inspector(view, idx.getAny("edge:uncertain"), idx);
  assert.match(html, /do not establish whether emitted JavaScript loads/i);
  assert.match(html, /Compiler options missing/);
  assert.match(html, /explicit type/i);
  const queried = queryWorkspace(view, { collection: "edges", limit: 10 }).items
    .find((edge) => edge.id === "edge:uncertain");
  assert.equal(queried.moduleLoad, "uncertain");
  assert.equal(queried.moduleLoadReason, "compiler-options-missing");
});
