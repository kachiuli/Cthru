import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { scanRepository } from "../src/analysis/scanner.js";

async function write(root, relative, contents) {
  const filename = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, contents);
}

function relativeResolution(root, importer, specifier, options) {
  const resolved = ts.resolveModuleName(
    specifier,
    path.join(root, ...importer.split("/")),
    options,
    ts.sys,
  ).resolvedModule?.resolvedFileName;
  return resolved
    ? path.relative(root, resolved).replaceAll("\\", "/")
    : null;
}

test("matches TypeScript's exact and longest-prefix path alias selection", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-path-aliases-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await write(root, "package.json", JSON.stringify({ name: "path-alias-fixture", type: "module" }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: {
      module: "ESNext",
      moduleResolution: "Bundler",
      baseUrl: ".",
      paths: {
        "#/*": ["src/broad/*"],
        "#/feature/*": ["src/feature/*"],
        "#/feature/exact": ["src/exact.ts"],
        "#/fallback/*": ["src/not-present/*", "src/feature/*"],
        "#/tie/*": ["src/first/*"],
        "#/tie/*/end": ["src/second/*"],
        "ab*bc": ["src/overlap.ts"],
      },
    },
  }));
  await write(root, "src/exact.ts", "export const source = 'exact';\n");
  await write(root, "src/feature/tool.ts", "export const source = 'feature';\n");
  await write(root, "src/broad/feature/exact.ts", "export const source = 'broad-exact';\n");
  await write(root, "src/broad/feature/tool.ts", "export const source = 'broad-tool';\n");
  await write(root, "src/broad/feature/missing.ts", "export const source = 'broad-missing';\n");
  await write(root, "src/first/value/end.ts", "export const source = 'first-tie';\n");
  await write(root, "src/second/value.ts", "export const source = 'second-tie';\n");
  await write(root, "src/overlap.ts", "export const source = 'overlap';\n");
  await write(root, "entry.ts", [
    "import { source as exact } from '#/feature/exact';",
    "import { source as tool } from '#/feature/tool';",
    "import { source as missing } from '#/feature/missing';",
    "import { source as fallback } from '#/fallback/tool';",
    "import { source as tie } from '#/tie/value/end';",
    "import { source as overlap } from 'abc';",
    "export { exact, tool, missing, fallback, tie, overlap };",
  ].join("\n"));

  const configPath = path.join(root, "tsconfig.json");
  const loaded = ts.readConfigFile(configPath, ts.sys.readFile);
  assert.equal(loaded.error, undefined);
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, root, {}, configPath);
  const expected = {
    "#/feature/exact": "src/exact.ts",
    "#/feature/tool": "src/feature/tool.ts",
    "#/feature/missing": null,
    "#/fallback/tool": "src/feature/tool.ts",
    "#/tie/value/end": "src/first/value/end.ts",
    abc: null,
  };
  for (const [specifier, resolution] of Object.entries(expected)) {
    assert.equal(relativeResolution(root, "entry.ts", specifier, parsed.options), resolution);
  }

  const snapshot = await scanRepository(root);
  const edges = snapshot.edges.filter((edge) => edge.from === "entry.ts");
  const edge = (specifier) => edges.find((candidate) => candidate.specifier === specifier);
  assert.equal(edge("#/feature/exact").to, expected["#/feature/exact"]);
  assert.equal(edge("#/feature/tool").to, expected["#/feature/tool"]);
  assert.equal(edge("#/fallback/tool").to, expected["#/fallback/tool"]);
  assert.equal(edge("#/tie/value/end").to, expected["#/tie/value/end"]);
  assert.equal(edge("abc").targetId, null);
  assert.notEqual(edge("abc").resolutionKind, "tsconfig-path");
  assert.equal(edge("#/feature/missing").targetId, null);
  assert.equal(edge("#/feature/missing").resolutionKind, "tsconfig-path-unresolved");
  assert.equal(edge("#/feature/missing").reason, "configured-path-target-missing");
});
