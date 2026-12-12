import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readSource, scanRepository } from "../src/analysis/scanner.js";
import { scan as scanLegacy } from "../src/scanner.js";
import { evaluateRule, parseRule } from "../src/server/rules.js";

test("indexes inline type imports with source locations and type-only resolution", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-inline-imports-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "package.json"), JSON.stringify({
    name: "@fixture/models",
    exports: { "./public": { types: "./model.ts", default: "./factory.js" } },
  }));
  await writeFile(path.join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { module: "ESNext", moduleResolution: "Bundler" },
  }));
  await writeFile(path.join(root, "model.ts"), "export interface Model { id: string }\n");
  await writeFile(path.join(root, "factory.ts"), "export function createModel() { return { id: 'one' }; }\n");
  await writeFile(path.join(root, "types.ts"), [
    'export type Model = import("./model.js").Model;',
    'export type Factory = typeof import("./factory.js").createModel;',
    'export type Missing = import("./missing.js").Missing;',
    'export type Public = import("@fixture/models/public").Model;',
  ].join("\n"));
  await writeFile(path.join(root, "runtime.ts"), 'export const load = () => import("./factory.js");\n');

  const snapshot = await scanRepository(root);
  const types = snapshot.edges.filter(edge => edge.from === "types.ts").sort((a, b) => a.line - b.line);
  const describe = edge => [edge.line, edge.specifier, edge.to, edge.kind, edge.typeOnly, edge.resolution];
  assert.deepEqual(types.map(describe), [
    [1, "./model.js", "model.ts", "import", true, "internal"],
    [2, "./factory.js", "factory.ts", "import", true, "internal"],
    [3, "./missing.js", null, "import", true, "unresolved"],
    [4, "@fixture/models/public", "model.ts", "import", true, "internal"],
  ]);
  assert.deepEqual(types[3].association.exportConditions, ["types"]);
  assert.equal(types[2].reason, "relative-target-missing");
  assert.equal(snapshot.coverage.unresolvedInternal, 1);
  assert.equal(snapshot.literalResolutionComplete, false);
  assert.equal(snapshot.dependencyResolutionComplete, false);
  const runtime = snapshot.edges.find(edge => edge.from === "runtime.ts");
  assert.deepEqual(describe(runtime), [1, "./factory.js", "factory.ts", "dynamic-import", false, "internal"]);

  const rule = parseRule(`
id: executable-factory-boundary
title: Block executable factory imports
requirement: Consumers must avoid executable imports of the factory.
categories: [Static analysis]
scope:
  include: [types.ts, runtime.ts]
rationale: Consumers may depend on the factory's types without loading it.
check:
  kind: forbid-import
  targets: [factory.ts]
`);
  const evaluation = evaluateRule(snapshot, rule);
  assert.deepEqual(evaluation.findings.map(finding => [finding.edgeId, finding.status]), [
    [runtime.id, "violation-found"],
  ]);
});

test("normalized scanner schema supports map drill-down and source ranges", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-contract-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "src", "rooms"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "rooms-app" }));
  await writeFile(
    path.join(root, "src", "rooms", "state.ts"),
    [
      "export type Room = { id: string };",
      "/** Loads a saved room. */",
      "export function loadRoom(id: string): Room {",
      "  return { id };",
      "}",
      "export function describe({ id }: { id: string } = { id: 'none' }): string { return id; }",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, "src", "main.ts"),
    "import { loadRoom, type Room } from './rooms/state.js';\nexport const room: Room = loadRoom('one');\n",
  );

  const snapshot = await scanRepository(root);
  assert.equal(snapshot.schemaVersion, 1);
  assert.equal(snapshot.packages[0].name, "rooms-app");
  assert.ok(snapshot.components.some((component) => component.path === "src/rooms"));

  const state = snapshot.files.find((file) => file.path === "src/rooms/state.ts");
  assert.match(state.id, /^file:/);
  assert.ok(state.exports.every((record) => typeof record === "object"));
  assert.equal(state.symbols.find((symbol) => symbol.name === "loadRoom").parameters[0].type, "string");
  assert.deepEqual(
    state.symbols.find((symbol) => symbol.name === "describe").parameters[0],
    { name: "{ id }", type: "{ id: string }", optional: true, rest: false, default: "{ id: 'none' }" },
  );

  const imports = snapshot.edges.filter((edge) => edge.specifier === "./rooms/state.js");
  assert.equal(imports.length, 2);
  assert.deepEqual(imports.map((edge) => edge.typeOnly).sort(), [false, true]);
  assert.ok(imports.every((edge) => edge.resolution === "internal"));

  const source = await readSource(snapshot, state.id, 2, 4);
  assert.deepEqual(
    { path: source.path, startLine: source.startLine, endLine: source.endLine },
    { path: "src/rooms/state.ts", startLine: 2, endLine: 4 },
  );
  assert.match(source.text, /Loads a saved room/);

  await writeFile(path.join(root, "src", "rooms", "state.ts"), "export const changed = true;\n");
  await assert.rejects(() => readSource(snapshot, state.id), /changed/);
});


test("indexes anonymous defaults and object-property callbacks without moving source locations", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-defaults-"));
  t.after(() => rm(root, { recursive:true, force:true }));
  await writeFile(path.join(root, "index.ts"), "export default function (value: string): string {\n  return value;\n}\nconst routes = { get: (id: number): number => id };\n");
  await writeFile(path.join(root, "arrow.js"), "export default () => 1;");
  const { files } = await scanRepository(root);
  const file = files.find(f=>f.path === "index.ts");
  assert.deepEqual(file.symbols.map(s => [s.name,s.kind,s.startLine,s.returnType]), [
    ["default","function",1,"string"], ["get","arrow",4,"number"]
  ]);
  assert.equal(file.symbols[1].parameters[0].name,"id");
  assert.equal(files.find(f=>f.path === "arrow.js").symbols[0].name,"default");
});

test("marks incomplete dependency evidence and preserves manifest package names", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-incomplete-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "src", "rooms"), { recursive: true });
  await mkdir(path.join(root, "packages", "engine"), { recursive: true });
  await mkdir(path.join(root, ".cthru", "rules"), { recursive: true });
  await mkdir(path.join(root, ".cthru", "cache"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({
    name: "fixture",
    workspaces: ["packages/*"],
  }));
  await writeFile(path.join(root, "packages", "engine", "package.json"), JSON.stringify({ name: "@org/engine" }));
  await writeFile(path.join(root, "packages", "engine", "index.ts"), "export const engine = true;\n");
  await writeFile(
    path.join(root, "base.json"),
    JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@room/*": ["src/rooms/*"] } } }),
  );
  await writeFile(path.join(root, "tsconfig.json"), JSON.stringify({ extends: "./base.json" }));
  await writeFile(path.join(root, "src", "rooms", "state.ts"), "export const state = true;\n");
  await writeFile(
    path.join(root, "src", "main.ts"),
    [
      "import { state } from '@room/state';",
      "import { engine } from '@org/engine';",
      "import missingEngine from '@org/engine/missing';",
      "const moduleName = './rooms/state.js';",
      "export const loaded = require(moduleName);",
    ].join("\n"),
  );
  await writeFile(path.join(root, "src", "broken.ts"), "export function broken( {\n");
  await writeFile(path.join(root, ".git-credentials"), "https://user:secret@example.test\n");
  await writeFile(path.join(root, ".cthru", "rules", "boundary.yaml"), "id: boundary\n");
  await writeFile(path.join(root, ".cthru", "analysis.json"), "{\"generated\":true}\n");
  await writeFile(path.join(root, ".cthru", "cache", "model.json"), "{\"cached\":true}\n");

  const snapshot = await scanRepository(root);
  assert.equal(snapshot.packages.find((item) => item.path === "packages/engine").name, "@org/engine");
  assert.equal(snapshot.edges.find((edge) => edge.specifier === "@room/state").resolution, "internal");
  assert.equal(snapshot.edges.find((edge) => edge.specifier === "@org/engine").resolution, "internal");
  assert.equal(snapshot.edges.find((edge) => edge.specifier === "@org/engine/missing").resolution, "unresolved");

  const computed = snapshot.edges.find((edge) => edge.computed);
  assert.equal(computed.kind, "require");
  assert.equal(computed.resolution, "unresolved");
  assert.equal(computed.specifier, "moduleName");

  const broken = snapshot.files.find((file) => file.path === "src/broken.ts");
  assert.equal(broken.analysisComplete, false);
  assert.ok(broken.parseDiagnostics.length > 0);
  assert.equal(snapshot.analysisComplete, false);

  const repositoryRule = snapshot.files.find((file) => file.path === ".cthru/rules/boundary.yaml");
  assert.ok(repositoryRule);
  assert.equal(snapshot.files.some((file) => file.path === ".cthru/analysis.json"), false);
  assert.equal(snapshot.files.some((file) => file.path.startsWith(".cthru/cache/")), false);
  assert.match((await readSource(snapshot, repositoryRule.id)).text, /id: boundary/);

  const credential = snapshot.files.find((file) => file.path === ".git-credentials");
  assert.equal(credential.readable, false);
  await assert.rejects(() => readSource(snapshot, credential.id), /credential material/);
});

test("records exact exports and treats declaration-file imports as type-only", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-exports-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "src"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "exports-fixture" }));
  await writeFile(path.join(root, "src", "types.ts"),
    "export interface Room { id: string }\nexport const roomVersion = 1;\n");
  await writeFile(
    path.join(root, "src", "index.ts"),
    [
      "export default function createRoom() { return {}; }",
      "export * as roomTypes from './types.js';",
      "export type { Room as PublicRoom } from './types.js';",
      "export { roomVersion as publicRoomVersion } from './types.js';",
      "export const version = 1;",
      "export type RoomId = string;",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, "src", "consumer.d.ts"),
    [
      "import { Room } from './types.js';",
      "import legacy = require('./types.js');",
      "export declare function useRoom(room: Room): void;",
    ].join("\n"),
  );

  const snapshot = await scanRepository(root);
  const index = snapshot.files.find((file) => file.path === "src/index.ts");
  assert.deepEqual(index.exports, [
    { name: "default", localName: "createRoom", typeOnly: false, line: 1, source: null },
    { name: "roomTypes", localName: "*", typeOnly: false, line: 2, source: "./types.js" },
    { name: "PublicRoom", localName: "Room", typeOnly: true, line: 3, source: "./types.js" },
    { name: "publicRoomVersion", localName: "roomVersion", typeOnly: false, line: 4, source: "./types.js" },
    { name: "version", localName: "version", typeOnly: false, line: 5, source: null },
    { name: "RoomId", localName: "RoomId", typeOnly: true, line: 6, source: null },
  ]);

  const declarationFile = snapshot.files.find((file) => file.path === "src/consumer.d.ts");
  const declarationEdges = snapshot.edges.filter((edge) => edge.sourceId === declarationFile.id);
  assert.equal(declarationEdges.length, 2);
  assert.ok(declarationEdges.every((edge) => edge.typeOnly));
  const aliasedTypeExport = snapshot.edges.find((edge) =>
    edge.sourceId === index.id && edge.kind === "re-export" && edge.typeOnly);
  assert.deepEqual(aliasedTypeExport.bindings, [{
    name: "PublicRoom", imported: "Room", exported: "PublicRoom",
    typeOnly: true, explicitTypeOnly: true,
  }]);
  const aliasedValueExport = snapshot.edges.find((edge) =>
    edge.sourceId === index.id && edge.kind === "re-export" && !edge.typeOnly &&
    edge.bindings.some((binding) => binding.exported === "publicRoomVersion"));
  assert.deepEqual(aliasedValueExport.bindings, [{
    name: "publicRoomVersion", imported: "roomVersion", exported: "publicRoomVersion",
    typeOnly: false, explicitTypeOnly: false,
  }]);

  const legacy = await scanLegacy(root);
  const legacyIndex = legacy.files.find((file) => file.path === "src/index.ts");
  assert.deepEqual(legacyIndex.exports,
    ["PublicRoom", "RoomId", "default", "publicRoomVersion", "roomTypes", "version"]);
  assert.equal(legacyIndex.exports.includes("createRoom"), false);
});

