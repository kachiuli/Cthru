# Cthru

Cthru turns a local JavaScript or TypeScript repository into an interactive architecture map. You can move from applications and packages into directories, files, and functions, then inspect dependencies, rules, and source evidence.

Your existing coding agent can add feature groups, plain-language responsibilities, and communication contracts. This workflow uses the agent you are already working with and requires no separate model API key.

Open **Diagrams** to see how modules connect, trace a function or inspect a schema. You can follow a shape or arrow to its evidence and save the current page as an SVG.

Open **Architecture design** from the map to draw a proposed module, change one dependency and keep the other connections intact. Save an unfinished proposal as a portable `.cthru.json` file. Your coding agent can implement it from that file, and Cthru can compare it with a fresh scan.

For recent changes to the map, design editor, rule scopes and verification, see the [product review follow-up](docs/review-fixes.md).

## Start here

You need Node.js 22.18 or later in the 22.x series, or Node.js 24 or newer. Run these commands in the Cthru checkout.

```powershell
npm ci
npm run build
node ./src/cli.js viewer .
```

This first example maps Cthru itself, so it works immediately after cloning the repository. To map another checkout, replace the final dot with its path.

```powershell
node ./src/cli.js viewer "C:\path\to\repository"
```

Open the address printed in the terminal in a browser on the same machine. You can open it while Cthru is scanning. The page reports file discovery, files read, dependency resolution and saving. Piped commands and `--json` return machine-readable output, including `viewerUrl`.

After upgrading Cthru, restart an older viewer process and choose **Rescan code** to rebuild the dependency map.

In the browser, choose **User guide** in the header whenever you need a walkthrough. It explains how to navigate the map, read evidence, use the four Poteto lenses, and keep the map current.

For a remote coding environment, use an authorized port forward or run Cthru and the repository checkout on your own machine. A loopback URL printed on a remote machine is available only on that machine.

## A useful first session

Choose **Try Checkout · Sample** in the repository picker. Choose **Show the two imports**. Follow `readReceipt` to its source, then choose **Plan this operation**. In Design, keep receipt retrieval direct. Select only `submitOrder` and choose **Insert module on selected route**. Name the new service and check both proposed connections. One Undo removes the insertion.

**Compare with file** under More lets you review another proposal without switching drafts. When changing projects, save your work or keep a local recovery copy. To resume, find your project under **Unsaved designs in this browser**, open its checkout and return to Design.

To resume a plan from the map, choose **Open design**, select the [unfinished Checkout design](examples/checkout/unfinished.cthru.json) and use the local `examples/checkout/subject` path. This opens a copy. Inside Design, **Open** can keep a connection to the file in supported browsers. The [design walkthrough](docs/design-workflow.md) covers alternatives, handoff and drift.

On your own map, **Start here** offers three starting points for exploring, designing and verifying. Try this on Cthru itself.

1. On Cthru’s own map, choose **Search repository** and enter `extractReferences`. Select the function in `src/scanner.js` to see its declaration and source.
2. Open **Static analysis** to inspect dependencies for that selection. Choose **Needs review** to see uncertain references. The repository inspector also has a **Review dependency gaps** shortcut. To explore another file, return to **Architecture map** and use the breadcrumbs or search.
3. To understand a connection, select its arrow on the map. An import shows which module supplies a dependency. A call or HTTP contract can carry a separate explanation with its own evidence.
4. For a function or connection you want explained, choose **Use coding agent** and paste the prepared request into your coding chat.

The browser and CLI share one analysis workspace. **Reload analysis** loads saved agent analysis and workspace rule edits. **Rescan code** rebuilds the structural map after code changes.

## Review a change before or after coding

In **Architecture design**, use **Add module** to sketch a boundary or **Combine modules** to bring two or more boundaries together. Keep a selected module as the destination or name a new one. To remove an existing boundary, select it and choose **Plan module removal**. **Current** still shows the original structure. **Proposed** shows the new boundaries and flags connections needing a route. Save the proposal as a `.cthru.json` file to reopen it or give it to your coding agent. [Design walkthrough](docs/architecture-design.md)

Choose **Set a baseline** before starting work, then **Review my changes** on the map, or select a connection and choose **Review**. Pick an individual reference to focus on just that operation. **Mark reviewed** sets a local comparison point. Rescan after editing to see changed routes, rule coverage and interpretations that need attention. A second dependency hop shows files that import a direct participant. Its label explains how much that tells you about behavior.

In **Architecture design**, an import such as `import { submitOrder, readReceipt } from './storage.js'` offers two selections. Choose **Redirect selected** for `submitOrder`. Choose **Keep selected direct** for `readReceipt` to make its original route an explicit requirement. **Review changes** shows the route and its linked receipt test separately. If a required test fails, generate a **Follow-up** prompt to give the agent the failed case and its recorded command. For a long review, choose **Export displayed pages** or **Export all rows** (up to 5,000 total). Source excerpts are optional. [Change review walkthrough](docs/change-review.md)

## Ask your coding agent

Codex with shell access is supported. Give it the path to the installed `src/cli.js`, or run `npm link` in the Cthru checkout to make the `cthru` command available on your PATH. The CLI `help` output points to the [host-agent guide](AGENT-GUIDE.md).

You can begin with this request.

> Use Cthru to map this repository. Explain its main applications and packages, then trace one important request or data flow with source evidence. Give me a browser link to the result. After our next batch of edits, refresh the map and update any stale explanations.

The agent scans the working tree, reads bounded source context, and submits versioned records. Cthru validates those records before persisting them. Extracted facts stay separate from agent interpretations, and competing edits are protected by snapshot and state revisions.

To open a particular file, function, feature, or investigated connection, run `node src/cli.js viewer --selection "<id-from-snapshot>"`. The browser address follows the current selection and graph level, so copied links can reopen the same area in the active workspace.

Use `node src/cli.js status` to identify the viewer, checkout and active scan. Use `node src/cli.js stop` to stop that viewer gracefully. To keep the viewer in the current terminal, run `node src/cli.js serve "C:\path\to\repository"` and stop it with Ctrl+C. The default port is 4317. Set `CTHRU_PORT` to choose another port. The browser and CLI share one active repository per service. Use **Open repository** or `scan` to switch. Run `node src/cli.js --version` to check the installed version and scanner.

If the CLI reports `VIEWER_MISMATCH` after a scanner upgrade, restart the running Cthru service from the updated checkout. For a foreground server, stop it with Ctrl+C and run the viewer command again. Restarting with the same workspace preserves the saved analysis and applies freshness checks.

## Explore repository diagrams

Start on **Architecture map**. Select an area or function, then choose **Diagrams** in the sidebar. Change **Scope** to **Entire repository** to broaden the search.

| Question | Choose | Evidence used |
| --- | --- | --- |
| What depends on what? | System architecture, component, C4 | Packages, components, imports and current feature groups. The automatic C4 view approximates code components. |
| What runs where? | Deployment | Docker Compose services and declared startup dependencies. Live placement needs separate evidence. |
| What information moves? | Data flow | Inputs and outputs on investigated contracts |
| How is data structured? | Entity relationship, UML class | Prisma models and relations, or TypeScript and JavaScript class declarations |
| What happens next? | Sequence, activity / flowchart, state machine | Saved workflow order, an investigated interaction, branches inside a function, or literal switch transitions |
| Who uses the system and why? | Use case | Actors and goals cited by your coding agent |

Use **Prepare agent request** to investigate missing details. After submission choose **Reload analysis**.

### Plan a change on a diagram

Choose **Edit intended diagram**. **Existing** keeps the baseline you started from. **Intended** lets you add, edit or remove shapes and arrows, set a goal and describe what must stay unchanged. For a grouped dependency, select its arrow and choose **Plan this import** to isolate one statement.

Review **Changes** and choose **Save intended**. Use **Open intended** to reopen the `.diagram.cthru.json` file, including in another compatible checkout. **Implementation prompt** prepares a request to share with your coding agent. Cthru leaves the repository unchanged.

After implementation, choose **Verify against code**. Follow a result to its source or generate a **Follow-up prompt** for the remaining items. See [diagram planning](docs/diagrams.md#edit-save-and-reopen-a-proposal) for a Checkout walkthrough and the limits of automatic checks. Use **Architecture design** for cross-level module changes and recorded verification. The two editors use separate document formats.

## Explore the map

The opening map shows the main applications and modules. **Show all areas** restores supporting areas. **Dependencies from** filters arrows by the source file’s purpose. For example, `cart.e2e.ts` appears under **Tests** and `verification/fixtures.mjs` under **Fixtures**. A Node child process or worker started with a source-relative URL has its own arrow. Select it to see the launch site. Choose **All files** to include tests, fixtures, tooling and documentation. Rule scopes still use every inventoried file.

**Tests** also includes `verification/review-driver.mjs` and conventional browser runners, drivers and checks in verification folders. A helper directly inside that folder follows its driver into **Tests** when only support code imports it. If an application imports the helper, it stays in **Application**. The path hint alone never makes an entire `verification` directory test code.

On larger projects, the opening map starts with route counts. Select an area or arrow for the underlying statements. Choose **Fit** for the overview and **Focus** to read the selected route.

One import statement can contain several names. The same name can appear in several files. In Design you can select one occurrence, a statement or a whole file. **Add this file** includes its occurrences on other pages and outside the search. Check the hidden selection count before continuing. Split changes larger than 250 occurrences into smaller groups.

In **Static analysis**, choose **Unresolved literals** for written paths that Cthru could not resolve. **Needs review** also includes computed imports, incomplete project settings and uncertain runtime loads. It counts each reference once, even when several filters match. Use **Review by cause** to check the source and compiler settings. A package declaration matched to its pnpm lockfile can identify an external dependency even when the compiler project remains unknown. Local review notes never suppress findings.

Read a connection from left to right in its detail row. For example, Checkout **imports from** Storage. The two rows underneath name `submitOrder` and `readReceipt`, each with its source line. A module's **Uses** and **Used by** counts cover its boundary. **Internal references** stay inside the selected module. In **Static analysis**, the selected arrow's own references appear first, followed by related dependencies.

An external package can have several entry points. For example, `react` and `react/jsx-runtime` share a package node. Open its underlying references to see which entry point each file uses. For an aliased import such as `savedReceipt as readReceipt`, the design editor shows both the exported name and the name used in the importing file.

Explore and Design show the same distinction between a dependency crossing a module boundary and imports inside it. Select the module to explore its internal references. Where canvas labels would collide, select the arrow or open **Connections** for its full description. The import inspector also links to investigated operations between the same areas, with their own evidence.

Choose **Follow a workflow** on a function to see the investigated steps starting there. For example, selecting `receipt` shows its call to `readReceipt` in `storage.js`. Open the cited source, then choose a step beginning at the receiving endpoint. **Browse all workflows** widens the starting list to the repository. On an import, the trace offers independently investigated operations on that file-to-file route.

Click or tap a package, folder, or feature to open it. A count on the node tells you what is inside. Click a file to see its declarations, then a class to see its methods. To inspect a container while keeping the surrounding map on screen, choose **Details** on the node. Selecting a leaf function or a connection opens its inspector. Keyboard users can Tab to the same controls and activate them with Enter or Space.

Choose **Back** to return to the selection, pan, and zoom you left. You can also use your browser’s Back and Forward controls. Breadcrumbs take you directly to a parent. Use **Search repository** (Ctrl+K or ⌘K) to find a feature, file, function, or full directory path, **Neighbors** to focus on dependencies, and **Browse hidden nodes** to reach items outside the visible map.

Switch between **Structure** for physical directories and packages and **Features** for agent-defined areas. On a narrow screen, **Map**, **Details**, and **Connections** keep the same selection while changing the visible panel.

The four Poteto lenses follow that selection.

- **Codebase** shows source structure and applicable requirements.
- **Static analysis** shows imports, structural checks, and investigated connections.
- **Verification** shows relevant tests and recorded outcomes.
- **Prose** shows repository guidance and requirements.

Choose **Repository-wide results** in a lens to leave the current selection temporarily. Choose **Use map selection** to return.

Open **Needs investigation** when an area lacks responsibilities, contracts, or evidence. Each queue item provides a focused request you can give your coding agent. The direct command is `node src/cli.js viewer --selection "<node-id>" --view investigations`.

<details>
<summary>How evidence and advanced map behavior work</summary>

The scanner extracts imports and re-exports. It records type use and runtime module loads separately. The agent can add source-backed calls, HTTP requests, events, and data access. Cthru keeps uncertainty visible when the available source or compiler configuration cannot establish a runtime relationship.

When an expanded module has its own contract, the canvas keeps a module boundary beside its children. Select the connection to inspect its operation, inputs, outputs, citations, freshness, and rule context. Bundled parallel relationships remain individually inspectable.

**Responsibility** explains why a selected area exists. Files and functions still show their structural details while their purpose is uninvestigated. Under **Contracts**, follow the named file or function to see which member sends a request, handles it, or accesses storage. Each hop has one saved record shared by its endpoints.

For an HTTP request, read the **Client expectation** and the provider's observation separately. Each has its own citations. A client may expect a particular response while the handler's behavior is still unknown. An unlocated provider stays open on the client record. Older relationships retain their original evidence until an agent attributes it to a side.

For a first walkthrough, select the repository and choose **Use coding agent**. Paste the prepared request into your coding chat. Ask it to explain the main applications and trace one user action. Later, use **Prepare explanation request** or **Prepare contract request** on the area you want to understand, then choose **Reload analysis** after the agent submits.

The **Poteto summary** compares applicable rules across all four lenses. A feature shows how many member files are governed. A function inherits file rules and can also have assertion-specific evidence. **Show all rules** clears an active rule filter.

When a required check fails, Design shows the failure alongside any confirmed match for the linked direct import. A follow-up prompt can carry the expected result, observed result, assertion and command so your agent knows what to reproduce.

The Verification lens distinguishes a discovered test from a recorded result. Import an existing result with `cthru verification-import result.json`. A command result proves the command. A behavioral acceptance check names the exact case it expects to pass. Rule-linked runs are pinned to both the source snapshot and each linked rule definition, so changing one requirement does not age unrelated rule evidence. For a CI result, include its HTTPS link in `sourceUrl` and the tested commit in `sourceCommit`. Import it from a clean checkout of that commit. A matching file and test title alone leave the assertion unconfirmed. [Execution-result instructions](AGENT-GUIDE.md#record-an-execution-result)

The Prose lens classifies guidance as current, proposed, historical, or unclassified. **Compare guidance with code** opens a cited passage and implementation together. [Evidence-link format](AGENT-GUIDE.md#link-an-assertion-or-guidance-passage)

In Design, **Find a run or case** searches long lists of recorded results. Paging or searching keeps the selected evidence attached until you explicitly change it.

Use **Previous** and **Next** to page long evidence lists. Filtering searches the full list without changing the map selection.

</details>

## Adopt Poteto in a project

Poteto gives a repository durable requirements that coding agents, reviewers, checks, and the browser can share. Start in the repository you want to adopt.

```powershell
$plan = cthru poteto init --repo . | ConvertFrom-Json
$patch = Join-Path ([System.IO.Path]::GetTempPath()) 'poteto-adoption.patch'
[System.IO.File]::WriteAllText($patch, $plan.patch)
git apply --check $patch
# After reviewing the patch
git apply $patch
```

The approved patch creates `.poteto/project.yaml` and connects the configured coding-agent files. Each accepted requirement lives in `.poteto/rules/<name>.yaml`. A project may begin with zero rules. [Example team rule](examples/poteto-web-storage.yaml)

```sh
cthru poteto instructions --repo . --task implement --path apps/web/new-screen.ts --path apps/web/test/new-screen.test.ts
cthru poteto review --repo . --since HEAD
cthru poteto check --repo .
cthru poteto sync --repo . --check
```

Use `instructions` before coding, `review` after a meaningful batch of edits, `check` for configured enforcement, and `sync --check` to find stale agent instructions. In the browser, **Rules → Who receives this rule?** previews the guidance for a path and task.

<details>
<summary>Poteto configuration, CI, and team installation</summary>

The `init` result includes an inventory and a prompt for investigating one feature. Promote an existing local rule with repeatable `--promote <rule-id>`. Review recipients and exclusions before applying the patch.

For each inventory list, `inventory.pages` shows how many entries matched and how many remain. For example, if `inventory.pages.tests.nextOffset` is 100, run `cthru poteto init --repo . --offset 100 --snapshot <snapshotRevision>` to get the next page for the same checkout.

Rule categories select the relevant Poteto lenses. Optional `instructions` provide task guidance for `implement`, `review`, and `test`. A `check` defines mechanical evaluation. The project profile's `authority` paths identify accepted guidance documents. If an authority path is missing or unreadable, `poteto init` reports a warning and refuses patch-only output until the plan is reviewed.

Rules can also include `examples.allowed` and `examples.forbidden` so their intent is readable before a check exists. To track an exact authority passage, add an `authority` record containing its project-declared path, one-based start and end lines, and the `sha256` fingerprint shown by Cthru. The rule page reports when that passage changes and shows the current fingerprint for reaffirmation. This is a review signal. It does not silently rewrite or disable the rule.

Repeat `--path` for up to 32 paths, including files that do not exist yet. Add shared scan settings to `.poteto/project.yaml` when fresh clones need the same scope and budget.

```yaml
scan:
  budgetMiB: 96
  maxFiles: 12000
  scope: ["apps/**", "packages/**"]
```

Poteto and design command options override project settings for that run. The viewer remembers local scan overrides across refreshes and restarts until the project's scan settings change. A project `scan` block defaults to 30 MiB, 10,000 files and `**` for omitted settings. Responses report where each effective setting came from.

The rule page presents rollout as **candidate → team advisory → new findings gate → full gate**. These stages compose the existing local-rule and `ci` settings; promotion remains a deliberate team decision. Cthru reports whether contradictory rules or incomplete evaluation should be addressed first. The `ci` policy supports `advisory`, `all`, and `new`. Capture an approved debt baseline with `cthru poteto baseline --repo . --format raw`, review it, and save it as `.poteto/baseline.json`. With `ci: new`, a confirmed finding outside that baseline fails the gate. Baseline acceptance is tied to the deterministic rule definition; changing its scope or check requires the current finding to be reviewed again. Files skipped outside every governed scope remain visible in coverage but do not block a fully evaluated rule. Exit 4 means a confirmed gate failure. Exit 2 means invalid input, contradictory enforced policy, or an incomplete required check.

An accepted finding may carry a `waiver` with a required reason plus optional `owner`, `approvedBy`, `issue`, and `reviewAfter` date. An overdue review stays accepted until the team deliberately changes its baseline, while Cthru calls it out for review. This avoids quietly changing the gate because a calendar date passed.

`review --since <commit>` reports source finding changes, including changes from untracked source files. A governed file outside the parsing scope remains unevaluated. A stale checkout requires a retry.

The review also shows which findings a baseline edit accepts or removes under `baselineChanges`. Under `ci: new`, approving a finding is reported as a baseline change. Removing approval for an active violation makes it fail the gate again.

When two import rules would disagree about a future file, Cthru can flag a **potential conflict** and show an example path matching both selectors. It stays advisory until a target in the scanned project establishes the conflict.

To pin Cthru for teammates or CI, create a versioned package with `npm pack --pack-destination <existing-directory>`, install that tarball as a development dependency, and commit the consumer lockfile. Use `npm exec --offline -- cthru poteto help` from the consumer.

</details>

## Rules and storage

Start a new rule from a file, module, connection or Poteto lens. A connection selects only its sources. Targets show why the connection matters. Repository scope starts with all supported JavaScript and TypeScript paths. Use **Write a requirement** for plain-language fields, paths and an optional forbidden import target. Direct YAML edits switch to manual editing.

Open **Rules** to edit a requirement and choose **Preview scope** to see which files it governs. Exclusions remove files from that scope. Preview each edit before saving. An empty scope needs explicit confirmation. The graph can also show the dependencies of a governed file as context. Choose **Save rule** for a local workspace rule, or **Prepare project patch** to review a change to a project-owned rule in your checkout.

The preview separates saved coverage, draft additions and removals, confirmed violations, and unresolved evidence. [Illustrative rule](examples/component-boundary.yaml)

<details>
<summary>Rule evaluation and storage details</summary>

The direct-import check evaluates runtime loads to configured targets. Erased references stay visible in the architecture graph. Uncertain loads produce unresolved findings rather than confirmed violations. Broader requirements can carry separate agent assessments.

Coverage cards count governed files for scope and individual findings for check results. One file can contribute both a confirmed violation and unresolved evidence. A draft compares both rule definitions against the same snapshot and explains each changed finding.

Selectors accept package names, repository-relative paths, and stable package IDs. For example, `package:packages%2Fdata` identifies `packages/data`. The preview follows the current **Structure** or **Features** map and shows partial coverage for features that span directories.

Local workspace rules live in `~/.cthru-workspace/<checkout-directory>/rules/`. Adopted team rules live in `.poteto/rules/`. The UI identifies the source. Choose **Reload analysis** after editing workspace YAML outside the browser. `CTHRU_WORKSPACE` selects a different workspace location.

The subject repository remains read-only during scanning. Cthru does not install its dependencies or run its application.

</details>

Moving the same checkout? See [transfer interpretations](AGENT-GUIDE.md#transfer-interpretations). Design files contain selected baseline evidence and your decisions. Local rules, runs and the full analysis stay in your workspace.

**Back up the entire workspace folder with the viewer stopped.** Large scans keep structural facts in a separate `snapshot-*.json` file so that saving an explanation or rule only rewrites the smaller `analysis.json`. Keep both files together. This release reads older workspaces. Back up before upgrading if you might need to return to an older version. If a structural snapshot is missing or damaged, restore the matching pair from backup. As an explicit fallback, run `cthru repair <repository-path>`. Repair archives the damaged manifest, rebuilds structural facts from the read-only checkout, and marks preserved interpretations for reassessment.

## Coverage

Choose **Overview** to see how the main areas connect. **Trace a function** opens a filtered search. A zero beside an uninvestigated function means no calls have been established. Read its file dependencies or prepare an agent request. **Show external** includes built-ins and packages. An undeclared or virtual name needs investigation before you rely on it.

When opening a different repository, Cthru uses that checkout’s settings unless you opt into overrides. In **Scan settings**, enter one pattern per line. A pattern like `{apps,packages}/**` stays intact. Check the estimated file count and budget before rescanning. Increasing the budget cannot recover files beyond the inventory limit.

The scanner analyzes JS, JSX, TS, TSX, and modern module extensions. It inventories other files and reports excluded, unsupported, skipped, external, and unresolved references separately. Missing edges never establish independence.

For relative imports such as `./module.ts?raw`, `./tile.svg?foo&raw` and `./tile.svg?url`, Cthru keeps the original import and links the inventoried file for review. An exact filename takes precedence. Raw text imports create no executable link to the source module. The bundler's runtime behavior remains unverified.

For [Next.js App Router styles](https://nextjs.org/docs/app/getting-started/css), Cthru can link an exact relative CSS side-effect import or CSS Module under `app/` or `src/app/` when the owning package declares Next.js and its complete Bundler project uses the Next.js plugin. A Vite project can also link an exact local side-effect import such as `import "./screen.css"` or a declared workspace CSS export when the package declares Vite and its Bundler configuration includes `vite/client` without conflicting framework or plugin settings. These links show where the asset lives. Cthru does not run loaders, verify class names or count stylesheet links as executable imports. Nearby files suggested for extensionless Node ESM imports remain candidates.

From those entry points, Cthru follows quoted relative CSS imports such as `@import "./tokens.css";`. Select a stylesheet arrow to see the source line. This is partial coverage. It skips `url()`, package names and remote URLs. Traversal respects the selected scope and remaining scan budget, up to 512 stylesheets, 4 MiB and 4,096 references per scan. The coverage summary reports skipped or limited stylesheets.

Design keeps individual results from a limited scan. A truncated inventory, partially parsed source or skipped file prevents an overall verified verdict. Deliberately excluded files are listed separately.

For a large repository, check which limit you reached in **Scan settings**.

- **Inventory file limit** controls how many files Cthru keeps for the map, rules and Poteto lenses. Use `--max-files` to change it from 10,000 to any whole number from 1 to 100,000.
- **Parsing budget** controls how much JavaScript and TypeScript Cthru analyzes. Adjust `--budget-mib` or narrow parsing with `--scope`. Other files still count toward the inventory limit.

The preview estimates retained and omitted files from the last scan. Scope matches and size estimates only cover files already in the inventory. Rescan to include newly admitted files.

```powershell
node ./src/cli.js scan "C:\code\subject" --max-files 12000 --budget-mib 96 --scope "apps/**" --scope "packages/**"
```

<details>
<summary>Scanner limits and TypeScript resolution behavior</summary>

Default limits are 10,000 files, 2 MiB per analyzed or viewable file, and 30 MiB of parsed source. The scanner skips symlinks, dependencies, and build output. Bounded source requests verify the file's snapshot hash. Scan metadata reports the TypeScript version Cthru used and the root package's requested version when available.

Workspace declarations in pnpm, npm and Yarn projects define which packages belong to the map. Each importing file’s TypeScript project supplies its aliases and module settings. If a file falls outside those projects, its dependency details explain where configuration is missing. When a public export names an unbuilt output, Cthru preserves that declaration and can associate source using configured `rootDir` and `outDir`.

Cthru follows local TypeScript project references to find the configuration that owns a source file. Missing or ambiguous ownership can leave dependency resolution incomplete. An unmatched alias replacement still permits package resolution, including a package's own `#imports`. Executable references use implementation files, while erased type references can point at declarations.

Cthru follows `rootDirs`, ordered `moduleSuffixes`, and supported package `imports`. Conditional exports use the importing file's project, module format, and active conditions. Unavailable targets, computed imports, blocked exports, and missing configuration remain visible as unresolved or uncertain.

Relative paths use exact capitalization across operating systems. For a case-only mismatch, the dependency inspector lists the possible source path and keeps the dependency unresolved. Select a package or module to see warnings about skipped compiler configurations and open the relevant file.

</details>

The original server-side OpenAI integration remains optional for existing API clients. The normal browser and CLI workflow uses the current coding agent without a separate model key.

Run `npm run check` to typecheck the configured modules, build once, run Node tests and exercise navigation and the Checkout design in Chrome. The final summary distinguishes passes, failures and skipped steps. Set `CHROME_PATH` if Chrome is installed elsewhere. If Chrome is unavailable, `npm run check -- --allow-no-browser` explicitly reports skipped browser checks. Run `node scripts/measure-evidence.mjs` to measure Verification filtering and the size of a Design report with a large synthetic test history.

See [workspace safety and evidence history](docs/workspace-safety.md) and the [verification record](VERIFICATION.md).
