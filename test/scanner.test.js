import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readSource, scan, workingTreeRevision } from "../src/scanner.js";
import { scanRepository } from "../src/analysis/scanner.js";

async function repository(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-scanner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "src", "feature"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "fixture" }));
  return root;
}

test("extracts files, declarations, exports, and typed dependency edges", async (t) => {
  const root = await repository(t);
  await writeFile(
    path.join(root, "src", "types.ts"),
    "export type Room = { id: string };\n",
  );
  await writeFile(
    path.join(root, "src", "state.ts"),
    [
      "import type { Room } from './types.js';",
      "/** Loads saved state. */",
      "export function loadRoom(id: string): Room { return { id }; }",
      "const internal = (value: number): number => value + 1;",
      "export const version = () => 1;",
      "export class Store { save(room: Room): void {} }",
      "export { Room as SavedRoom } from './types.js';",
    ].join("\n"),
  );
  await writeFile(path.join(root, "README.md"), "fixture");

  const snapshot = await scan(root);
  assert.equal(snapshot.name, "fixture");
  assert.match(snapshot.revision, /^sha256:[a-f0-9]{64}$/);
  assert.equal(snapshot.files.length, 4);
  assert.equal(snapshot.files.find((file) => file.path === "README.md").supported, false);

  const state = snapshot.files.find((file) => file.path === "src/state.ts");
  assert.equal(state.package, ".");
  assert.equal(state.component, "src");
  assert.deepEqual(state.exports, ["SavedRoom", "Store", "loadRoom", "version"]);
  assert.equal(state.symbols.find((symbol) => symbol.name === "loadRoom").doc, "Loads saved state.");
  assert.ok(state.symbols.some((symbol) => symbol.name === "internal"));
  const store = state.symbols.find((symbol) => symbol.name === "Store");
  assert.equal(state.symbols.find((symbol) => symbol.name === "save").parentId, store.id);

  const typeImport = snapshot.edges.find((edge) => edge.kind === "import");
  assert.equal(typeImport.to, "src/types.ts");
  assert.equal(typeImport.status, "resolved");
  assert.equal(typeImport.typeOnly, true);
  assert.equal(snapshot.edges.find((edge) => edge.kind === "reexport").typeOnly, false);
});

test('parsed-fact cache reuses unchanged files while resolution follows current configuration', async (t) => {
  const root = await repository(t);
  await mkdir(path.join(root, 'src', 'a'), { recursive: true });
  await mkdir(path.join(root, 'src', 'b'), { recursive: true });
  await writeFile(path.join(root, 'src', 'a', 'value.ts'), 'export const value = "a";\n');
  await writeFile(path.join(root, 'src', 'b', 'value.ts'), 'export const value = "b";\n');
  await writeFile(path.join(root, 'src', 'app.ts'), 'import { value } from "@data/value"; export const current = value;\n');
  const config = target => writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { baseUrl: '.', paths: { '@data/*': [`src/${target}/*`] } },
  }));
  const cache = new Map();
  await config('a');
  const first = await scan(root, { parseCache: cache });
  const second = await scan(root, { parseCache: cache });
  assert.equal(second.coverage.reusedParsedFiles, second.coverage.parsedFiles);
  const withoutCacheMetric = snapshot => ({
    ...snapshot, coverage: { ...snapshot.coverage, reusedParsedFiles: 0 },
  });
  assert.deepEqual(withoutCacheMetric(second), withoutCacheMetric(first),
    'a warm scan must have the same structural outcome as a full parse');

  await writeFile(path.join(root, 'src', 'app.ts'), 'import { value } from "@data/value"; export const current = value + "!";\n');
  const edited = await scan(root, { parseCache: cache });
  assert.equal(edited.coverage.reusedParsedFiles, edited.coverage.parsedFiles - 1);
  await config('b');
  const reconfigured = await scan(root, { parseCache: cache });
  const edge = reconfigured.edges.find(item => item.from === 'src/app.ts');
  assert.equal(edge.to, 'src/b/value.ts');
  assert.equal(reconfigured.coverage.reusedParsedFiles, 0,
    'compiler option changes invalidate reference facts while dependency resolution reruns');
  const fullReconfigured = await scan(root);
  assert.deepEqual(withoutCacheMetric(reconfigured), withoutCacheMetric(fullReconfigured),
    'the conservative configuration path must match an uncached scan');
  assert.ok(cache.size > reconfigured.coverage.parsedFiles,
    'entries outside the latest scan remain warm until the bounded cache needs to evict them');
});

test('narrowing scan scope keeps unchanged parse facts warm for a later full scan', async (t) => {
  const root = await repository(t);
  await writeFile(path.join(root, 'src', 'one.ts'), 'export const one = 1;\n');
  await writeFile(path.join(root, 'src', 'two.ts'), 'export const two = 2;\n');
  const cache = new Map();
  const first = await scan(root, { parseCache: cache });
  await scan(root, { parseCache: cache, scope: ['src/one.ts'] });
  const restored = await scan(root, { parseCache: cache });
  assert.equal(restored.coverage.parsedFiles, first.coverage.parsedFiles);
  assert.equal(restored.coverage.reusedParsedFiles, restored.coverage.parsedFiles,
    'scope tuning must not evict unchanged facts that still fit the bounded cache');
});

test('a serialized snapshot safely reuses parse facts after restart while configuration changes invalidate them', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cthru-persisted-parse-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'persisted-parse', type: 'module' }));
  await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler' },
  }));
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'src', 'value.ts'), [
    'export const value = 1;',
    'export function parse(x: string): number;',
    'export function parse(x: number): number;',
    'export function parse(x: string | number) { return Number(x); }',
  ].join('\n'));
  await writeFile(path.join(root, 'src', 'app.ts'), [
    "import { value } from './value'; import { parse } from './value';",
    "import { value as number } from './value'; export { value, parse, number };",
  ].join('\n'));

  const first = await scanRepository(root);
  const serialized = JSON.parse(JSON.stringify(first));
  // Large persisted snapshots restore this alias after loading the blob.
  for (const file of serialized.files) {
    delete file.exportRecords;
    file.exportRecords = file.exports;
  }
  const reopened = await scanRepository(root, { previousSnapshot: serialized });
  assert.equal(reopened.coverage.reusedParsedFiles, reopened.coverage.parsedFiles);
  assert.deepEqual(reopened.edges, first.edges);
  assert.deepEqual(reopened.files.flatMap((file) => file.symbols), first.files.flatMap((file) => file.symbols));

  await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext' },
  }));
  const reconfigured = await scanRepository(root, { previousSnapshot: serialized });
  assert.equal(reconfigured.coverage.reusedParsedFiles, 0);
  assert.equal(reconfigured.edges.find((edge) => edge.specifier === './value').reason,
    'node-esm-extension-required');
});

test('inventory verification includes unsupported files only when requested', async (t) => {
  const root = await repository(t);
  const asset = path.join(root, 'image.bin');
  const lockfile = path.join(root, 'pnpm-lock.yaml');
  await writeFile(asset, Buffer.from([1, 2, 3]));
  await writeFile(lockfile, "lockfileVersion: '9.0'\nimporters: {}\n");
  const sourceRevision = await workingTreeRevision(root);
  const inventoryRevision = await workingTreeRevision(root, { verifyInventory: true });
  await writeFile(asset, Buffer.from([4, 5, 6]));
  assert.equal(await workingTreeRevision(root), sourceRevision);
  assert.notEqual(await workingTreeRevision(root, { verifyInventory: true }), inventoryRevision);
  await writeFile(lockfile, "lockfileVersion: '9.0'\nimporters:\n  .: {}\n");
  assert.notEqual(await workingTreeRevision(root), sourceRevision,
    'lockfile evidence changes the source revision used to validate dependency classifications');
});

test("resolves tsconfig aliases and labels external and unresolved references", async (t) => {
  const root = await repository(t);
  await writeFile(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@app/*": ["src/*"] } } }),
  );
  await writeFile(path.join(root, "src", "feature", "value.ts"), "export const value = 1;\n");
  await writeFile(
    path.join(root, "src", "main.ts"),
    [
      "import { value } from '@app/feature/value';",
      "import fs from 'node:fs';",
      "import missing from './missing.js';",
      "export const lazy = () => import('./feature/value.js');",
    ].join("\n"),
  );

  const snapshot = await scan(root);
  const bySpecifier = new Map(snapshot.edges.map((edge) => [edge.specifier, edge]));
  assert.equal(bySpecifier.get("@app/feature/value").to, "src/feature/value.ts");
  assert.equal(bySpecifier.get("node:fs").status, "external");
  assert.equal(bySpecifier.get("./missing.js").status, "unresolved");
  assert.equal(bySpecifier.get("./feature/value.js").kind, "dynamic");
});

test("safe source reads detect stale content and block sensitive paths", async (t) => {
  const root = await repository(t);
  const sourcePath = path.join(root, "src", "state.ts");
  await writeFile(sourcePath, "export const state = 1;\n");
  await writeFile(path.join(root, ".env"), "TOKEN=secret\n");
  const snapshot = await scan(root);

  assert.equal(await readSource(snapshot, "src/state.ts"), "export const state = 1;\n");
  await assert.rejects(() => readSource(snapshot, ".env"), /credential material/);
  await assert.rejects(() => readSource(snapshot, "../outside.ts"), /normalized/);

  await writeFile(sourcePath, "export const state = 2;\n");
  await assert.rejects(() => readSource(snapshot, "src/state.ts"), /changed/);
});

test("skips symbolic links instead of traversing them", async (t) => {
  if (process.platform === "win32") {
    t.skip("Creating symlinks commonly requires elevated Windows privileges");
  }
  const root = await repository(t);
  await writeFile(path.join(root, "src", "real.ts"), "export const real = true;\n");
  await symlink(path.join(root, "src", "real.ts"), path.join(root, "src", "linked.ts"));

  const snapshot = await scan(root);
  assert.equal(snapshot.files.some((file) => file.path === "src/linked.ts"), false);
  assert.ok(snapshot.warnings.some((warning) => warning.code === "symlink-skipped"));
});
