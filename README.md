# Cthru

Cthru gives you a browser map of a local JavaScript or TypeScript repository. Your existing coding agent investigates the code and adds feature boundaries, function responsibilities, and communication contracts. The scanner and the host-agent workflow require no model credentials.

## Install and open

Use Node.js 22.18 or later in the 22.x series, or Node.js 24 or newer. Run these commands **in the Cthru checkout**.

```powershell
npm ci
npm run build
node .\src\cli.js viewer "C:\path\to\subject"
```

`viewer` starts or locates the local server and prints JSON with `viewerUrl`. Open that URL in a browser **on the machine running Cthru**. For a remote coding environment, use an authorized port forward or run Cthru and the subject checkout on your own machine. The browser reads shared workspace state. Chat initiates the agent investigation.

To open a specific file, function, feature or investigated connection, run `node src/cli.js viewer --selection "<id-from-snapshot>"`. The browser address also follows the current selection and graph level. Copied links identify the checkout and can be reopened against its active workspace.

For a foreground server you can stop with Ctrl+C, use `npm start -- "C:\path\to\subject"`. The default port is 4317; `CTHRU_PORT` selects another. The browser and CLI share one active subject per service. Use **Open repository** or `scan` to switch.

## Ask your coding agent

Codex with shell access is supported. Give it the path to the installed `src/cli.js`. Optionally run `npm link` in the Cthru checkout to expose the `cthru` command on PATH. The CLI’s `help` output points to its [host-agent guide](AGENT-GUIDE.md).

> Use Cthru to map this repository. Trace one frontend request to its backend handler, explain the inputs and result, and submit the evidence to the map. After our next batch of edits, refresh it and update affected explanations.

The agent scans the working tree, selects a few nodes, reads bounded source context, and submits versioned JSON. Cthru validates the update and persists it beside the structural snapshot. **Refresh** loads saved analysis and workspace rule edits. It reuses the browser’s structural map when the snapshot matches. **Rescan source** rebuilds the map after code changes. Submissions include uncommitted content identity and a separate state revision so competing edits can be detected. The host agent can delegate bounded investigations and submit a combined update.

If the CLI reports `VIEWER_MISMATCH` after a scanner upgrade, restart the running Cthru service from the updated checkout. For a foreground server, stop it with Ctrl+C and run the viewer command again. Restarting with the same workspace preserves the saved analysis and applies freshness checks.

## Explore the map

Use **Search repository** (Ctrl+K or ⌘K) to find a feature, file or declaration. The map starts with up to 14 nodes at a readable zoom. Select a node to highlight its connections, use **Fit** for an overview, or choose **Browse hidden nodes** to open another area. On narrow screens, switch between **Map**, **Details** and **Connections** for the same selection. **Refresh** loads saved work. The menu beside it contains **Rescan source** and **Open repository**.

Select a feature and open **Needs investigation** to see which dependencies, communication contracts and responsibilities still need evidence. Each item explains why it appeared and offers a source or map target and a focused request to copy to your coding agent. The queue updates from saved analysis and the current scan. To open it directly, use `node src/cli.js viewer --selection "<node-id>" --view investigations`.

Start with the workspace applications and packages, then expand a directory, file, or declaration. The browser loads an overview first and requests details for the file or connection you inspect. Search can locate declarations outside the loaded area. Selecting a semantic feature takes you to its feature map. When several contracts share a connection, expand their individual records to inspect operations, evidence and freshness. Use **Neighbors** to focus on a node or connection, and **Inspect omissions** to reach areas beyond the display limit.

The scanner extracts imports and re-exports. Binding types and runtime module loads are recorded separately. For example, TypeScript can erase an ordinary import used only as a type. With verbatim module syntax, an inline type specifier can leave a side-effect import in the emitted program. Cthru shows uncertainty when the effective emit behavior cannot be determined. The agent can add calls, HTTP requests, events, and data access with evidence from the relevant source.

When an expanded module has a contract on the module itself, the canvas keeps a module boundary alongside its children. Select the incoming or outgoing connection there to inspect the operation, inputs, outputs, citations and rule scope. The endpoint keeps its original module identity.

The four **Poteto** lenses follow the selection. **Codebase** shows structure, **Static analysis** shows references and check results, **Verification** shows relevant test candidates and evidence, and **Prose** shows guidance and requirements. The repository-wide option restores the full inventory. Agent assessments carry their reasoning and uncertainty. Discovered tests have unknown execution status.

The **Poteto summary** in the inspector compares applicable rules across all four lenses. Select a cell to see its evidence for the same feature or function. A feature shows how many member files are governed. A function inherits file rules and can have its own assertion links. **Show all rules** clears the rule filter.

Your coding agent can link a specific test assertion to the behavior it checks. The Verification lens shows its recorded outcome when an imported run identifies that case. The Prose lens distinguishes current requirements, proposals, historical passages and unclassified text. **Compare guidance with code** opens the cited passage and implementation side by side, including any disagreement the agent recorded. [Evidence-link format](AGENT-GUIDE.md#link-an-assertion-or-guidance-passage)

When you already have an execution result, your agent can import its command, outcome, scope and source revision with `cthru verification-import result.json`. The Verification lens labels it as a supplied result and marks results from older snapshots. Cthru treats the command as evidence text. [Agent instructions](AGENT-GUIDE.md#record-an-execution-result)

For a CI result, include the original HTTPS run link in `sourceUrl` and the full tested Git commit in `sourceCommit`. The Verification lens links back to the execution record. Its recorded scope and outcome describe what the job reported.

Use **Previous** and **Next** under each evidence list to browse every match. Filtering searches the whole list and preserves the map selection. Map search accepts a directory's full repository-relative path or its stable ID. For an investigated connection, the lenses include supporting citations and show rules for the endpoint files.

## Adopt Poteto in a project

Run `cthru poteto init --repo .` in the intended checkout. The JSON contains a proposed patch, an inventory of relevant project files, and a prompt for investigating one feature. Applying an approved patch establishes `.poteto/project.yaml` and adds a short instruction to the configured agents' project files. Propose existing workspace rules for promotion with repeatable `--promote <rule-id>`. In PowerShell, save the patch as UTF-8 for inspection.

```powershell
$plan = cthru poteto init --repo . | ConvertFrom-Json
$patch = Join-Path ([System.IO.Path]::GetTempPath()) 'poteto-adoption.patch'
[System.IO.File]::WriteAllText($patch, $plan.patch)
git apply --check $patch
# After reviewing the patch
git apply $patch
```

Each accepted requirement lives in `.poteto/rules/<name>.yaml`. Its categories specify relevant Poteto lenses. Its optional `instructions` map gives guidance for `implement`, `review`, and `test`. Its `check` defines what Cthru can evaluate mechanically. Set `authority` in the project profile to the repository-relative paths of accepted guidance documents. Rules use the same path and package selectors as the browser. A project may begin with zero rules. [Example team rule](examples/poteto-web-storage.yaml)

```sh
cthru poteto instructions --repo . --task implement --path apps/web/new-screen.ts --path apps/web/test/new-screen.test.ts
cthru poteto review --repo . --since HEAD
cthru poteto check --repo .
cthru poteto sync --repo . --check
```

These commands scan the named checkout independently of the browser service. Use `--budget-mib 96` for a larger repository. A new file can receive instructions before it exists. In the browser, open **Rules → Who receives this rule?** and enter the same path and task. **Prepare project patch** exports a proposed change to a project-owned rule. Workspace-only rules retain their local editor.

Repeat `--path` for up to 32 paths to retrieve task instructions with a single scan. To use a common scope and budget in fresh clones, add the following optional fields to `.poteto/project.yaml`.

```yaml
scan:
  budgetMiB: 96
  scope: ["apps/**", "packages/**"]
```

Explicit command options take precedence for that invocation. An adopted project uses its declared settings and fills any omitted setting with the scanner default (30 MiB and `**`). Workspace-only projects retain their saved scan settings. Responses identify the source of each effective value in `scanSettingsSource`.

The profile's `ci` setting supports `advisory`, `all`, or `new`. CI can call `cthru poteto check --repo .` from an existing lint job. For a reviewed debt baseline, inspect `cthru poteto baseline --repo . --format raw`, save the approved UTF-8 JSON as `.poteto/baseline.json`, and commit it. Capture validates the encoded size against the same 1 MiB limit as the reader. Regenerate and review any legacy baseline that lacks a project ID before using it for a gate.

In **Rules**, project maintenance shows accepted findings, new findings, resolved debt, uncertainty and conflicts. With `ci: new`, a confirmed finding outside the accepted baseline fails the gate. Exit 4 signals a confirmed gate failure. Exit 2 signals invalid input, a contradictory enforced policy or an incomplete required check. A governed source outside the parsing scope stays visible as unevaluated. A stale checkout during evaluation requires a retry.

Use `review --since <commit>` to see what a batch of edits changed. Its `sourceFindingChanges` compares the rules and source at that commit with the current working tree, including untracked source files. It reports added, retained, removed and uncertain findings. An unavailable historical comparison gives a reason. The separate baseline counts show which findings the team previously accepted. After editing a project rule, use `init` to prepare a synchronization patch and `sync --check` to verify the agent instructions.

To pin the tool for teammates or CI, run `npm ci` and `npm pack --pack-destination <existing-directory>` in the Cthru checkout. Install the resulting versioned tarball as a development dependency from a team-accessible location and commit the consumer lockfile. The package includes the built viewer. From that consumer use `npm exec --offline -- cthru poteto help`, or invoke the pinned CLI directly with `node node_modules/cthru/src/cli.js`.

## Rules and storage

Open **Rules** to preview YAML changes visually and save them. An included file is a rule subject. Exclusions remove subjects. The graph marks scope changes, structural findings, and dependency context, with coverage counts for partially governed groups. The direct-import check evaluates runtime loads to configured targets. Erased references stay visible in the architecture graph, and uncertain loads can produce unresolved findings. Broader requirements can carry separate agent assessments. [Illustrative rule](examples/component-boundary.yaml)

A draft also shows which findings appeared, disappeared or changed when both rule definitions were applied to the same snapshot. Each change gives its cause and source. For example, excluding a file can remove a violation from the draft while its import remains in the source.

Coverage cards count governed files for scope and individual findings for check results. One file can contribute both confirmed violations and unresolved findings. Open the detailed findings to inspect their source and status.

Use package names, repository-relative paths, or stable package IDs copied from the map in rule selectors. For example, `package:packages%2Fdata` identifies the package at `packages/data`. Preview checks explicit selectors against the inventory. The draft graph follows the Structural or Semantic map mode and shows partial coverage for features that span directories.

Local workspace rules live in `~/.cthru-workspace/<checkout-directory>/rules/`. An adopted project keeps team rules in `.poteto/rules/`. The UI identifies each rule's source. Refresh after editing a rule externally. `analysis.json` holds structural and semantic records, source identity, evaluations, and freshness. `CTHRU_WORKSPACE` selects an alternative directory outside the subject. Inspection reads source without installing the subject’s dependencies or executing its code.

## Coverage

The scanner covers JS, JSX, TS, TSX, and modern module extensions. It inventories other files, skips symlinks, dependencies, and build output, and restricts source reads to permitted text files. Default limits are 10,000 files, 2 MiB per analyzed or viewable file, and 30 MiB of parsed source. Bounded source requests verify the file's snapshot hash. Scan metadata includes the TypeScript version Cthru used and the version requested by the subject's root package manifest, when present. Computed imports and unsupported resolution patterns can remain unresolved.

For a larger repository, use `node src/cli.js scan "C:\code\subject" --budget-mib 96`. The JSON result reports parsed, excluded, unsupported and skipped files, elapsed scan time and dependency resolution coverage. Optional repeated `--scope` globs select source to parse while retaining the file inventory. Scan settings persist with the checkout.

Workspace manifests and per-project TypeScript settings supply package boundaries, inherited aliases and public exports. When a public export points at an unbuilt output, the inspector shows the declared target and any source association supported by `rootDir` and `outDir`. Review missing configuration, unresolved internal references and computed imports before drawing conclusions about dependencies.

For workspace packages using legacy manifest fields, Cthru distinguishes declaration entries from executable entries. Importer configuration governs resolution through virtual TypeScript roots (`rootDirs`) and Classic sibling imports. The map reports uncertainty when the available source cannot establish a target.

Resolution also follows the importing project's ordered `moduleSuffixes` and the nearest package's exact and single-wildcard `imports` entries such as `#core`. Unavailable targets remain visible in dependency coverage.

Cthru selects conditional exports in declaration order using the importing file's project and module format. For example, a NodeNext `.cts` static import uses the `require` condition, while a native dynamic import uses `import`. A Bundler project can activate `browser` through its TypeScript custom conditions. Inspect the connection for the effective mode, selected branch, or missing configuration. Coverage reports missing workspace dependencies separately from external packages. Blocked targets and computed references remain visible as unresolved.

The original server-side OpenAI integration remains optional for existing API clients. The normal browser and CLI workflow uses the current coding agent. Run `npm test`, `npm run typecheck`, and `npm run build` to verify the checkout. [Real-repository verification](VERIFICATION.md)
