import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { scanRepository } from "../src/analysis/scanner.js";
import { emptyAgentAnalysis } from "../src/server/agent-analysis.js";
import { queryWorkspace } from "../src/server/query.js";

async function write(root, relative, contents) {
  const filename = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, contents);
}

test("selection-scoped warnings include compiler configuration used by the selected source", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-query-config-warning-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, "package.json", JSON.stringify({ name: "warning-query", type: "module" }));
  await write(root, "tsconfig.json", JSON.stringify({
    extends: "@tsconfig/node22/tsconfig.json",
    compilerOptions: { module: "ESNext", moduleResolution: "Bundler" },
  }));
  await write(root, "src/app.ts", "import './helper.js'; export const app = true;\n");
  await write(root, "src/helper.ts", "export const helper = true;\n");

  const snapshot = await scanRepository(root);
  const app = snapshot.files.find((file) => file.path === "src/app.ts");
  const state = {
    repositoryId: "repository:warning-query",
    snapshot,
    stateRevision: "state:1",
    agentAnalysis: emptyAgentAnalysis(),
    rules: [],
    verificationRuns: [],
    validationErrors: [],
  };
  const repository = queryWorkspace(state, { collection: "warnings", limit: 20 });
  const selected = queryWorkspace(state, {
    collection: "warnings",
    selection: { kind: "file", id: app.id },
    limit: 20,
  });

  assert.equal(repository.items.length, 1);
  assert.equal(repository.items[0].code, "config-extends-skipped");
  assert.equal(selected.items.length, 1);
  assert.equal(selected.items[0].path, "tsconfig.json");
  assert.equal(selected.items[0].appliesToSelection, true);
});
