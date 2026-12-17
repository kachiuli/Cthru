import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { scanRepository } from "../src/analysis/scanner.js";
import { resolutionSummary } from "../src/resolution-status.js";
import { evaluateRule, parseRule } from "../src/server/rules.js";
import { buildDesignCatalog } from "../src/server/design-context.js";
import { buildIndex } from "../src/web/items.js";
import { structuralDiagram } from "../src/web/diagram-model.js";
import { inspector } from "../src/web/inspector.js";
import { dependencyTypeLabel } from "../src/dependency-description.js";

async function write(root, relative, contents) {
  const filename = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, contents);
}

function resolveWithTypeScript(root, importer, specifier, options, resolutionMode) {
  const result = ts.resolveModuleName(
    specifier,
    path.join(root, ...importer.split("/")),
    options,
    ts.sys,
    undefined,
    undefined,
    resolutionMode,
  ).resolvedModule?.resolvedFileName;
  return result ? path.relative(root, result).replaceAll("\\", "/") : null;
}

for (const mode of ["Node16", "NodeNext"]) {
  test(`${mode} ESM requires explicit relative specifiers while require-mode imports retain fallback`, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), `cthru-${mode.toLowerCase()}-relative-`));
    t.after(() => rm(root, { recursive: true, force: true }));

    await write(root, "package.json", JSON.stringify({ name: "relative-fixture", type: "module" }));
    await write(root, "tsconfig.json", JSON.stringify({
      compilerOptions: { module: mode, moduleResolution: mode, target: "ES2022" },
      include: ["src/**/*"],
    }));
    await write(root, "src/esm.ts", [
      "import { value as staticValue } from './static-dir';",
      "export const dynamicValue = import('./dynamic-dir');",
      "export const requiredValue = require('./require-dir');",
      "export { staticValue };",
    ].join("\n"));
    await write(root, "src/common.cts", "import { value } from './common-dir'; export { value };\n");
    await write(root, "src/explicit-importer.ts", "import { value } from './explicit.js'; export { value };\n");
    for (const directory of ["static-dir", "dynamic-dir", "require-dir", "common-dir"]) {
      await write(root, `src/${directory}/index.ts`, `export const value = '${directory}';\n`);
    }
    await write(root, "src/explicit-source.ts", "export const value = 'explicit';\n");
    // The emitted spelling remains .js while TypeScript resolves its source.
    await write(root, "src/explicit.js", "export { value } from './explicit-source.js';\n");

    const configPath = path.join(root, "tsconfig.json");
    const loaded = ts.readConfigFile(configPath, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, root, {}, configPath);
    assert.equal(resolveWithTypeScript(root, "src/esm.ts", "./static-dir", parsed.options, ts.ModuleKind.ESNext), null);
    assert.equal(resolveWithTypeScript(root, "src/esm.ts", "./dynamic-dir", parsed.options, ts.ModuleKind.ESNext), null);
    assert.equal(
      resolveWithTypeScript(root, "src/common.cts", "./common-dir", parsed.options, ts.ModuleKind.CommonJS),
      "src/common-dir/index.ts",
    );

    const snapshot = await scanRepository(root);
    const edge = (file, specifier) => snapshot.edges.find((candidate) => (
      candidate.from === file && candidate.specifier === specifier
    ));
    for (const specifier of ["./static-dir", "./dynamic-dir"]) {
      assert.equal(edge("src/esm.ts", specifier).targetId, null);
      assert.equal(edge("src/esm.ts", specifier).resolutionKind, "relative-unresolved");
      assert.equal(edge("src/esm.ts", specifier).reason, "node-esm-extension-required");
      assert.deepEqual(edge("src/esm.ts", specifier).association?.candidatePaths, [
        "src/" + specifier.slice(2) + "/index.ts",
      ], "a possible source file is a lead, not a resolved Node target");
    }
    assert.equal(edge("src/esm.ts", "./require-dir").to, "src/require-dir/index.ts");
    assert.equal(edge("src/common.cts", "./common-dir").to, "src/common-dir/index.ts");
    assert.equal(edge("src/explicit-importer.ts", "./explicit.js").to, "src/explicit.js");
    assert.equal(snapshot.dependencyResolutionComplete, false);
  });
}

test("uses TypeScript extension substitution before JavaScript with real-JS fallback", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-extension-substitution-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await write(root, "package.json", JSON.stringify({
    name: "extension-order",
    type: "module",
    exports: { "./dual": "./src/dual.js" },
  }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: { allowJs: true, module: "NodeNext", moduleResolution: "NodeNext" },
  }));
  await write(root, "src/main.ts", [
    "import './dual.js';",
    "import './module.mjs';",
    "import './common.cjs';",
    "import './only.js';",
    "import './jsx-source.jsx';",
    "import './js-fallback.js';",
    "import 'extension-order/dual';",
  ].join("\n"));
  for (const filename of ["dual.js", "dual.ts", "module.mjs", "module.mts", "common.cjs", "common.cts", "only.js"]) {
    await write(root, `src/${filename}`, `export const identity = '${filename}';\n`);
  }
  await write(root, "src/jsx-source.ts", "export const identity = 'jsx-to-ts';\n");
  await write(root, "src/js-fallback.jsx", "export const identity = 'js-to-jsx';\n");

  const configPath = path.join(root, "tsconfig.json");
  const loaded = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, root, {}, configPath);
  const expected = {
    "./dual.js": "src/dual.ts",
    "./module.mjs": "src/module.mts",
    "./common.cjs": "src/common.cts",
    "./only.js": "src/only.js",
    "./jsx-source.jsx": "src/jsx-source.ts",
    "./js-fallback.js": "src/js-fallback.jsx",
  };
  for (const [specifier, target] of Object.entries(expected)) {
    assert.equal(
      resolveWithTypeScript(root, "src/main.ts", specifier, parsed.options, ts.ModuleKind.ESNext),
      target,
    );
  }

  const snapshot = await scanRepository(root);
  const edge = (specifier) => snapshot.edges.find((candidate) => (
    candidate.from === "src/main.ts" && candidate.specifier === specifier
  ));
  for (const [specifier, target] of Object.entries(expected)) assert.equal(edge(specifier).to, target);
  const workspace = edge("extension-order/dual");
  assert.equal(workspace.to, "src/dual.ts");
  assert.equal(workspace.resolutionKind, "workspace-export");
  assert.equal(workspace.association.kind, "package-export");
  assert.equal(workspace.association.sourcePath, "src/dual.ts");
});

test("extensionless TypeScript imports prefer TypeScript sources before JavaScript siblings", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-extensionless-order-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await write(root, "package.json", JSON.stringify({ name: "extensionless-order", type: "module" }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: { allowJs: true, module: "ESNext", moduleResolution: "Bundler" },
    include: ["src/**/*"],
  }));
  await write(root, "src/main.ts", "import { value } from './dual'; export { value };\n");
  await write(root, "src/dual.ts", "export const value = 'typescript';\n");
  await write(root, "src/dual.js", "export const value = 'javascript';\n");

  const configPath = path.join(root, "tsconfig.json");
  const loaded = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, root, {}, configPath);
  assert.equal(
    resolveWithTypeScript(root, "src/main.ts", "./dual", parsed.options, ts.ModuleKind.ESNext),
    "src/dual.ts",
  );

  const snapshot = await scanRepository(root);
  const edge = snapshot.edges.find((candidate) => candidate.specifier === "./dual");
  assert.equal(edge.to, "src/dual.ts");
  assert.equal(snapshot.literalResolutionComplete, true);
});

test("Bundler relative resolution treats dotted stems as filenames and rejects unsupported extensionless targets", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-bundler-relative-validity-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await write(root, "package.json", JSON.stringify({ name: "bundler-relative", type: "module" }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: { module: "ESNext", moduleResolution: "Bundler" },
    include: ["src/**/*"],
  }));
  await write(root, "src/main.ts", [
    "import { fixture } from './legacy-index.fixture';",
    "import { testValue } from './legacy-index.test';",
    "import { unsupported } from './unsupported';",
    "export { fixture, testValue, unsupported };",
  ].join("\n"));
  await write(root, "src/legacy-index.fixture.ts", "export const fixture = true;\n");
  await write(root, "src/legacy-index.test.ts", "export const testValue = true;\n");
  await write(root, "src/unsupported.mts", "export const unsupported = true;\n");
  await write(root, "src/runtime.mjs", "export const runtime = true;\n");
  await write(root, "src/runtime.d.mts", "export declare const runtime: boolean;\n");
  await write(root, "src/theme.css", "body { color: blue; }\n");
  await write(root, "src/runtime-user.ts", [
    "import { runtime } from './runtime.mjs';",
    "import './theme.css';",
    "export { runtime };",
  ].join("\n"));

  const configPath = path.join(root, "tsconfig.json");
  const loaded = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, root, {}, configPath);
  const expected = new Map([
    ["./legacy-index.fixture", "src/legacy-index.fixture.ts"],
    ["./legacy-index.test", "src/legacy-index.test.ts"],
    ["./unsupported", null],
  ]);
  for (const [specifier, target] of expected) {
    assert.equal(
      resolveWithTypeScript(root, "src/main.ts", specifier, parsed.options, ts.ModuleKind.ESNext),
      target,
    );
  }

  const snapshot = await scanRepository(root);
  const edge = (specifier) => snapshot.edges.find((candidate) => candidate.specifier === specifier);
  for (const [specifier, target] of expected) assert.equal(edge(specifier).to, target);
  assert.equal(edge("./unsupported").resolutionKind, "relative-unresolved");
  assert.deepEqual(edge("./unsupported").association?.candidatePaths, ["src/unsupported.mts"]);
  assert.equal(edge("./runtime.mjs").to, "src/runtime.mjs",
    "a declaration selected for type checking must not replace the executable runtime target");
  assert.equal(edge("./theme.css").reason, "unsupported-asset-reference");
  assert.deepEqual(edge("./theme.css").association, {
    kind: "unsupported-asset", sourcePath: "src/theme.css",
  });
  assert.equal(snapshot.coverage.unsupportedAssetReferences, 1);
  assert.match(resolutionSummary(snapshot), /1 existing asset reference needs bundler support confirmation/);
  assert.equal(snapshot.literalResolutionComplete, false);
});

test("an explicit Next app maps existing CSS resources without certifying ordinary Bundler assets", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-app-css-"));
  t.after(() => rm(root, { recursive:true, force:true }));
  const config = plugins => JSON.stringify({compilerOptions:{
    module:"ESNext", moduleResolution:"Bundler", jsx:"preserve", plugins,
  }});
  const manifest = JSON.stringify({dependencies:{next:"16.0.0"}});
  await write(root, "package.json", manifest);
  await write(root, "tsconfig.json", config([{name:"next"}]));
  await write(root, "src/app/layout.tsx", [
    'import "./globals.css";',
    'import styles from "./panel.module.css";',
    'export const label = styles.title;',
    'import missing from "./gone.module.css";',
    'import raw from "./plain.css";',
    'import "./upper.CSS";',
    'import "./theme.scss";',
    'import "./base.sass";',
    'import "./palette.less";',
    'export {raw,missing};',
  ].join("\n"));
  for (const sheet of ["globals.css","panel.module.css","plain.css","upper.CSS","theme.scss","base.sass","palette.less"])
    await write(root, "src/app/" + sheet, ".title {}");
  await write(root,"tools/script.ts",'import "../src/app/globals.css";');
  const read = async () => (await scanRepository(root));
  const snapshot = await read();
  const edge = specifier => snapshot.edges.find(e => e.specifier === specifier);
  for (const name of ["globals.css","panel.module.css"]) {
    const style = edge("./" + name);
    assert.equal(style.to, "src/app/" + name);
    assert.equal(style.resolutionKind, "stylesheet");
    assert.equal(style.association.kind, "next-css");
    assert.equal(style.association.manifestPath, "package.json");
    assert.equal(style.association.configPath, "tsconfig.json");
    const file = snapshot.files.find(file => file.id === style.targetId);
    assert.equal(file.analysisStatus,"css-imports-only");
    assert.equal(file.analysisComplete,false);
    assert.equal(file.supported,false, "a stylesheet is not a parsed JavaScript module");
  }
  assert.equal(snapshot.coverage.stylesheetReferences,2);
  assert.equal(edge("./gone.module.css").targetId,null);
  assert.equal(edge("./plain.css").targetId,null);
  assert.equal(edge("../src/app/globals.css").targetId,null);
  await write(root, "tsconfig.json", config([]));
  assert.equal((await read()).coverage.stylesheetReferences,0);
  await write(root, "tsconfig.json", config([{name:"next"}]));
  await write(root, "package.json", "{}");
  assert.equal((await read()).coverage.stylesheetReferences,0);
  await write(root, "tsconfig.json", JSON.stringify({compilerOptions:{module:"CommonJS"}}));
  const fallback = await read();
  for (const specifier of ["./upper.CSS", "./theme.scss", "./base.sass", "./palette.less"])
    assert.equal(fallback.edges.find(e => e.specifier === specifier).reason,"unsupported-asset-reference",specifier);
  assert.equal(fallback.edges.find(e => e.specifier === "./globals.css").targetId,null,
    "an exact stylesheet filename alone cannot prove the configured loader supports it");
});

test("Vite client CSS is a verified asset path, without a JavaScript load or a verified build", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-vite-css-"));
  t.after(() => rm(root, { recursive:true, force:true }));
  const manifest = JSON.stringify({type:"module",devDependencies:{vite:"^8.3.6"}});
  const config = {module:"esnext",moduleResolution:"bundler",types:["vite/client"]};
  await write(root,"package.json",manifest);
  await write(root,"tsconfig.json",JSON.stringify({compilerOptions:config}));
  await write(root,"app.ts",'import "./screen.css";');
  await write(root,"screen.css","body { margin: 0 }");
  const snapshot = await scanRepository(root);
  const [edge] = snapshot.edges;
  assert.equal(edge.to,"screen.css");
  const refreshed = await scanRepository(root,{previousSnapshot:snapshot});
  assert.deepEqual(refreshed.edges,snapshot.edges);
  await write(root,"package.json","{}");
  const changed = await scanRepository(root,{previousSnapshot:refreshed});
  assert.equal(changed.edges[0].reason,"unsupported-asset-reference");
  await write(root,"package.json",manifest);
  assert.equal(edge.resolutionKind,"stylesheet");
  assert.equal(edge.moduleLoad,"asset");
  assert.deepEqual(edge.association,{
    kind:"vite-css",sourcePath:"screen.css",manifestPath:"package.json",
    configPath:"tsconfig.json",viteVersion:"^8.3.6",transformVerified:false,
  });
  assert.equal(snapshot.coverage.stylesheetReferences,1);
  assert.equal(snapshot.coverage.unresolvedLiterals,0);
  assert.equal(snapshot.coverage.reviewReferences,0);
  assert.match(resolutionSummary(snapshot), /stylesheet.*transformation/i);
  const view = {snapshot,repositoryId:"repository:vite",stateRevision:"state:one",
    rules:[],agentAnalysis:{groups:[],roles:[],relationships:[],assessments:[]}};
  const idx = buildIndex(snapshot,view.agentAnalysis);
  const html = inspector(view,idx.getAny(edge.id),idx);
  assert.match(html,/Vite declaration/);
  assert.doesNotMatch(html,/Next\.js|Runtime import/);
  const [style] = (await buildDesignCatalog(view)).refs;
  assert.equal(style.type,"stylesheet");
  assert.equal(dependencyTypeLabel(style),"Stylesheet import");
  const rule = parseRule(`id: no-runtime
title: Limit JavaScript imports
requirement: Only consume assets.
categories: [Codebase]
scope: {include: [app.ts]}
rationale: Keep the entry point isolated.
check: {kind: forbid-import, targets: [screen.css]}`);
  assert.deepEqual(evaluateRule(snapshot,rule).findings,[]);

  await write(root,"app.ts",[
    'import "./missing.css";', 'import "./screen.css?raw";',
    'import styles from "./screen.css";', 'export { styles };',
  ].join("\n"));
  await write(root,"other/package.json","{}");
  await write(root,"other/start.ts",'import "./screen.css";');
  await write(root,"other/screen.css","");
  const unknown = await scanRepository(root);
  assert.equal(unknown.coverage.stylesheetReferences,0);
  assert.equal(unknown.coverage.unresolvedLiterals,4);

  await write(root,"app.ts",'import "./screen.css";');
  for (const options of [{types:[]},{moduleResolution:"Node10"},{plugins:[{name:"custom-loader"}]}]) {
    await write(root,"tsconfig.json",JSON.stringify({compilerOptions:{...config,...options}}));
    assert.equal((await scanRepository(root)).coverage.stylesheetReferences,0);
  }
  await write(root,"tsconfig.json",JSON.stringify({extends:"./absent.json",compilerOptions:config}));
  assert.equal((await scanRepository(root)).coverage.stylesheetReferences,0);
});

test("a Vite workspace stylesheet retains the public export and loader evidence across refresh", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-export-css-"));
  t.after(() => rm(root, {recursive:true, force:true}));
  const manifest = {workspaces:["packages/*"], dependencies:{"@demo/ui":"workspace:*"}};
  const enableVite = () => write(root,"package.json",JSON.stringify({...manifest,devDependencies:{vite:"^8.3.6"}}));
  await enableVite();
  await write(root,"tsconfig.json",JSON.stringify({compilerOptions:{
    module:"ESNext",moduleResolution:"Bundler",types:["vite/client"],
  }}));
  await write(root,"packages/ui/package.json",JSON.stringify({name:"@demo/ui",exports:{
    "./style.css":"./style.css", "./gone.css":"./missing.css",
    "./custom.css":"./custom.scss", "./upper.CSS":"./upper.CSS",
  }}));
  await write(root,"main.ts",[
    'import "./a.css";','import "@demo/ui/style.css";','import "@demo/ui/gone.css";',
    'import "@demo/ui/custom.css";', 'import "@demo/ui/upper.CSS";',
  ].join("\n"));
  await write(root,"packages/ui/style.css","body {}");
  await write(root,"packages/ui/upper.CSS","body {}");
  await write(root,"packages/ui/custom.scss","body {}");
  await write(root,"a.css","");
  const snapshot = await scanRepository(root);
  const exported = scan => scan.edges.find(e => e.specifier === "@demo/ui/style.css");
  const style = exported(snapshot);
  assert.equal(style.to,"packages/ui/style.css");
  assert.equal(style.moduleLoad,"asset");
  assert.equal(style.resolutionKind,"stylesheet");
  assert.equal(style.association.exportTarget,"./style.css");
  assert.equal(style.workspaceDeclaration.targetPackageName,"@demo/ui");
  assert.equal(style.dependencyDeclaration.specifier,"workspace:*");
  assert.equal(snapshot.coverage.stylesheetReferences,2);
  assert.equal(snapshot.edges.find(e => e.specifier.endsWith("/gone.css")).resolution,"unresolved");
  for (const requested of ["@demo/ui/custom.css","@demo/ui/upper.CSS"]) {
    const unverified = snapshot.edges.find(e => e.specifier === requested);
    assert.equal(unverified.moduleLoad,"uncertain");
    assert.equal(unverified.resolution,"unresolved");
  }
  const view = {snapshot,rules:[],agentAnalysis:{groups:[],roles:[],relationships:[],assessments:[]}};
  const idx = buildIndex(snapshot,view.agentAnalysis);
  const html = inspector(view,idx.getAny(style.id),idx);
  assert.match(html,/Vite declaration/);
  assert.match(html,/Public export/);
  assert.doesNotMatch(html,/Runtime import/);

  await write(root,"package.json",JSON.stringify(manifest));
  const unknown = await scanRepository(root,{previousSnapshot:snapshot});
  assert.equal(exported(unknown).resolution,"unresolved");
  assert.equal(exported(unknown).reason,"unsupported-asset-reference");
  assert.equal(exported(unknown).moduleLoad,"uncertain");
  assert.equal(exported(unknown).association.exportTarget,"./style.css");
  await enableVite();
  assert.deepEqual(exported(await scanRepository(root,{previousSnapshot:unknown})),style);
});

test("reachable CSS imports keep line evidence, stop at cycles and never become executable imports", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-css-chain-"));
  t.after(() => rm(root, {recursive:true, force:true}));
  await write(root,"package.json",JSON.stringify({devDependencies:{vite:"^8.3.6"}}));
  await write(root,"tsconfig.json",JSON.stringify({compilerOptions:{
    module:"ESNext",moduleResolution:"Bundler",types:["vite/client"],
  }}));
  await write(root,"main.ts",'import "./a.css";');
  await write(root,"a.css",[
    '/* @import "./hidden.css"; */',
    '@import "https://example.org/no.css";',
    '@import url("./url.css");',
    "@import './styles/b.css';",
    'a { content: \'@import "./hidden.css";\' }',
  ].join("\r\n"));
  await write(root,"styles/b.css",'@import "../a.css";\n@import "./missing.css";');
  await write(root,"hidden.css",'@import "./a.css";');
  await write(root,"url.css","");
  const snapshot = await scanRepository(root);
  assert.deepEqual(snapshot.edges.map(e => [e.from,e.line,e.to,e.moduleLoad]).sort(),[
    ["a.css",4,"styles/b.css","asset"],["main.ts",1,"a.css","asset"],
    ["styles/b.css",1,"a.css","asset"],["styles/b.css",2,null,"asset"],
  ]);
  const link = snapshot.edges.find(e => e.from === "a.css");
  assert.equal(link.specifier,"./styles/b.css");
  assert.equal(link.resolutionKind,"stylesheet");
  assert.equal(link.association.transformVerified,false);
  assert.equal(snapshot.coverage.unresolvedLiterals,1);
  assert.equal(snapshot.coverage.stylesheetReferences,3);
  assert.equal(snapshot.coverage.stylesheetImportFiles,2);
  assert.equal(snapshot.coverage.parsedFiles,1);
  assert.match(resolutionSummary(snapshot),/partial CSS/i);
  const view = {snapshot,rules:[],agentAnalysis:{groups:[],roles:[],relationships:[],assessments:[]}};
  const idx = buildIndex(snapshot,view.agentAnalysis);
  const missing = snapshot.edges.find(e => !e.to);
  const diagram = structuralDiagram("component",view,idx,null);
  assert.ok(diagram.edges.some(edge => edge.kind === "stylesheet" && edge.refs.includes(link)));
  assert.match(inspector(view,idx.getAny(link.sourceId),idx),/Partial CSS/);
  const evidence = inspector(view,idx.getAny(missing.id),idx);
  assert.match(evidence,/Stylesheet import/);
  assert.doesNotMatch(evidence,/Runtime load/);
  assert.deepEqual((await scanRepository(root,{previousSnapshot:snapshot})).edges,snapshot.edges);
  for (const options of [{scope:["**/*.ts"]},{maxTotalAnalyzedBytes:24}]) {
    const limited = await scanRepository(root,options);
    assert.equal(limited.edges.length,1);
    assert.equal(limited.coverage.skippedStylesheets,1);
    assert.equal(limited.dependencyResolutionComplete,false);
    const catalog = await buildDesignCatalog({...view,snapshot:limited});
    assert.equal(catalog.nodes.find(node => node.id === "repository").analysisComplete,false);
  }
  await write(root,"package.json","{}");
  const unknown = await scanRepository(root,{previousSnapshot:snapshot});
  assert.equal(unknown.edges.length,1);
  assert.equal(unknown.edges[0].to,null);
});

test("Vite raw and URL queries associate existing relative assets without certifying a loader", async t => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "cthru-vite-asset-query-"));
  t.after(() => rm(parent, { recursive:true, force:true }));
  const root = path.join(parent,"repository");
  await mkdir(root);
  const outside = path.join(parent,"outside.svg");
  await writeFile(outside, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  const outsideSpecifier = "../outside.svg?raw";
  await write(root, "package.json", JSON.stringify({
    name:"vite-assets", private:true, type:"module", devDependencies:{vite:"8.3.6"},
  }));
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions:{module:"ESNext",moduleResolution:"Bundler"},
    include:["*.ts"],
  }));
  await write(root, "tile.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  await write(root, "logo.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  await write(root, "module.ts", "export const value = true;\n");
  await write(root, ".env", "TOKEN=fixture-secret\n");
  const imports = [
    "import './tile.svg';",
    "import source from './tile.svg?raw';",
    "import link from './tile.svg?url';",
    "import unknown from './tile.svg?other';",
    "import missing from './absent.svg?raw';",
    "import sourceText from './module.ts?raw';",
    "import packageText from 'some-package?raw';",
    `import outside from '${outsideSpecifier}';`,
    "import combinedAsset from './logo.svg?foo&raw';",
    "import blocked from './.env?raw';",
    "import combinedSource from './module.ts?raw&foo';",
    "import rawValue from './tile.svg?raw=value';",
    "import rawSubstring from './tile.svg?rawish';",
    "import rawParameterValue from './tile.svg?foo=raw';",
    "import combinedUrl from './tile.svg?foo&url';",
    "import sourceUrl from './module.ts?url';",
  ];
  if (process.platform !== "win32") {
    await write(root,"literal.svg",'<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    await write(root,"literal.svg?raw",'<svg xmlns="http://www.w3.org/2000/svg"><title>Exact</title></svg>');
    await write(root,"literal-combined.svg",'<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    await write(root,"literal-combined.svg?foo&raw",'<svg xmlns="http://www.w3.org/2000/svg"><title>Exact combined</title></svg>');
    imports.push("import exact from './literal.svg?raw';");
    imports.push("import exactCombined from './literal-combined.svg?foo&raw';");
  }
  imports.push("export {source,link,unknown,missing,sourceText,packageText,outside,combinedAsset,blocked,combinedSource,rawValue,rawSubstring,rawParameterValue,combinedUrl,sourceUrl};");
  await write(root, "main.ts", imports.join("\n"));

  const snapshot = await scanRepository(root);
  const edge = specifier => snapshot.edges.find(candidate => candidate.specifier === specifier);
  assert.equal(edge("./tile.svg").reason,"unsupported-asset-reference");
  for (const specifier of ["./tile.svg?raw","./tile.svg?url"]) {
    assert.equal(edge(specifier).reason,"unsupported-asset-reference",specifier);
    assert.equal(edge(specifier).to,null,specifier);
    assert.equal(edge(specifier).line,specifier.endsWith("?raw") ? 2 : 3,specifier);
    assert.deepEqual(edge(specifier).association,{
      kind:"unsupported-asset",sourcePath:"tile.svg",
    },specifier);
  }
  for (const [specifier, sourcePath] of [
    ["./module.ts?raw","module.ts"],
    ["./logo.svg?foo&raw","logo.svg"],
    ["./module.ts?raw&foo","module.ts"],
  ]) {
    assert.equal(edge(specifier).reason,"unsupported-asset-reference",specifier);
    assert.equal(edge(specifier).to,null,specifier);
    assert.equal(edge(specifier).targetId,null,
      `${specifier} must remain review-only instead of creating an executable dependency`);
    assert.deepEqual(edge(specifier).association,{
      kind:"unsupported-asset",sourcePath,
    },specifier);
  }
  for (const specifier of [
    "./tile.svg?other",
    "./absent.svg?raw",
    outsideSpecifier,
    "./.env?raw",
    "./tile.svg?raw=value",
    "./tile.svg?rawish",
    "./tile.svg?foo=raw",
    "./tile.svg?foo&url",
    "./module.ts?url",
  ]) {
    assert.equal(edge(specifier).reason,"relative-target-missing",specifier);
    assert.equal(edge(specifier).association,null,specifier);
  }
  assert.equal(edge("some-package?raw").resolution,"external");
  assert.equal(edge("some-package?raw").association,null);
  if (process.platform !== "win32")
    assert.equal(edge("./literal.svg?raw").association.sourcePath,"literal.svg?raw",
      "an exact filename wins before the query base fallback");
  if (process.platform !== "win32")
    assert.equal(edge("./literal-combined.svg?foo&raw").association.sourcePath,"literal-combined.svg?foo&raw",
      "an exact combined-query filename wins before the query base fallback");
  assert.equal(snapshot.coverage.unsupportedAssetReferences,process.platform === "win32" ? 6 : 8);
  assert.equal(snapshot.literalResolutionComplete,false);
});

test("baseUrl resolution precedes workspace package resolution and still falls through", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-base-url-order-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await write(root, "package.json", JSON.stringify({ name: "base-url-fixture", private: true }));
  await write(root, "pnpm-workspace.yaml", "packages:\n  - packages/*\n");
  await write(root, "tsconfig.json", JSON.stringify({
    compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", baseUrl: "." },
  }));
  await write(root, "pkg.ts", "export default 'base-url';\n");
  await write(root, "src/main.ts", [
    "import local from 'pkg';",
    "import workspace from 'workspace-only';",
    "export { local, workspace };",
  ].join("\n"));
  await write(root, "esm/package.json", JSON.stringify({ name: "esm-importer", type: "module" }));
  await write(root, "esm/main.ts", "import value from 'pkg'; export default value;\n");
  for (const name of ["pkg", "workspace-only"]) {
    await write(root, `packages/${name}/package.json`, JSON.stringify({
      name,
      exports: "./src/index.ts",
    }));
    await write(root, `packages/${name}/src/index.ts`, `export default '${name}';\n`);
  }

  const configPath = path.join(root, "tsconfig.json");
  const loaded = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, root, {}, configPath);
  assert.equal(
    resolveWithTypeScript(root, "src/main.ts", "pkg", parsed.options, ts.ModuleKind.CommonJS),
    "pkg.ts",
  );
  assert.equal(
    resolveWithTypeScript(root, "esm/main.ts", "pkg", parsed.options, ts.ModuleKind.ESNext),
    null,
  );

  const snapshot = await scanRepository(root);
  const edge = (specifier) => snapshot.edges.find((candidate) => (
    candidate.from === "src/main.ts" && candidate.specifier === specifier
  ));
  assert.equal(edge("pkg").to, "pkg.ts");
  assert.equal(edge("pkg").resolutionKind, "base-url");
  assert.equal(edge("workspace-only").to, "packages/workspace-only/src/index.ts");
  assert.equal(edge("workspace-only").resolutionKind, "workspace-export");
  const esmEdge = snapshot.edges.find((candidate) => (
    candidate.from === "esm/main.ts" && candidate.specifier === "pkg"
  ));
  assert.equal(esmEdge.to, "packages/pkg/src/index.ts");
  assert.equal(esmEdge.resolutionKind, "workspace-export");
});
