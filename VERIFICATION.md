# Cthru verification

## Scan recovery, source diagrams and asset dependencies

Reproduced #35–44 from `18a6811`. Tested `a4a3106a26ba304a35eac79613733a63886bcb54` on Windows with Node 24.18.1. Only documentation changed while the final checks ran. The examples used temporary synthetic repositories and local HTTP endpoints.

- CLI tests delayed a health response before and after its headers. A standalone timeout produced one `VIEWER_TIMEOUT` JSON error and exit code 1. An identified viewer completed after a stalled poll. An incompatible viewer stopped immediately.
- A review driver and its helper stayed out of the application query. Adding a production import brought the helper back on refresh. Chrome showed both supporting arrows with **Include tests and tools**.
- Chrome opened the selected `on aborted handler` directly and showed both branches and the decision at line 3. The state picker offered the assignment example and omitted a dispatch-only switch and a theme projection. An external UML parent retained its inheritance citation. A named Prisma relation with reordered arguments showed `parentId → id` at line 8.
- The scanner traced a Node child entry through `fileURLToPath` and kept shadowed or mutable paths unconfirmed. Chrome showed both the public package export and Vite evidence for a stylesheet, then the quoted relative CSS import on line 2. Tests covered missing targets, cycles, removing Vite, and source and budget limits. No loader ran.

`npm run check` passed the configured typecheck (36 of 109 production modules), build, 796 Node tests, Chrome navigation and Chrome Checkout. One Windows symlink test skipped. Checkout preserved direct receipt retrieval and put a failed receipt assertion in the follow-up prompt. These checks validate bounded source analysis and the viewer. They do not reproduce the original large repository's scan time.

## Repository diagrams, Node loaders and stylesheet paths

Reproduced the reports in #17–33 starting from `93c17b0`. Tested clean commit `68e478a997da952a3336521fe8fbba7694fdaf6a` on Windows with Node 24.18.1 before updating these guides. The walkthrough used a temporary synthetic repository and a local Chrome browser. Cthru scanned the example files without executing them.

- In Chrome, UML retained optional and static members. The unconditional loop repeated without a normal exit. Compact switch and try examples exited directly to **End**.
- The Compose service alias and merge each led to the database. Selecting the alias arrow showed lines 3 and 6. The named Prisma relation showed `authorId → id`. Only the two real ID fields were marked as primary keys.
- State diagrams separated number and string labels, followed braced cases and showed successive assignments as `a → b → c`. An inferred terminal return cited both the switch and the imported type. Two switches on one line opened independently. A file with 45 switches showed 40 diagrams and a limit notice.
- The CLI scan and edge queries distinguished `lib/one.cjs` from the root copy. Both module-relative URL forms reached `jobs.mjs`, while the loader-based dynamic import reached `lib/jobs.mjs`. A Vite side-effect import linked `web/screen.css` with `transformVerified: false`. A fixture query retained the supporting verification import. Regression tests checked the application filter and unchanged rule scope.

`node --test test/node-loader-resolution.test.js test/node-entry-points.test.js test/diagram-facts.test.js test/state-diagrams.test.js test/repository-diagrams.test.js test/diagram-fact-check.test.js` passed all 67 focused checks. `npm run check` passed the configured TypeScript check, production build, 780 Node tests and both Chrome workflows (navigation and Checkout). Windows skipped one symlink test. These checks cover static evidence and the viewer. They do not establish runtime behavior in an imported project.

## Private members and polling loops

Reproduced both reports on `e8278b6`. Tested `1c88e5efa30b4727a6ce5059a51706bcdcc58184` on Windows with Node 24.18.1. Used a temporary scanned directory of JavaScript examples, leaving the source files unexecuted.

- [#14](https://github.com/kachiuli/Cthru/issues/14) Both the UML class box and its Chrome inspector showed `- #secret`, `- #read()` and `+ reveal()`. The regression also checks TypeScript private, protected and public members.
- [#15](https://github.com/kachiuli/Cthru/issues/15) Chrome showed the polling loop with **Repeat** and **Next iteration** and no **Done** or **End**. Selecting the decision showed lines 2–4. A conditional loop still reached `finish()`. A nested example routed `continue` to the outer test and kept the inner loop with `break` as a source-linked step.

`npm run check` passed the configured TypeScript checks, production build, 750 Node tests and both Chrome workflows. The Windows symlink test skipped.

## Diagram accuracy and Node entry points

Tested `730180270def4ff01ed0f08cdb5b415ac461260b` on Windows with Node 24.18.1, starting from `8b0c99c`. The remaining working-tree edits were documentation. The examples below used temporary synthetic repositories.

- [#9](https://github.com/kachiuli/Cthru/issues/9) Chrome displayed `for (const tag of xs)`, `for await (const event of stream)` and `for (const key in xs)`. The regression checks the loop branches and source lines.
- [#10](https://github.com/kachiuli/Cthru/issues/10) The phase-to-view formatter produced no state arrows in Chrome. The tests retain matching and terminal states and explicit assignments.
- [#11](https://github.com/kachiuli/Cthru/issues/11) CLI review of the target and the component diagram both showed a child process entry on line 3 and a worker entry on line 4. **Inspect entry** opened the worker in the map with the correct file and line. The regression suite also covers aliases, shadowing, unresolved targets, import rules and design verification.
- [#12](https://github.com/kachiuli/Cthru/issues/12) In Chrome the colocated `cart.e2e.ts` dependency appeared only after enabling **Include tests and tools**. The scan and rule test checks that filtering leaves scope intact.

`npm run check` passed the configured TypeScript checks (36 of 108 production modules), production build, 746 Node tests and both Chrome workflows. One symlink test skipped on Windows. These checks verify source relationships and display, without executing a subject application's launch sites.

## Diagram evidence and Vite raw imports

Tested `249d51415f6c0a186e0472dd311f5b633dd3069a` on Windows with Node 24.18.1, starting from `35314f5`. Used the synthetic examples from [#4](https://github.com/kachiuli/Cthru/issues/4), [#5](https://github.com/kachiuli/Cthru/issues/5), [#6](https://github.com/kachiuli/Cthru/issues/6) and [#7](https://github.com/kachiuli/Cthru/issues/7).

- In Chrome, the deployment diagram showed only `web → db`. Both citations opened the expected lines, the dependency on line 3 and the YAML merge on line 9. The worker's explicit empty override produced no edge. The message formatter had no state diagram. A separate switch showed both `idle → active` and `active → idle`.
- Through the CLI, citing an unreadable Caddyfile returned `EVIDENCE_SOURCE_UNAVAILABLE`. Editing a readable source after scanning returned `WORKTREE_STALE`. Neither failure saved the proposal. A fresh submission with readable Compose evidence succeeded and could be queried and retracted.
- The CLI associated `./module.ts?raw`, `./logo.svg?foo&raw` and `./logo.svg?raw` with their base files. All three retained `unsupported-asset-reference` and a null dependency target. No bundler, container or subject application ran.
- `node --test test/compose-diagram.test.js test/diagram-facts.test.js test/agent-analysis.test.js test/scanner-resolution-validity.test.js` passed 43 tests. `npm run check` passed the configured TypeScript checks, production build, 724 Node tests and both Chrome workflows. Windows skipped the symlink test for lack of permission. Literal filenames containing `?` are tested on non-Windows platforms.

## Relative asset queries and inventory limits

Tested the changes to `552465f728981754a204f2548d043e46d9c69fc5` on Windows with Node 24.18.1. Both reproductions used temporary repositories.

- [Issue 1](https://github.com/kachiuli/Cthru/issues/1) — `./tile.svg?raw` and `./tile.svg?url` now point to the same inventoried `tile.svg` as the plain import. All three require bundler review. The missing `./absent.svg?raw` still reports a missing path. Tests also cover unknown queries, package names, source modules and paths outside the checkout. The exact filename containing `?` is tested on systems that support it.
- [Issue 2](https://github.com/kachiuli/Cthru/issues/2) — ran the reported four-file example with 9,997 additional empty text files. At 96 MiB the default retained 10,000 of 10,001 files and reported one omission. The original CLI rejected `--max-files 12000`. The updated CLI retained all 10,001 files at that setting, with zero omissions and the same byte budget after `refresh`. The automated CLI regression uses a smaller fixture with five files and a four-file limit.
- `npm run check` passed the configured TypeScript checks, production build, 715 Node tests and both Chrome suites. Windows skipped one symlink test for lack of permissions. Chrome checked the budget, file-limit preview, omitted count, rescan and reopening another checkout with its own settings.

## Verifying intended diagrams against a checkout

Started at `aaa8f921152ff9fd1ea95b957f414ad589ca78bb`. Tested the working changes committed as `f1d320f126761a476c6dc7a34c9b6f64cd6a7a87` on Windows.

- `npm run check` passed the build, configured TypeScript boundaries (36 of 107 production modules), 710 Node tests and both Chrome suites. The Windows symlink test skipped for permissions. The full run preceded the final fixes for verification during edits and checkout confirmation across alternatives.
- After those fixes, `node --test test/diagram*.test.js test/repository-diagrams.test.js` passed 85 tests. `npm run typecheck` and `npm run test:browser-navigation` passed again, including the production build. A deliberately delayed verification response in Chrome was discarded when the proposal changed, and the button worked again.
- In a separate Chrome walkthrough, I saved a proposal from a temporary Checkout copy and opened it against another copy with matching synthetic origin metadata and newer source. The initial scan matched 2 of 5 checks. Adding the service path and routing `submitOrder` through the service matched 5 of 5, including the preserved direct `readReceipt` import. Running the copy's `check.mjs` separately confirmed order submission, receipt retrieval and missing-ID behavior.
- Reintroducing the direct submission import reduced the result to 4 of 5. The conflict linked to lines 1 and 12 of the checkout file. I opened current source from the result and confirmed the follow-up listed just that conflict. A separate CLI regression reroutes receipts and checks that only the lost receipt route needs follow-up.
- Chrome checks included a 390-pixel viewport and a 34-shape synthetic graph where search located a module on page 2. These were local fixtures. No private application, hosted agent or additional model key was used.

Structural matches apply only to the checked paths, imports and supported syntax. Behavioral interpretations and free-text requirements still need independent evidence. Older proposals without individual references can require manual review.

## Editable intended diagrams

Started at `f7c03e67323e288a43f9c5dbd85c2ee029dcc5f9`. Tested the working changes committed as `128e1be94cfbe4bf6e0037595f029e7f92f30632` on Windows and Node 24.18.1.

- `npm run check` passed. TypeScript checked 36 of 102 production modules. The build succeeded. Node reported 669 passes, zero failures and one Windows symlink privilege skip. Chrome navigation and Chrome Checkout both passed.
- Chrome navigation isolated the Checkout sample's order submission from receipt retrieval, added a service, undid and redid the addition, redirected the selected import and inspected the existing citation. It downloaded editable JSON, reloaded the page, opened the file, checked the direct receipt link and generated the agent prompt. The live route remained unchanged.
- In a separate Chrome walkthrough, a saved Checkout proposal with a second service-to-storage arrow reopened after restarting both browser and server. The existing import still opened its source. The prompt contained the preservation instruction and source references. The editor page fit a 390-pixel viewport.
- A local synthetic workspace exercised edits, the Existing toggle and prompt generation for all 11 views. Eight started from scanner diagrams. Data flow, use case and sequence started blank. Changing message order updated the sequence. Tests also cover document validation, rejected imports, external edits, recovery and prompts after source or workspace changes.
- At this earlier revision, the checks covered the proposal and handoff. The newer verification workflow is recorded above.

## Repository diagrams

Started at `159798b7f7bbafc2a8c1d023ae8bb7bc6c8e2b44`. Tested the working changes committed as `a9e88a17764d5daf51cbb586ec4328cc4c944012` on Windows, Node 24.18.1 and scanner `workspace-scan-v25`. Two trailing blank lines were removed before commit.

- `npm run check` passed. TypeScript checked 36 of 99 production modules. The build succeeded. Node reported 651 passes, zero failures and one Windows symlink privilege skip. Chrome navigation and Checkout passed, including redirecting order submission, preserving receipt retrieval and catching drift.
- A separate headless Chrome walkthrough used a synthetic web and API workspace with TypeScript, Compose, Prisma and cited analysis. All 11 diagram views rendered. Checks included opening import evidence, locating a class on the map, preparing a request, reloading analysis and checking the page at 390 pixels wide. Scanning Cthru itself also exposed a label obscured by an intermediate component. The corrected renderer routes direct links around intervening shapes. A regression covers horizontal and vertical layouts.
- With no model key, the CLI scanned `examples/checkout/subject`, read checkout and storage sources and submitted a use-case diagram and two investigated interactions. After a restart, scoped queries and Chrome showed the saved analysis. Chrome displayed the use cases, sequence choices and four data arrows. The downloaded use-case SVG parsed as XML. See the [replay instructions](docs/diagrams.md).
- These checks exercise source extraction and interpretation. They do not establish runtime behavior, deployment topology or compatibility with other database and deployment formats.

## Follow-up on dependency review, Design and verification · December 12, 2026

Started at `d06a465946fec3acb06a57afbabbe9a192d686a0`. Tested the working changes committed as `53d469b812bd81ec8a6616cd97407318c423606e` on Windows, Node 24.18.1 and scanner `workspace-scan-v24`. This record was added separately.

- `npm run check` passed. TypeScript checked 35 of 93 production modules. The build passed. Node ran 626 tests with 625 passes, zero failures and one Windows symlink privilege skip. Both real headless Chrome suites passed.
- Chrome navigation covered history, search, narrow screens, rule previews, selection and invalid imports. Checkout searched and paged a 95-operation route, redirected only order submission, restarted the service and browser, preserved direct receipt retrieval and verified the implementation. It caught a reintroduced import and included the failed receipt case and command in the follow-up. Alternative designs and protection against external file edits passed.
- Independent review prompted regression tests for package-local conditional imports incorrectly counted as workspace gaps, unsupported stylesheet extensions resolved by filename alone, and the compact fallback for unowned endpoints. The first two reproduced before correction. Normal external imports already have no internal target. The fallback case uses a synthetic unowned source. `node --test test/scanner-resolution-validity.test.js test/scanner-condition-environment.test.js test/browser-state.test.js` passed 25/25.
- Focused tests also cover exact child-file membership for large executions, changes to that membership, bounded case groups, stale browser detail, incomplete scan warnings, file and statement selection and the design size guard.

### Read-only Shello rerun

Two clean checkouts, scope `**`, 128 MiB budget. No exclusions, skipped files, partial parses or truncated inventories. Timings are individual cold scans with no parse reuse. No Shello installation, application, tests or CI ran. Both working trees stayed clean.

| Shello revision | Inventoried | Parsed | Inventory only | Internal | External | Unresolved literals v23 → v24 | Elapsed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `bf1f67d462702e6178d5928a4e19798ceb494672` | 4,157 | 2,292 | 1,865 | 13,044 | 4,480 | 44 → 39 | 16.234 s |
| `95e98e9cecf0540a0ee4bc668fcdac7f273f4909` | 4,161 | 2,311 | 1,850 | 13,092 | 4,504 | 44 → 39 | 27.130 s |

The v23 baseline is recorded below. Five exact CSS imports now have matching Next.js app, package and compiler evidence. The 39 remaining literals on each checkout comprise 24 missing relative targets in fixtures, docs, generated files or tooling, seven fixture references without an importing project, four test references with incomplete inherited configuration, two extensionless Node ESM test imports and two blocked package subpaths in fixtures. File suggestions remain unresolved.

On the newer checkout the CLI and Chrome agreed on 17,719 references and 374 distinct references needing review. The latter include 39 unresolved literals, 239 external references missing compiler context and 84 computed references. Two of 14 uncertain runtime loads overlap those groups. The application-path literal filter returned zero. Source purpose is a path heuristic. It cannot prove runtime completeness.

With no model key, the CLI retrieved two three-row pages of test literals using `query edges --resolution literals --purpose tests --limit 3` and the returned offset. After restarting, Chrome showed the saved responsibility and four investigated relationships in the relevant lenses. The map opened with 820 route summaries. On a connection with 3,168 editable occurrences, Design showed 40 rows with none selected. Adding one file selected its three occurrences. Chrome also opened an unresolved Node ESM dependency and showed its possible source without asserting a link.

## Dependency and evidence review · December 12, 2026

Started at `0069f387543e5d18367a01f07f31e8819e9d5bf2`. Tested the working tree committed as `38a0bdcce34f7d4b109926c8427bcde2ac58af64` on Windows with Node 24.18.1 and scanner `workspace-scan-v23`. No package changes. The verification record was added separately.

### Release checks

- `npm run check` passed. TypeScript covered 34 of 92 production modules. The production build passed. Node ran 619 tests, with 618 passes, no failures and one symlink test skipped by the Windows host. Both real headless Chrome scenarios passed.
- Chrome navigation exercised a filtered second page and Back, a delayed declaration search, keyboard and narrow layouts, rule preview and save, the optional project setup preview, selective Design entry, and recovery after an invalid document.
- Chrome Checkout paged 95 operations, redirected only order submission, restarted the browser and service, restored the draft, saved an independent alternative, and verified the changed implementation in the isolated sample. Direct receipt retrieval survived. Reintroducing the order import caused drift. A real failing receipt assertion appeared with its command in the follow-up. The scenario also covered module insertion, combination, retirement, undo, note recovery and external edits to a design file.
- Focused regressions include ordered same-line imports and overloaded declarations after reopening, rejection of damaged parse facts, a 630-file exact service execution and changed membership, a linked result outside the recent 20 runs, scoped assessment edits, compact rule preview pages, project retirement conflicts and rejection of a stale dependency page.

### Read-only Shello comparison

Both Git checkouts were clean before and after. The scan covered `**` with a 128 MiB parsing budget. Each had zero excluded, skipped or partially parsed files. Counts below are references, so repeated imports are counted separately.

| Shello revision | Inventory | Parsed | Inventory only | Internal | External | Unresolved literals before → after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `bf1f67d462702e6178d5928a4e19798ceb494672` | 4,157 | 2,292 | 1,865 | 13,039 | 4,480 | 275 → 44 |
| `95e98e9cecf0540a0ee4bc668fcdac7f273f4909` | 4,161 | 2,311 | 1,850 | 13,087 | 4,504 | 280 → 44 |

The first baseline is the December 11 reference scan below. The second baseline used the reviewed Cthru revision on the same newer checkout. A matching ancestor manifest and pnpm importer identified 236 and 239 external package references respectively. These retain the missing compiler context. They establish a declared dependency, without proving installation or runtime loading. The newer checkout also gained two correct dotted-stem matches. Both scans surfaced five previously assumed asset resolutions.

The remaining 44 comprise 24 missing relative targets in fixtures, generated inputs, documentation or tools, seven fixture imports without an importing project, five asset imports requiring bundler evidence, four test imports with incomplete mobile compiler settings, two Node ESM imports requiring an extension and two blocked package subpaths in fixtures. Each checkout also had 84 computed references. The 14 uncertain load classifications can overlap the other counts. No Shello dependencies were installed and no application, tests or CI ran.

On the newer checkout, with no model key, the CLI read current evidence, paged beyond the first ten dependencies and submitted one inferred handler responsibility and four relationships for the private-book list. Two HTTP requests, a proxy call and a data-access relationship each carried evidence at both ends. After restarting the service all five records were current. Chrome showed four investigated connections, the handler role and response contract in the inspector, and two connections in its focused Static analysis view. This checks source traceability only. The private workspace and design drafts were kept outside Git.

### Local observations

The reference scan took 14.3 s. The newer checkout took 14.1 s without parse reuse and 3.8 s after restarting with all 2,311 files reused. The opening viewer response fell from 11,917,439 to about 2,630,000 decoded bytes (about 227 KB compressed). It carried 823 grouped routes. The visible routes and totals matched the complete projection. The first detailed interaction loads a revision-checked compact table of statement identities for local navigation. Full contracts remain on demand.

Chrome displayed 40 of 3,168 editable occurrences with none preselected. Before the final route-loading change, the same large selection produced 1,407 DOM elements in Explore and 1,613 in Design, down from 45,659 and 64,128. The case-review list opened a group of 52 references with the remaining 12 reachable on its second page. Repeating the `book` search across offsets 0 and 20 kept the same 2,435 matches and 40 distinct IDs. One initial request took 271 ms and the following five took 2–16 ms. A two-path Poteto instructions request reported `reusedSnapshot: true`. These are local observations under variable load.

### Repeat locally

Run from the Cthru checkout, with an authorized Shello checkout in the adjacent directory. Choose an unused port if another viewer is already running. Open the URL printed by the foreground server. Run the other commands in a second terminal using the same port and workspace.

```powershell
npm ci
npm run check
node src/cli.js serve ..\shello-rewrite --budget-mib 128 --scope "**"
```

```powershell
node src/cli.js status
node src/cli.js query nodes --query book --limit 20 --offset 20
node src/cli.js poteto instructions --repo ..\shello-rewrite --task review --path apps/web/app/home-client.ts --path apps/api/src/modules/content/routes.ts
```

In **Static analysis → Needs review**, compare project configuration with unresolved targets. **Record review** saves a local note and keeps the evidence visible. For an exact comparison, read the snapshot coverage fields. Add only `unresolvedInternal` and `unresolvedConfig` for unresolved literals. Workspace subpaths are a subset of the internal count.

## Reviewing dependencies and checking test evidence · December 11, 2026

Started from `76ceef27e0044537b4f01390afb73847c28abd52`. Tested the working tree recorded through `6b72102dc18cdb151f054d26ae63a238f08fc726` with browser guide edits. No dependencies changed.

- `npm run check` on Windows, Node 24.18.1, passed type checking for 31 of 86 production modules, the production build, 584 Node tests and both Chrome walkthroughs. One Windows symlink test skipped. The previous strict check covered 25 of 82 modules. Strict checking is still partial.
- Chrome uncovered an opening map cut off by the new scanner notice at 390 × 844. After centering on the visible part of the canvas, the first card fit. The Checkout walkthrough kept receipt retrieval direct while moving order submission, reopened the design, checked the unrelated rule edit and drift, and carried a failed receipt assertion and command into the follow-up. It also selected a linked result outside the first page for replacement, paged through 44 choices, searched for both receipt results and cancelled without losing the old link.
- Independent review identified a commit-verification bypass on retries and when Git metadata was unavailable. Focused workspace tests now reject those cases, dirty checkouts and a different HEAD. Local runs without a commit can still record the scanned working tree. Historical evidence is retained. A matching test title and file without a location or assertion ID now show as unconfirmed.
- Two new regressions initially failed. A newer failed command with the same scope left the earlier pass complete. A newer failure scoped to the test file disappeared from a design covering implementation files. Both now require review, leave the selected evidence pinned and keep the competing run reachable. The 115 focused acceptance, presentation, design verification and editor tests passed after the correction.

### Repeating the size comparison

Run `node scripts/measure-evidence.mjs`. For the baseline, use the same script with the sources at `76ceef2`. The synthetic Shop design has one preservation note, 100 repository runs and 80 named cases per run.

| Initial Design report | Before | After |
| --- | ---: | ---: |
| Choices rendered | 8,100 | 40 |
| JSON bytes | 771,179 | 9,686 |
| Editor HTML bytes | 1,059,671 | 9,453 |

The measurements cover uncompressed sizes only. The CLI still returns full reports. The browser retains the run IDs for checkpoints and fetches more choices from the same state. The server still examines all relevant results to decide verification.

### Read-only compatibility check

Scanned a clean local `kachiuli/shello-rewrite` checkout at `bf1f67d462702e6178d5928a4e19798ceb494672`, 28 commits behind its tracking branch, with `workspace-scan-v22` and a fresh analysis directory outside the subject. Run `node src/cli.js scan "PATH_TO_CHECKOUT" --budget-mib 128 --scope "**"`. No model key was set. No subject dependencies, application or tests were run. The checkout remained clean.

- The scan took 16,679 ms. It inventoried 4,157 files, parsed 2,292 (61,783,338 bytes, zero reused) and kept 1,865 inventory-only files. No exclusions, skips or partial parses.
- Counting the underlying edges gave 13,044 resolved internal references, 4,244 external references, 275 unresolved literals and 84 computed references. The 14 uncertain runtime loads can overlap these groups. The earlier total of 277 below double-counted the two workspace imports. There were 26 other internal gaps and 247 configuration gaps, including 243 missing and four incomplete contexts.
- Of 236 importers missing a compiler project, 233 fell outside a nearby project and three had no nearby project. The scanner uses TypeScript 5.9.3 while this checkout declares 6.0.3. Cthru keeps these targets uncertain.
- In Chrome, opened **Review dependency gaps**, filtered by project configuration, paged to references 41–80, reloaded that page, searched within the filtered category and opened a row to see the nearby project that excluded the file.

## Large maps and verification follow-up · December 11, 2026

Started from `68fadb105b4db907930aeea71e253ea5d2567e02`. The implementation through `1876de4baf3293b31fa247c0a6babdcffa2e8dbd` includes scanner `workspace-scan-v21`. No dependency changes.

- **Local release check.** On Windows with Node 24.18.1, `npm run check` passed in the working tree. TypeScript checked 25 of 82 production modules, up from 21. The production build passed, 573 Node tests passed and the Windows symlink test skipped. Both Chrome workflows passed. A final CSS adjustment to keep the status badges clear of Fit and Expand was rebuilt with `npm run build` and checked with Chrome at 390 pixels.
- **Selection and verification.** The initial Chrome run caught a stale test selector after the second checkbox list was removed. The updated test reads the operation and source line in the same row. Chrome checked one selector per operation, insert availability, hidden selections, saving and reopening, receipt retrieval staying direct, deliberate order-route drift, and a separate failed receipt test. The report paired the preserved import with the failure. The follow-up included the expected and actual result and rerun command.
- **Large history.** Chrome opened a synthetic 41-case run from a compact map and reached the last case. In a separate serialization fixture with 1,000 runs of 40 named cases, one linked title per run and an otherwise empty snapshot, the opening response fell from 71,697 bytes at `68fadb1` to 6,497 bytes. Both contained 20 recent runs. Case bodies on that first response fell from 800 to 20. This measures uncompressed JSON only. Opening Verification loads the deferred cases. Design reports and explicitly requested older pages can still be large.
- **Independent reviews.** Standards review found three issues involving configuration eviction, comparison of approved signatures and inconsistent operation selectors. The specification review found seven gaps involving failure headlines, historical source links, duplicate selectors, failure details, resizing, unrelated verification notices and heavy history pages. The two reviews overlapped on operation selection. A final independent check of selection, case loading and route visibility found no material integration issue. Historical links need a recorded GitHub Actions URL and a full commit. A route too wide for readable zoom can still require Neighbors or Fit. There was no timed study with human participants.

### Read-only compatibility check

Used a separate workspace outside both repositories and a clean full checkout of the Shello rewrite at `bf1f67d462702e6178d5928a4e19798ceb494672`. The local branch was 28 commits behind its tracking ref. The checkout remained clean. No Shello installs, builds, applications, tests or CI were run. Reproduce against an authorized local checkout with `node src/cli.js scan "<checkout>" --budget-mib 128 --scope "**"`.

The final local scan with the implementation at `1876de4` and only Cthru documentation changes pending reported 16,201 ms. Cthru inventoried 4,157 files, parsed 2,292 (61,783,338 bytes, zero reused) and retained 1,865 as inventory only. None were excluded, partial, or skipped. The scanner resolved 13,044 internal references and classified 4,244 external references. Of 277 unresolved literals, 28 were internal, 247 lacked configuration context and 2 involved workspace resolution. It also reported 84 computed references and 14 uncertain module loads. The project and scanner TypeScript versions differ. These timings are observations under local load, not a speedup claim.

The existing coding agent used bounded source reads, search continuation and a second pinned query page. Five cited roles and four relationships survived a viewer restart and rescan without a model key. In Chrome, searching for the shared operation showed both endpoint files. The inspector, all four lenses and source links remained reachable. A local example boundary rule showed 66 included files, 66 exclusions and zero additions when unchanged. Previewing an expanded draft added 66 files and governed 132, with no confirmed violation in the evaluated subset. The example is a partial check. All private evidence, rule data and maps stayed outside this repository.

## Operation selection and test evidence · December 11, 2026

Started from `0735753c8da1512ab9256a787b1bc9a3ca83549d`. Tested the Windows working tree before committing the implementation as `92ac417a4b9b086870a0826dfe762e86a49eaa51`. The only subsequent source edit before that commit removed a trailing blank line. Node 24.18.1, scanner `workspace-scan-v20`. No dependency changes.

`npm run check` passed the configured TypeScript check (21 of 82 production modules), production build, Node suite (563 passed, one skipped, zero failed) and both Chrome workflows. Windows skipped the symlink-creation test due to its privilege requirement. The first integrated run exposed an existing project-rule retention requirement. The correction keeps the last map, marks retained rules stale and tests profile repair and deletion.

### What to repeat

- **Protect work and evidence (review items 1–12).** Try a broken, oversized, unsupported or incompatible document. Chrome kept the checkout and selection. Exercise Stay and Keep recovery before switching. Scanner tests cover invalid YAML, a damaged recent-project pointer, multi-dot projects and generated-folder casing. A recorded zero-pass suite leaves a behavior requirement open. The report leads with the required failure. A selection from history stays pinned. Named cases, evidence dates, source comparisons, projection recovery and selective wire labels have focused tests.
- **Explore and design (13–23).** Try the welcome actions and Checkout. Chrome checked mobile startup and desktop resize, tested the selected label and its pointer target, checked bounds after Fit and selected one name in a shared import. Insert Order Service only for order submission. Review both proposed legs, undo once and compare an alternative without replacing the draft. Chrome also exercised saving, restarting the viewer, reopening a draft, combining and deleting proposed modules and protecting an externally changed design.
- **Rules, search and handoff (24–34).** A new rule on the Checkout connection governs the importer. Storage appears as context. Chrome tested typing in the middle of a lens filter and waiting for a delayed declaration search. A copied request can identify a saved answer or changed source. Verification distinguishes known test files, discovered candidates, design checks and Poteto links. The isolated implementation kept receipt retrieval direct. Restoring the order import produced drift. A separate broken receipt assertion appeared in the follow-up with the case and rerun command.
- **Cost and maintainability (35–49).** Check pinned reads during a refresh, bounded history, stale results after switching projects and final content validation after submitting evidence. The dependency tests describe each business outcome, including separate manual and automatic matching. The Chrome harness checks real pointer targets alongside keyboard and accessible-name checks. `npm run check` requires Chrome by default. See [workspace safety](docs/workspace-safety.md) for the settings, recovery and paging rules.

### Bounded measurements

`node scripts/measure-evidence.mjs` renders the Verification lens with 4,000 files, 40 loaded runs and 200 cases per run. Searching for receipts reduced the case rows from 8,000 to 40 and generated HTML from 3,656,239 to 50,393 bytes. The review measured 154.69 ms for the seven-sample median. Two local runs after the change measured 16.43 and 7.21 ms. Row counts are checked automatically. Timing varies with machine load and excludes Chrome layout and network transfer.

In the 1,000-run fixture, the initial payload fell from 3,171,862 to 63,842 bytes by loading the newest 20 runs first. Older records are available by page and the server evaluates explicit acceptance links against full history. Verification reports with many relevant runs can still be large. These figures describe the synthetic fixtures only. This pass did not run a fresh Shello scan or a timed user study.

## Guided exploration, comparison and named projects · December 11, 2026

Started from `8fdce1d07ec01240ae46d3cd5b59d9f4a5cf6a49`. The Windows runs used the working tree committed as `8e150c1649b6d319127d79f1dc4084d212b01811`, including scanner commit `945638a` (`workspace-scan-v19`). Node 24.18.1, TypeScript 5.9.3. No dependency changes.

- `npm test` built the production browser bundle and passed 519 of 520 tests on Windows. The symlink test was skipped for permissions. `npm run typecheck` for the configured subset, `npm ls --depth=0` and `git diff --check` passed.
- In an isolated Linux copy under WSL, `npm ci`, build and typecheck succeeded and all 519 then-current tests passed, including the symlink test. After the last swapped-ID fix, `node --test test/dependency-comparison.test.js test/design-editor.test.js test/inspector-contracts.test.js` passed 86/86 on both Linux and Windows.
- `node scripts/check-map-history-browser.mjs` and `node scripts/check-design-browser.mjs` passed in headless Chrome on Windows. The first exercised keyboard navigation from the welcome screen, focus after search and view changes, opening a design copy from the map, and controls at narrow widths. It inspected accessible names on six screens and checked that browser zoom shortcuts were available. The viewport tests emulate narrow screens. They do not measure assistive technology usability or physical device behaviour.
- Checkout redirected only `submitOrder`, kept `readReceipt` direct, restored a saved draft after restart and verified both operations after implementation. Restoring the old order import caused drift. A separate failed receipt assertion appeared in the follow-up with its case and command even though the direct import remained. Chrome saved and reopened a real browser-managed file and protected external changes. The harness supplies the file handle in place of the operating system picker. It also exercises downloads and file input. The picker window, macOS and Linux browsers remain untested.

### Corrections and performance

A conflicting saved import could appear on an unrelated current row. With two operations exchanging scanner IDs, both rows could appear conflicting. Separate saved and live indexes now follow the matched operation. A redirect with both routes present offers evidence for each. Missing identities keep their original evidence separate from current sources. A fresh report can supply verification in the map. A stored checkpoint alone cannot.

On a previously saved 4,157-file snapshot, compare eight visible selections on a structural overview with 14 visible nodes and 564 omitted. For each selection, `projectViewport` returned a graph deeply equal to a fresh `projectGraph` result. Seven timing samples gave a median of 167 ms to reconstruct all eight vs under 0.01 ms to reuse an existing projection (500 batches per lookup sample). This measures only graph preparation. It excludes initial projection, source loading, layout, painting and other interaction costs. An omitted selection, changed facts or different filters can require rebuilding. Relative to `8fdce1d`, this pass added 595 net source lines and 607 net test and browser-check lines by raw Git line count. These include whitespace and comments, unlike the earlier token counts. There is no project-wide 100× speedup or 50% reduction claim.

### Read-only Shello scan

The full local checkout at `bf1f67d462702e6178d5928a4e19798ceb494672` was clean before and after, 28 commits behind its local tracking branch. Use a fresh `CTHRU_WORKSPACE` outside the subject and an unused `CTHRU_PORT`, then run `node src/cli.js scan "<checkout>" --budget-mib 128 --scope "**"`. Scan time was 18,086 ms, with 19,159 ms elapsed for the command. No subject code, installs or tests ran.

| Measure | Previous v18 run | v19 |
|---|---:|---:|
| Inventoried / parsed / inventory only | 4,157 / 2,292 / 1,865 | 4,157 / 2,292 / 1,865 |
| Parsed bytes | 61,783,338 | 61,783,338 |
| Excluded, partial, reused, skipped for limits or errors | 0 each | 0 each |
| Resolved internal references | 13,046 | 13,044 |
| Unresolved internal references, including workspace targets | 26 | 28 |
| Missing configuration context | 550 | 247 |
| Computed references | 84 | 84 |
| External references | 3,941 | 4,244 |
| Uncertain execution, overlapping other categories | 18 | 14 |

Named TypeScript projects supply context for another 303 references. Two extensionless ESM references now show an unresolved target under their actual NodeNext test project. Of the other 26 unresolved internal references, 24 have no matching file in the inventory and two use unexported workspace subpaths. Some test files still lack a project, and a package-based configuration is unavailable. The map remains incomplete. These results describe the local checkout only.

## Browser workflow and evidence corrections · December 11, 2026

Tested the working tree on `156fb8a` committed as `6afd453e4c6295ec00dc610cde43bdbf947a825c`. Windows, Node 24.18.1 and TypeScript 5.9.3. This pass uses `workspace-scan-v18`. Earlier performance figures below belong to the prior scanner.

- `npm test` completed with 499 passes, zero failures and one Windows symlink permission skip out of 500. The first run exposed two outdated expectations. The handoff fixture now checks exit 2 and the affected rule when an enforced check has no files, then exit 4 after adding a forbidden import. The recovery test checks the missing-snapshot code and explicit repair command. All 14 tests in `node --test test/workspace.test.js test/poteto-handoff.test.js` passed before the full rerun.
- `npm run build`, `npm run typecheck` for the configured subset, `npm ls --depth=0` and `git diff --check` passed. Focused checks covered linked policy drift, unresolved evidence, exact references, marker repair lines, real JSDoc type imports versus prose, line boundaries and damaged workspace recovery.
- In headless Chrome, `node scripts/check-map-history-browser.mjs` exercised search, paging, a missing bookmark, lens restoration, rule scope, both paths into Design, operation selection, hidden selections, draft cancellation and declining a checkout switch. At 1280 × 800 the three Checkout nodes and both comparison columns fit in Design. The phone check used viewport emulation.
- `node scripts/check-design-browser.mjs` exercised selective redirects, keeping receipt retrieval direct, undo/redo, notes, layout, file export and import across restart, independent drafts, verification focus, narrow-screen controls, module edits, implementation, drift and follow-up. A deliberately failed receipt assertion in the isolated fixture reached the follow-up prompt with its test case and command. This uses Chrome downloads and imports. Native file pickers and other operating systems remain untested.

### Read-only scan with the corrected scanner

The local Shello rewrite checkout at `bf1f67d462702e6178d5928a4e19798ceb494672` was clean before and after. It was 28 commits behind its local remote-tracking branch. This check applies to the named revision only. Set `CTHRU_WORKSPACE` to a fresh temporary path outside the subject and run `node src/cli.js scan "<checkout>" --budget-mib 128 --scope "**"`. No Shello packages were installed and no Shello code or tests ran.

- Scan time was 19,711 ms, with 21,184 ms elapsed for the command. Of 4,157 files, 2,292 parsed (61,783,338 bytes) and 1,865 were inventory only. Zero excluded, partial, reused, over budget or skipped on error.
- 13,046 internal references resolved. 26 internal references remained unresolved, including two workspace targets. Another 550 lacked configuration context, 84 were computed and 3,941 were external. Execution was uncertain for 18 loads. This is an incomplete dependency map. The scan did not verify Shello behavior.

## Efficiency and correctness · December 11, 2026

**Goal.** Remove repeated work from repository analysis, dependency exploration, design editing and verification. Preserve source evidence, explicit uncertainty, live content checks, file compatibility, synchronous draft recovery and the host-agent workflow. Measure 50% less handwritten code and 100× faster execution as exploratory targets for a redesign.

These measurements compare `e16558cfa436dcb2030fd8025873e36721f99591` with the uncommitted working tree on that revision. Windows, Node 24.18.1, TypeScript 5.9.3. No new runtime package, service, scan allowance or background worker.

### What changed in practice

| Workload | Before | After |
|---|---:|---:|
| Both scanners on the expanded Cthru test tree, false imports inside strings | 9 | 0 |
| 5,000 distinct operations between two endpoints, all IDs changed, fresh process | 9,149 ms | 69 ms |
| Same design, unchanged IDs | 19.1 ms | 18.3 ms |
| Edit one objective in that design, including validation and recovery serialization | 25.4 ms | 17.6 ms |
| Node search for `app`, first 35 results on the large map | 203 ms | 84 ms |
| Node search without matches on the same map | 196 ms | 16 ms |
| 16 rules covering the same 4,157 synthetic files, detailed relationship calculation | 378 ms | 47 ms |
| Browser overlap data for those rules, decoded JSON | 24,315,383 B | 6,023 B |
| Open Design from the 14-node overview, decoded catalog | 16,881,681 B | 7,507,754 B |
| Return to the same Design scope, decoded response body | 16,881,681 B | 18 B |
| Change workspace state with identical structural facts, atomic write only | 68,744,873 B | 65,568 B |
| Production browser JavaScript + CSS before HTTP compression | 521,079 B | 502,981 B |

- **Design.** Compare the same two-node fixture using `reconcileDesign` with named operations and matching bindings. Alternate the baseline and working implementation. Five fresh Node processes per version matched all 5,000 references. The respective ranges were 8,365–10,207 ms and 52–91 ms. Median peak process RSS fell from 135.9 to 88.3 MiB. A second in-process comparison checked the full result objects for equality and timed 15 unchanged comparisons and 15 edits per version. Editing measured a storage stub, excluding the DOM and actual disk. A changed route or ambiguous binding still requires the full identity checks.
- **Search and rules.** Compare first-page objects for 14 queries including escaped characters. Nine paired timings for each reported search. The rule calculation used ten paired samples and compared the full results. Only the browser summary replaces per-file overlap arrays with counts. Both source and inventory revisions must match to reuse an evaluation. A regression with an asset removed but unchanged code originally counted two governed files and now counts one.
- **Network.** Chrome 158 reported 1,507,722 → 1,106,658 compressed bytes on initial Design entry. Reopening the same scope checked checkout, source, inventory and workspace revisions twice. Each returned 18 body bytes plus headers. The initial entry still took about 0.8–1.1 seconds in the two candidate sessions. Smaller payloads do not establish a first-paint speedup.
- **Storage.** Compare full JSON publication with a state-only update on the same corrected map. Median 1,145 ms over three full writes and 9.3 ms over seven small writes. The latter reuse 66,815,281 bytes of structural facts on disk. This excludes rescanning, rechecking live source and the initial snapshot write. Workspaces with at least 2,000 files and edges combined use a version 3 manifest with a content-addressed snapshot. Readers also accept versions 1 and 2. Tests exercise failed publication, concurrent calls, unchanged rescans, missing and modified snapshots. Cleanup is best effort after publication. A failed cleanup can leave an unused snapshot until a later scan.

### Read-only compatibility check

Local Shello rewrite `bf1f67d462702e6178d5928a4e19798ceb494672` was clean before and after. Run `node src/cli.js scan "<checkout>" --budget-mib 128 --scope "**"` with an isolated `CTHRU_WORKSPACE` outside the subject. The 10,000-file inventory cap was unchanged. No subject dependencies, scripts, tests or applications ran.

- 4,157 files inventoried, 2,292 parsed (61,783,338 bytes), 1,865 unsupported. Zero exclusions, partial parses, budget skips or errors.
- 17,647 references included 13,046 resolved internal, 26 unresolved internal (including two workspace targets), 550 missing configuration context, 84 computed and 3,941 external. Eighteen loads also had uncertain execution. The graph remains incomplete.
- File content, declaration, export and warning checksums matched. All four removed references were spurious JSDoc edges. Three were inside string literals and one duplicated a real dynamic import that remains on the map. The new scanner identity is `workspace-scan-v17`.
- Two cold comparisons in opposite orders gave 40.2 → 25.8 seconds and 42.6 → 48.0 seconds. CPU time decreased in both. Across five alternating warm pairs, wall medians were 12.12 → 11.42 seconds and CPU medians were 10.22 → 7.92 seconds. The machine and filesystem cache varied substantially. No consistent cold wall-time improvement has been demonstrated.

### Limits, size and checks

- The original Cthru tree had two false imports. The new regression fixtures expose seven more to the old scanner. Both scanners ran on the same expanded working tree. Across five fresh processes each, cold medians were 1.25 → 1.28 seconds. The peak RSS medians were 171 → 176 MiB, with overlapping ranges. Ten warm medians were 250 → 243 ms. These figures do not establish an across-the-board speedup or a guarantee of zero resource increases.
- Handwritten production code grew **34,233 → 34,456** lines (+0.65%). Tests grew **18,068 → 18,351**. Count JS/TS lines with syntax tokens, plus nonblank CSS and markup after stripping comments. Count the browser scripts with tests. Exclude generated assets, packages, lockfiles, examples, tooling configuration and docs. The expense includes safer large-workspace publication, conservative matching and revision checks. Removing the single D3 path helper retired two runtime and two type packages. The production import graph has 205 local references and no detected cycles.
- The 100× target was reached for specific operations. The project-wide goals of halving code and making all work 100× faster were not reached. No change trades away instant recovery, content checks, unresolved evidence, test cases or older design readers. The optional model route stays isolated. Interactive timings depend on the workload and machine.
- `npm test` passed 477 of 478 with zero failures. Windows skipped one test because symlink creation was unavailable. `npm run build` passed, including the pretest build. `npm run typecheck` passed for its configured subset (18 of 70 JS/TS files). `npm ls --depth=0` and `git diff --check` passed.
- `node scripts/check-map-history-browser.mjs` and `node scripts/check-design-browser.mjs` passed in actual headless Chrome. Checkout redirected orders only, retained direct receipts, restored typing on immediate reload, reopened an independent draft after restart, detected drift and included a failed receipt assertion with its command in the follow-up. The browser run used downloads and imports. Native file pickers and other operating systems were not exercised.

## Product review corrections · December 11, 2026

These checks ran on Windows with Node 24.18.1, starting from `af042278e3810212bcdd11a90a4dd017d19abc0e` with the changes in this pass still uncommitted. [Review follow-up by finding](docs/review-fixes.md) covers G01–G03 and P01–P64. Earlier results below describe their own revisions.

| Check | Result |
|---|---|
| `npm test` | 464 tests, 463 passed, zero failed. One Windows symlink-creation test skipped. |
| `npm run typecheck` | Passed. Strict checking covered 18 of 68 JS/TS source files, up from 14 of 67. Other modules rely on behavior tests and bundling. |
| `npm run build` | Passed. |
| `node scripts/check-map-history-browser.mjs` | Passed in Chrome. Covered the first map at 390×844, browser history, a fresh load of a saved question, exact line 44, brace patterns, checkout-specific settings, the guided YAML editor, canceled discard and project patch preview. |
| `node scripts/check-design-browser.mjs` | Passed in Chrome, including the 1280×800 editor, moving both endpoints, reference search, Fit, partial edits, recovery, Save As, service restart, comparison, drift and failed-test follow-up. This uses real browser downloads and imports. Native file-picker behavior has unit coverage only. |
| `git diff --check` | Passed. |

### Checkout

The browser followed the two named imports on one statement. After a Fit, only `submitOrder` moved through Order Service. The design explicitly kept `readReceipt` direct. An isolated implementation passed its receipt check, then restoring the original order dependency triggered drift. A separate broken receipt implementation preserved the direct route but failed the assertion. The follow-up included the command `node check.mjs`, case `case:receipt-retrieval` and the affected route. The browser also retained a workflow title after adding a step, retained a disputed review through a depth change and required a fresh export after an edit. A supplementary Chrome check started at the receiving function and showed the caller. Starting a rule there selected the storage file only.

A separate, no-key CLI check used disposable Checkout copies. It read the receipt source, submitted one role, a group with a shared supporting file and an investigated relationship, exported `analysis --portable`, then used `submit FILE --reattach` on the second copy. A scoped query returned the same operation. A repeated import into that occupied workspace failed as intended.

The initial regressions included false receipt changes when combining imports, a missing scope check on linked evidence, and a continuation repeating an earlier line after insertion of an unrelated binary. Focused tests now cover named bindings in both directions, mixed type/value imports, rule membership and separate inventory pins. An independent code review also found the missing check on the last uncertain workflow step and the need for stricter transfer validation. These have regression coverage.

### Large workspace smoke check

A read-only scan used a clean local checkout of `kachiuli/shello-rewrite` at `bf1f67d462702e6178d5928a4e19798ceb494672` with scanner `workspace-scan-v16`. The checkout was behind its local tracking ref. This check did not fetch or update it. A temporary Cthru workspace outside the repository used scope `**` and a 128 MiB parsing budget. To repeat against your own checkout, run the following from a built Cthru tree.

```powershell
$env:CTHRU_WORKSPACE = Join-Path $env:TEMP ("cthru-review-" + [guid]::NewGuid())
node ./src/cli.js scan "C:\dev\shello-rewrite" --budget-mib 128 --scope "**"
node ./src/cli.js viewer "C:\dev\shello-rewrite" --view design
```

Use an unused Cthru port or stop the old viewer first. Open the printed local URL. The measurement used a cold workspace and browser resource timing. It is one observation, not a performance guarantee.

| Measurement | Observed |
|---|---:|
| Workspace initialization with scan | 27.757 s |
| Inventoried / parsed JS and TS | 4,157 / 2,292 |
| Parsed bytes | 61,783,338 |
| Unsupported / excluded / skipped by limit / skipped by error | 1,865 / 0 / 0 / 0 |
| Resolved internal / external references | 13,046 / 3,942 |
| Unresolved internal / workspace / configuration | 29 / 2 / 550 |
| Computed references / uncertain module loads | 84 / 18 |
| Initial Design catalog requests / decoded bytes | 1 / 16,881,681 |
| Design entry to first observed node | 739 ms |
| Drawn nodes visible after Fit / drawn connections | 14 of 14 / 45 |

The previous review observed two initial catalog requests. One sizable catalog remains. This run assessed coverage and map display only. No Shello application, dependency install, deployment, test suite or CI ran. No private source or maps were copied into Cthru. The checkout remained clean. Unresolved references and inferred relationships still require investigation.

## Selective Checkout dependencies and failed acceptance checks

Tested local changes based on `31c387b314ea69b89cd120f8ed90a3b72a29c847` with Node 24.18.1 on Windows. The Checkout browser walkthrough uses a disposable copy of the example and a separate analysis workspace.

| Step | Observed result |
|---|---|
| Import order submission and receipt retrieval in one declaration | Chrome offered two independently selectable bindings. The draft redirected only `submitOrder`. |
| Reorder the imported names, restart, and reopen | The saved order reference still selected order submission. **Keep selected direct** saved a separate requirement for `readReceipt`. Save As kept the earlier draft available. |
| Implement the service and run `node check.mjs` | Checkout imported order submission from Order Service and receipt retrieval directly from Storage. The browser and CLI verified the design with the recorded passing receipt case. An unrelated rule edit preserved the assessment. |
| Reintroduce direct order submission | The receipt test still passed. The architectural result detected drift and generated a follow-up for the order route. |
| Restore the desired routes and break the stored receipt result | The receipt assertion on line 6 of `check.mjs` failed. The browser displayed **Conflicting**. Its follow-up named `case:receipt-retrieval`, gave the recorded command, and identified the direct receipt dependency to preserve. |

`npm test` passed 428 tests with one Windows symlink-permission skip. The production build and `npm run typecheck` passed. Both real Chrome walkthroughs passed (`node scripts/check-design-browser.mjs` and `node scripts/check-map-history-browser.mjs`). An additional Chrome check exercised a two-operation investigation, archive and restore, and independent paging through 32 investigations. The tests also cover legacy design reconciliation, module membership drift, shared-import selection, stale investigation evidence, workspace rule authority passages and the candidate Poteto gate.

A separate read-only scan of the clean Shello checkout at `bf1f67d462702e6178d5928a4e19798ceb494672` used scanner v15 with scope `**` and a 96 MiB budget. It inventoried 4,157 files, parsed 2,292 (61,783,338 bytes), and classified 1,865 as unsupported. Zero files were excluded, partially parsed or skipped. The scan resolved 13,046 internal references and reported 26 unresolved internal references (including two workspace targets), 550 unresolved configuration-context references, 84 computed references, 18 uncertain runtime loads and 3,941 external references. The cold parse-cache scan took 31.2 seconds. Building the design catalog took 0.4 seconds. Selecting 100 internal statements returned 341 statement and binding records and 163 nodes in 38 ms on this machine. The checkout was clean afterward. Shello application behavior was outside this check.

## Change review and planning module boundaries

Tested the working changes on Windows with Node 24.18.1, starting at `a0fd6efd3a5f81c634d008ef57a53774a01c9fe3`. The Checkout walkthrough used independent disposable checkouts, an external analysis workspace and the existing coding-agent CLI.

| Interaction | Evidence checked |
|---|---|
| Review one Storage operation | The browser and CLI used the same report. Redirecting order submission changed its source dependency while the receipt import remained direct. The report distinguished the named receipt test from an inferred call and kept its outcome after an unrelated rule edit. |
| Return to a review | The marked comparison, ordered workflows, questions, source-backed replies and maintainer decisions survived reopening. Changed support flagged a saved interpretation for review. A stale mutation was rejected. |
| Combine or retire a boundary | Projection tests exercised both module-level relationships and imports between their child files. Current retained the original identities. Proposed flagged affected connections. Verification checked retirement against scan coverage and required source evidence for responsibility transfer. |
| Start from an empty project | Chrome created a draft boundary, recorded a behavior to preserve, saved a local rule and opened the exact optional Poteto adoption patch. Browser navigation also covered search filters, individual reference actions, in-file search and scan settings. |

`npm test` passed 408 tests with zero failures and one Windows symlink-permission skip. `npm run typecheck` and `npm run build` passed. See the Shello measurement below for read-only compatibility and the remaining unresolved references. The module-editing acceptance fixture was Checkout.

Both Chrome walkthroughs passed: `node scripts/check-map-history-browser.mjs` and `node scripts/check-design-browser.mjs`. The design walkthrough combined two draft modules, undid and redid the combination, downloaded and reopened the proposal, compared a planned Storage removal in Current and Proposed, and deleted and restored a draft. The fixture sources matched their pre-edit contents. The separate implementation phase recorded a passing named receipt check, verified the selective order redirect, then detected the direct order route when it was deliberately reintroduced.

## Authority continuity, reviewed exceptions and warm rescans

The implementation based on `a0fd6ef` adds exact authority-passage review, readable allowed/forbidden rule examples, accepted-debt ownership and review dates, and an in-memory parsed-fact cache. Authority changes keep the valid rule active while marking its passage for review; they also change the Poteto agent-projection fingerprint. An overdue exception stays explicitly accepted until a person updates the baseline and appears in `waiversNeedingReview`.

A disposable 1,200-file TypeScript fixture with 1,199 internal aliases measured 6.43 seconds cold, 2.32 seconds warm, 3.22 seconds after one source edit, and 12.29 seconds after a compiler-option edit on this shared development machine. The warm and one-file runs reused 1,200 and 1,199 parsed records. The compiler-option edit deliberately reused none. Dependency resolution ran on every scan; a regression changes a path alias and confirms the resolved edge changes. These timings are a relative local benchmark and not a Shello acceptance measurement.

The final read-only compatibility measurement used the clean local Shello checkout at `bf1f67d462702e6178d5928a4e19798ceb494672`, scope `**`, and a 96 MiB parsing budget. A cold scan took **146.431 seconds** and the immediately repeated warm scan took **34.206 seconds** (76.6% less elapsed time) on the shared development machine. Both produced snapshot `sha256:6792ba1a04ec2c86e70583f4d3c32990b2ffb52fc44d628591bf6a0f0104a8c4` and the same independent structural digest. The warm scan reused all 2,292 parsed-fact entries. Both runs inventoried 4,157 files, parsed 2,292 (61,783,338 bytes), classified 1,865 as unsupported, and excluded or skipped zero. They resolved 13,046 internal references; reported 26 unresolved internal references (including two unresolved workspace targets), 550 unresolved configuration-context references, 84 computed references, 18 uncertain module loads and 3,941 external references. Shello remained unchanged and none of its dependencies, applications, tests or CI ran.

A structural-only **Review change** used the normalized Shello snapshot, empty agent analysis, no rules and no recorded verification runs. Selecting the public `createHomeClient` operation in `apps/web/app/home-client.ts` returned exactly one direct structural reference and zero investigated relationships. The report also retained the incomplete-coverage counts above instead of presenting the result as exhaustive. No private source text was copied into this repository.

Focused rule, project, baseline, adoption, scanner, and workspace regressions cover authority drift, projection drift, exception validation, expiry reporting, staged rollout, cache equality, one-file invalidation, configuration re-resolution, and bounded cache pruning. The focused run passed 74 tests with zero failures and one Windows symbolic-link-permission skip. `npm run typecheck` and `npm run build` passed.

## Dependency identity, draft recovery and rule evidence

Tested on Windows with Node 24.18.1, starting at `b9f8a541b892d445479c6f242c0785ee8e8e0d56` with the correction changes in the working tree.

| Case | Observed after the correction |
|---|---|
| Both `foo.js` and `foo.ts` exist, or multiple TypeScript bases contribute alias and selection settings. | Focused fixtures compare Cthru with the installed TypeScript resolver. The map selects the TypeScript source and preserves the originating configuration. Excluded source files carry a missing-context status. |
| An npm workspace has an unrelated example package sharing an external dependency’s name. | The example stays outside the declared workspace. File-scoped warning queries include relevant compiler-config diagnostics. |
| Preserve a lazy import or a named API operation whose response changes. | Eager loading and changed response contracts trigger review. Stale agent relationships leave removal and redirect questions open. |
| A proposed route already exists, but its purpose, parent module or effects still need evidence. | Verification distinguishes each outstanding requirement. The design file, implementation instructions and comparison preserve the chosen bindings and parent. The objective remains visible alongside structural results. |
| Type into a saved objective and reload Chrome immediately. | Chrome displayed **Unsaved changes**, warned on reload, and recovered the full text. A separate storage regression closed one of two sessions editing the same document and recovered the other session’s text. A near-limit design serialized within the 2 MiB import limit. |
| Search for an external endpoint and a function beyond the first 30 matches. | In Chrome, `node:path` was selectable and paging reached `branchLeaf46` among 47 matches. Verification rendering retained both files’ exact citation ranges. Codebase used scanned declaration totals before lazy loading; Static analysis showed both function names. |
| Edit a linked rule, misspell an exclusion, or skip an unrelated file. | Tests cover versioned execution and baseline evidence, rejection of the misspelled key, separate stale/current attribution for a run linked to two rules, and evaluation of a fully scanned rule scope. |

The final read-only scanner v14 run used the clean local Shello checkout at `bf1f67d462702e6178d5928a4e19798ceb494672`, scope `**`, and a 96 MiB parsing budget. It took **71.1 seconds**, inventoried **4,157 files**, parsed **2,292** (61,783,338 bytes), and classified **1,865** as unsupported. Excluded, partial and skipped counts were all zero. Of **17,647** references, **13,046** resolved internally, **3,941** were external, **26** were unresolved internally (including two workspace targets), **550** lacked sufficient compiler context and **84** were computed. Separately, 18 references had uncertain runtime loading. The compiler-context count includes 546 references in test files outside the discovered TypeScript projects and four with incomplete configuration. Independent test-runner aliases and unreferenced test-only configurations require further evidence. The compatibility check covered scanning that checkout; the end-to-end implementation and drift tests used Checkout.

On the same saved Shello snapshot used during review, repeated repository-wide no-match searches took **32–33 ms** server-side after a **264 ms** first query. The pre-correction measurements were **227–284 ms** per query. These measurements cover search processing on this machine.

The final `npm test` run passed **389 tests** with zero failures and one Windows symlink-permission skip. `npm run typecheck` and `npm run build` passed. Both `node scripts/check-map-history-browser.mjs` and `node scripts/check-design-browser.mjs` passed in Chrome. The design walkthrough used a disposable Checkout copy and the existing agent CLI. It kept receipt retrieval direct, opened its source, recovered typed edits, saved and reopened a selective order redirect, and retained valid assessments after an unrelated rule edit. After implementation it reached 100% verification, ran the receipt check, then detected the deliberately restored direct order import and generated a follow-up. Independent review also reproduced an older tab being offered ahead of a newer edit after restart. Regression tests now cover recovery ordering and retaining a draft when recovery is declined. `npm pack --dry-run --ignore-scripts --json` included this verification record.

## Reading and verifying the exact dependency

Tested the working changes based on `30792df7c96268e03347de480afb005caafd810f` with Node 24.18.1 on Windows. The Checkout walkthrough used a disposable copy and a local coding-agent submission. It required no model key.

| Reproduction | What the user can now see |
|---|---|
| Keep the local name `readReceipt` but replace the imported export `savedReceipt` with `emptyReceipt`. | The preservation requirement changes from **Implemented** to **Requires review**. The saved design and the implementation prompt retain both the exported and local names. |
| Select Checkout’s `receipt` function and follow its workflow. | Chrome showed **receipt calls readReceipt in storage.js**. The initial trace offered only **Retrieve the saved receipt**. **Browse all workflows** exposed the other starting points. The same connection remained readable at a 390-pixel viewport. |
| Pick a destination named `scanner.js` in Cthru’s own map. | The editor offered separate **analysis/scanner.js** and **src/scanner.js** choices. In Checkout, source links on both structural and assessed requirements opened the cited lines and retained the selected module. |
| Import `node:path` from two files within Checkout, alongside its two Storage imports. | Checkout showed two outside destinations across four references. Both `node:path` importers remained inspectable. Identical unresolved relative paths in different files still had separate entries. |
| Govern two files but check only one, then inspect an execution from a prior snapshot. | The rule shows governed and checked file counts separately. The four-lens summary identifies the older execution. Each dependency row names its source, target, interface and source line. |

In Chrome, a rule covering 209 dependency references paged from references 1–40 to 41–80 in both the saved rule and the draft. The draft retained its YAML, graph preview and keyboard focus. The full Checkout walkthrough saved and reopened the design, checked the receipt after an unrelated rule edit, implemented the order redirect in a disposable copy and detected its deliberate reintroduction. The receipt design previously saved with scanner v12 also returned **2 of 2** after reopening with v13.

A synthetic module containing 100 files and 8,000 internal imports took about 2.16 seconds to project before the fix and 14 ms afterward (medians of three runs on the same machine). All 8,000 reference IDs were retained. This measurement covers graph projection.

Scanner v13 also scanned the clean, read-only local Shello checkout at `bf1f67d462702e6178d5928a4e19798ceb494672` with a 96 MiB budget and scope `**`. The scan took 50.0 seconds, inventoried 4,157 files and parsed 2,292. There were 1,865 unsupported files, zero exclusions and zero skipped files. Of 17,647 references, 13,044 resolved internally, 4,480 were external, 28 were unresolved internally, 11 had incomplete configuration and 84 were computed. The root graph projected 14 visible nodes, 54 connections and 6,999 internal references in 51 ms. Shello was used for read-only scanning and projection only.

`npm test` passed 356 tests with zero failures and one Windows symbolic-link skip. `npm run typecheck`, `npm run build`, `node scripts/check-design-browser.mjs --keep`, `node scripts/check-map-history-browser.mjs` and the example’s `node examples/checkout/subject/check.mjs` passed.

## Keeping receipt retrieval direct

Tested the working changes on top of `be063bd169d3ffb96548a35363c20d622f1264f3` with Node 24.18.1 on Windows. Cthru itself supplied the structural evidence. The host coding agent supplied the receipt-behaviour assessment without a model key.

| Action | Observed result |
|---|---|
| Type and navigate | In Chrome, entered **keep receipt retrieval direct**, switched from Proposed to Current, returned to Proposed, and opened the architecture map. Returning to Design restored the exact text. |
| Inspect the dependency | From the Checkout → Storage bundle, selected `readReceipt`. Its source link opened `checkout/checkout.js` at line 2, the direct import from Storage. The adjacent `submitOrder` import was independently selectable. |
| Save and reopen | Downloaded a portable design containing the direct receipt import and a requirement to preserve receipt behaviour. Reopened it in a fresh Chrome session and rescanned. The structural import and the source-backed assessment both verified. |
| Edit an unrelated rule | Changed the prose requirement scoped only to `check.mjs`, saved it, and verified again. The result stayed **2 of 2**. The saved verification named the import and retained the assessment’s Checkout and Storage source lines. Running `node examples/checkout/subject/check.mjs` also passed. |
| Change relevant evidence | A regression test redirected a cited helper’s alias without changing its source text. The assessment became stale. The Chrome design test also implemented the proposed Order Service in a disposable copy, preserved receipt lookup, reintroduced the forbidden order import and produced a follow-up for the order route. |
| Explore a larger map | Explore and Design used the same 14-node limit on the Cthru overview. A previously unopened function was found from the Design endpoint picker. Navigation in Chrome also restored focus, pan and zoom and opened the source of a deferred declaration. |

The read-only Shello checkout was clean at `bf1f67d462702e6178d5928a4e19798ceb494672`. A full-scope (`**`) scan with a 96 MiB budget took 35.386 seconds. It inventoried 4,157 files, parsed 2,292 and classified 1,865 as unsupported. No files were excluded or skipped. Of 17,647 references, 13,044 resolved internally and 4,480 were external. There were 28 unresolved internal references, 11 with incomplete compiler context and 84 computed references. The opening browser response was 11,052,683 bytes decoded and 1,463,388 bytes compressed. A scoped 30-area Design catalog measured 7,013,383 bytes decoded versus 31,725,944 bytes for the complete catalog. No Shello application or test ran.

The Windows run of `npm test` recorded 331 passes, zero failures and one skipped symbolic-link test. Type checking, the production build and both Chrome walkthroughs passed. The package dry run produced a 491 kB tarball manifest for Cthru 0.3.0.

Reproduce locally with `npm test`, `npm run typecheck`, `npm run build`, `node scripts/check-map-history-browser.mjs` and `node scripts/check-design-browser.mjs --keep`. The last command prints the location of the downloaded design. To try the interaction yourself, open the [Checkout walkthrough](docs/design-workflow.md).

## Reading and changing Checkout dependencies

Tested on Windows with Node 24.18.1, based on `bc8be793b5e9c153b309614952994571cfc30e7d`. The acceptance subject was the public Checkout example. Every implementation and drift edit took place in a disposable copy.

| Check | Observed result |
|---|---|
| Explore in Chrome | The Checkout → Storage connection named `submitOrder` and `readReceipt`. Its Static analysis list contained the two imports at lines 1 and 2. The separate related list showed the test script importing Checkout. |
| Follow a workflow | Chrome followed a cited call from the example check to Checkout and then to Storage. Opening the second step showed `return submitOrder(order)`. At Storage the trace reported that the available evidence ended. |
| Design and implement | The browser selected only the order import, saved a draft, restarted the service and browser, reopened the draft, added the service-to-storage route and saved an independent alternative. After implementation, the browser rescan verified both requested routes. The behavioural check passed. |
| Drift and follow-up | Restoring only the direct order import left receipt lookup working. After a verification checkpoint, Chrome flagged the order route as regressed and produced a follow-up prompt naming `submitOrder`. |
| Independent CLI check | The public completed design additionally requires direct receipt lookup. It began with 1/5 requirements satisfied. Implementing the design and attaching two current source-backed assessments brought it to 5/5. Restoring the direct import produced 2/5, one regressed requirement and two assessments needing fresh evidence. |
| Repository identity | Tests covered a real Git worktree, a nested analysis subject and unrelated projects with the same package layout. Chrome exercised both declining and confirming the match for an older portable design. A changed or ambiguous API operation stays open for review. |
| Scanner and map | Scanner v11 retained peer and development declarations for the same package, including an absent workspace target. Regression tests covered separate unresolved relative paths, shared external importers, one internal reference counted once, and the main-areas filter yielding to rule scope. |

Run `npm test`, `npm run typecheck`, `npm run build`, `npm run test:browser-design` and `npm run test:browser-navigation`. The browser test exercises the production UI, a file download and upload, a real rescan, and the example's executable receipt checks. The [Checkout walkthrough](docs/design-workflow.md) explains how to try it interactively.

The final run had 316 passing tests and zero failures. One symbolic-link test was skipped on Windows because creating links can require elevated privileges. Type checking, the production build, the Chrome design walkthrough and the Chrome navigation check all passed.

## Portable architecture designs

Tested the working changes based on `20697203783817378eb5fc391b684b3cc773668d` on Windows with Node 24.18.1. Two disposable copies of the Checkout example exercised the host-agent workflow. All source changes used to test drift were confined to those copies.

| Check | Observed result |
|---|---|
| Browser to file | Real Chrome opened Checkout, added Order Service, selected just `submitOrder` from two parallel imports and redirected it. Moving a node changed layout alone. Undo and redo restored the selected change. Separate source- and target-endpoint drags preserved their individual selections. |
| Restart and continuation | The browser downloaded an unfinished design, closed the editor, restarted both Chrome and the local service and imported the file. Notes, positions and the selected reference survived. Save As created a separate alternative with the service-to-storage route. Reopening the first file preserved its earlier state. |
| Agent using the actual browser download | An independent coding agent consumed the alternative without a model API key. It changed the one Checkout import, added a service module and kept `readReceipt` direct. `node check.mjs` checked receipt absence, order submission, receipt lookup and the missing-ID error. The two affected modules also passed `node --check`. Two structural requirements and two current source-backed assessments satisfied all four requirements in this design. |
| Regression after implementation | Restoring the direct order import made that redirect outstanding on rescan. The service-to-storage requirement still matched. Two assessments required fresh evidence. The fixture’s behavioural check still passed, and the follow-up prompt identified the architectural regression. The original downloaded proposal had the same SHA-256 before and after implementation. |
| Published example | The public completed example additionally specifies receipt lookup as an explicit structural requirement. It verified 5/5 after implementation. Restoring the direct order path yielded 2/5, one structural regression and two requirements awaiting fresh evidence. [Report](examples/checkout/verification.json) |

The technical review found that a receipt import could inherit the removed order import’s ordinal ID. Reconciliation now uses binding and route evidence and retains parallel baseline references. The review also identified incomplete named contracts, invalid imported citations and stale Poteto evidence that could overstate progress. The browser review found overlapping drag targets and a blank gutter when fitting the canvas. Endpoint handles now sit above the connections, and zoom is anchored at the top-left corner of the scrollable area. The independent agent handoff caught a Ready design reverting to Draft on Save As. The separate file now keeps its Ready status. That handoff also showed that a passing receipt test could coexist with a regressed architectural requirement.

### Full Shello compatibility check

The authorized, clean local checkout was at `bf1f67d462702e6178d5928a4e19798ceb494672`. In a separate external workspace, `node src/cli.js scan C:/dev/shello-rewrite --budget-mib 96` scanned scope `**` in **37.104 seconds**. The observed fingerprint was `sha256:8cf3a2a0de3b44646f4bb32b86bd9d2a5dc64633774fbd11168f455efc437d4b`.

| Measurement | Result |
|---|---|
| Inventory and parsing | 4,157 files, 2,292 parsed, 1,865 unsupported, 0 excluded, 0 skipped and 61,783,338 bytes analyzed |
| Dependencies | 17,647 structural references, including 13,044 resolved internal and 4,480 external. 28 internal references were unresolved (including 2 workspace references), 11 had incomplete configuration and 84 were computed. Eight had uncertain module-load behaviour. |
| Browser | Chrome showed 30 overview nodes and drew 45 of 156 connection bundles. The browser listed the other 111. Opening one area showed 17 nodes. The observed map and design editor both loaded without a browser exception. |
| Portable design | A local design captured one selected import and independently verified its preservation against this checkout. The private design and source stayed outside Cthru. Shello’s dependencies, tests, CI and application were not run. Its working tree remained clean. |

### Repeatable checks

Run `npm test`, `npm run typecheck`, `npm run build`, `npm run test:browser-design` and `npm run test:browser-navigation`. The browser checks use an installed Chrome or Chromium. Set `CHROME_PATH` if it is outside the standard locations. The design test exercises actual upload and download; native file handling, external-write conflicts and cancelled replacements also have focused file-session tests.

The full Node test run passed 288 tests, with zero failures and one Windows symlink test skipped. Type checking and the production build passed. The existing Chrome navigation regression also passed, including restoring focus, selection, pan and zoom through browser history.

The scanner supports JavaScript and TypeScript. Imported behavioural outcomes retain their execution scope. A changed snapshot can require reassessing an unchanged semantic claim. A bare checkout without a portable repository identifier may require the original baseline or manual identity review. [Walkthrough and examples](docs/design-workflow.md)

## Responsibilities and evidence for each side of a contract

Tested on Windows with Node 24.18.1 using the uncommitted changes based on `995e9fc933db8a4b9ee2b62d066cb1b866ab2956`. The read-only acceptance subject was a clean, full Shello checkout at `bf1f67d462702e6178d5928a4e19798ceb494672`. Its source and saved map stayed outside Cthru. The existing coding agent supplied the analysis without a model API key.

| Check | Observed result |
|---|---|
| Whole-checkout scan | `cthru scan <checkout> --budget-mib 96` used scope `**` and took 16.587 seconds for the initial scan. Of 4,157 inventoried files, 2,292 were parsed, 1,865 were unsupported, and zero were excluded or skipped. |
| Dependency coverage | 13,044 internal references resolved and 4,480 were external. There were 28 unresolved internal references (including two workspace references), 11 references with incomplete configuration, and 84 computed references. Eight module loads had uncertain runtime status. |
| Selective enrichment | The agent saved one feature group, eight responsibilities and five distinct hops for a private-book list request. The two applications, feature and five boundary functions received explanations. Scoped CLI queries paged through all eight roles and all five relationships after restarting the viewer. |
| Real Chrome walkthrough | The feature opened with 14 graph nodes. An HTTP edge opened its contract. The proxy-to-API record displayed two client citations and five provider citations. A citation opened the expected snapshot lines. Following the provider endpoint opened its responsibility. The Codebase and Static analysis lenses showed the corresponding role and relationship. |
| Open evidence | The persistence hop showed evidence for the querying code. Its provider side stayed open after Refresh. The browser prepared a scoped agent request for the same workspace and port. No Shello runtime, database or tests were executed. |

At a 390-pixel viewport, selecting an unexplained file showed its extracted structure and prepared an agent request with the file ID and local CLI path. A separate Chrome check of an inspector with 12 contracts opened all 12 in the scoped Static analysis list from the eight-contract preview.

`npm test` reported 247 passed, zero failed and one Windows symlink test skipped. `npm run typecheck`, `npm run build` and `npm run test:browser-navigation` passed. Regressions cover side-specific evidence validation, older saved relationships, missing providers, stale and replaced claims, overlapping feature membership, mixed graph evidence, and preservation of open investigations.

For a repeatable walkthrough, open a separate Cthru workspace, scan the local checkout, then ask the agent to trace one user action using the steps in [AGENT-GUIDE.md](AGENT-GUIDE.md). Open the feature's **Contracts**, follow a cited endpoint and review its **Responsibility**. Restart the viewer with the same workspace and check that the same record IDs and citations reopen.

## Dependency resolution, Poteto review and map navigation

Tested on Windows with Node 24.18.1 in the modified checkout based on `f9355dec323724f4794d2502ebd25f555c362d7f`. The new scanner reports `workspace-scan-v10`.

| Regression | Observed with the corrections |
|---|---|
| Runtime import beside a declaration | The runtime edge reaches `impl.js`. The boundary check reports one violation and exits 4 under `ci: all`. Erased imports can still use declarations. |
| TypeScript project references and alias fallback | An app inherits its owning project's alias. Editing the config moves the edge to the new target. A missing or ambiguous owner leaves the affected lookup incomplete. A missing wildcard replacement still permits a valid package `#imports` target. |
| Reviewed debt | Baseline-only edits identify accepted and removed finding IDs on every page. Accepting active debt under `ci: new` exits 0. Removing its approval exits 4 while the finding is active. Removing resolved debt exits 0. |
| Adoption inventory | Two CLI pages returned all 125 test paths and 101 lint scripts. The previous revision was rejected after an edit. |
| Future rule conflicts | Before the target existed, the fixture returned one advisory conflict and an example matching both selectors. Adding a matching file made the conflict applicable and changed the enforced exit code to 2. |
| Map hierarchy | File views show their direct declarations, classes show their methods, and nested feature groups keep their declared parent in either submission order. A call between methods projects to the containing classes at file level. |

In real Chrome, Back and Forward restored the selection and camera after a drill-down. An omitted external dependency opened in the inspector with its source reference. A separate Rules walkthrough showed the prospective target warning while the maintenance gate remained clear. Run `npm run test:browser-navigation` to repeat the navigation regression.

`npm test` passed 226 tests and skipped one Windows symlink test. `npm run typecheck`, `npm run build`, and `npm run test:browser-navigation` passed.

The final read-only Shello scan used the full checkout at `bf1f67d462702e6178d5928a4e19798ceb494672`, clean before and after. With scope `**` and a 96 MiB budget, the scanner took 25.554 seconds while Cthru's checks also ran. It inventoried 4,157 files, parsed 2,292 (61,783,338 bytes), classified 1,865 as unsupported, and excluded or skipped zero. Of 17,647 references, 13,044 resolved internally and 4,480 were external. The remaining 39 unresolved literals comprised 24 missing relative targets, two missing ESM extensions, two unexported subpaths and 11 with missing or incomplete importer configuration. Another 84 specifiers were computed. Eight references had uncertain runtime-load semantics. Shello's code, dependencies and CI were never executed.

## Opening map nodes and returning to a view

Tested on Windows with Node 24.18.1, on the modified checkout based on `48fd879`. In Chrome, clicking **Details** on a feature kept the surrounding map in place. Clicking the feature opened its children. After panning and zooming at both levels, the map’s **Back** restored the original selection and camera transform. Browser Forward restored the child view and its own transform.

An isolated TypeScript checkout exercised the full path from `reader.ts` to the `Reader` class and its `load` method. Enter opened the file, Space opened the class, and selecting the method displayed its input in the inspector. A separate top-level function remained on the file map. In Chrome’s 390-pixel touch emulation, tapping the file opened it and tapping **Details** on the class opened the inspector at the same map level.

`npm test` passed 211 tests with one Windows symlink test skipped. `npm run typecheck` and `npm run build` passed.

## Browser user guide and README quick start

Tested on Windows with Node 24.18.1, using the guide changes on top of `d0dbe01`. With a temporary analysis workspace, `node ./src/cli.js viewer .` opened Cthru’s own checkout and returned a working viewer address. The scan found the README walkthrough’s `extractReferences` function in `src/scanner.js`.

In Chrome, **User guide** opened from the header in both empty and populated workspaces. Its six topics had keyboard-focusable destinations. Choosing **Rules** scrolled its heading below the pinned close control. Closing the guide returned focus to its header button. On Cthru’s own map, search opened the documented function, opening and closing help preserved that selection, and **Preview scope** rendered the draft rule graph. At a 360-pixel viewport width, the guide fit without horizontal scrolling, the close button stayed reachable after a jump, and Escape returned to the **Verification** lens with the same map URL.

`npm test` passed 206 tests with one Windows symlink test skipped. `npm run typecheck` and `npm run build` passed.

## Poteto policy consistency and workspace resolution

Cthru 0.2.1 was tested on the modified checkout based on `f672fc58b4172a5652afff09c5239eb82c823b32`, on Windows with Node 24.18.1. Scanner version `workspace-scan-v9` identifies the updated resolver.

`npm test` passed 206 of 207 tests, with one Windows symlink skip and zero failures. `npm run typecheck` and `npm run build` passed. `npm audit` reported zero known advisories. After `npm pack`, a fresh offline consumer installed the 0.2.1 tarball and retrieved instructions for both a prospective and an excluded file. Its installed viewer served the HTML, JavaScript, stylesheet, icon, example rule and health endpoint over loopback HTTP.

| Case | Observed after correction |
| --- | --- |
| Legacy workspace package with a runtime entry and declarations | A NodeNext value import selected the executable entry and triggered the boundary check. An erased type import selected the declaration. Under verbatim emit the additional runtime load kept its own executable target. Node ignored a bundler-only entry, and a declaration-only runtime target remained unresolved. |
| Unbuilt packages and compiler resolution | An exact `rootDir`/`outDir` mapping associated the legacy output with source. Virtual-root and Classic sibling fixtures matched TypeScript resolution. Unknown targets under unsupported resolution stayed incomplete. |
| Governed file outside the parsing scope | The real CLI returned `incomplete`, exit 2, from both `check` and `review --since HEAD`. Both named the changed file. Rechecking with full scope found the prohibited import and returned exit 4. |
| Policy contradictions and adoption | Adding an opposing allow rule produced the same disputed rule IDs and target in the browser, check and task guidance. Enforced CI returned exit 2. Promoting a local ID into a filename owned by a different rule was rejected before emitting a patch. |
| Reviewed debt | The 2,200-finding regression captured and reloaded a compact baseline below 1 MiB. Foreign or unidentified project debt could not waive a new finding. A changed baseline caused a pinned maintenance request to return 409. Refresh rescanned and displayed the newly accepted debt. |
| Relationship-bound guidance | The expanded regression initially failed on the first refresh of an unchanged relationship. The corrected subject lookup kept its link current. Changing an additional citation used only by the relationship made both records stale, and valid resubmission restored freshness. |

**Browser and agent handoff.** An isolated, real headless Chrome session showed one accepted finding, one new finding, one resolved debt item, one uncertain debt item and one unresolved finding, matching the CLI. Selecting the new finding opened its exact import edge. A prospective source path was governed but had no extra testing guidance. An excluded test path retained the reason for exclusion. After an external rule edit, Refresh loaded the contradictory requirements in both the existing rule detail and the project maintenance panel. A two-checkout fixture verified identical team scan settings and prospective instructions, an explicit budget override, and single versus batched lookup results.

A larger Chrome fixture reached all 201 distinct new findings across two result pages and navigated back to the first page. Both the CLI and browser retained their single accepted finding and unresolved item.

**Read-only Shello check.** Shello was clean at `19449fbe2e7582d5364f452b05c15b0d1d5ab1d2`. The host-agent CLI requested review guidance by path without model credentials. Three review paths in one invocation took 21.711 seconds, including one 20.714-second scan. The earlier review measured 18.41 seconds for a single path in a separate run. Batching amortizes the scan across paths. An independent v9 scan took 20.526 seconds. With scope `**` and 96 MiB, 4,139 files were inventoried, 2,293 parsed, 1,846 unsupported, and zero excluded or skipped. There were 13,049 resolved internal references, 39 unresolved literals and 84 computed references. The corrected package-entry and compiler cases were exercised by public fixtures. Shello's scan counts stayed the same.

## Sharing Poteto rules across checkouts

The release checks used the proposed tracked changes on top of `ffa8275992c13a0c032fdec513b0309fd1778110` on Windows with Node 24.18.1. Two unrelated local edits were excluded from the test checkout. `npm test` passed 190 of 191 tests, with one Windows symlink skip and zero failures. `npm run typecheck` and `npm run build` passed. After `npm pack`, a fresh offline installation of the 0.2.0 tarball retrieved the scoped rule and served the viewer HTML, JavaScript, CSS, search icon and example rule over loopback HTTP. The public fixtures contain synthetic applications and rules.

**Agent handoff.** In an empty directory, `cthru poteto init --repo . --agent codex --agent claude` proposed a project profile and both agent instruction files. The directory stayed empty. Two Git checkouts retrieved identical implementation instructions for a prospective web file. This worked through the CLI with no model API key. The fixture preserved existing agent guidance, applied the proposed patch with Git, committed the profile, cloned it, and adopted the same stable rule ID in the second checkout. Adding a direct executable import there produced a confirmed finding in the browser and exit 4 from the headless check. A rule draft exported by the browser passed `git apply --check` while the project's on-disk YAML retained its original bytes.

**Maintenance.** A fixture accepted one existing violation into its reviewed baseline. Moving the prohibited dependency to another source file reported one new finding and one resolved finding. `cthru poteto review --repo <fixture> --since HEAD` also compared the two source trees and found one added and one removed violation. Regression checks cover unresolved dependencies, policy changes, incomplete comparisons, and projection drift. Historical comparisons are bounded to 20,000 regular files and 256 MiB of Git blobs.

**Desktop Chrome.** In the adopted fixture, **Rules → Who receives this rule?** showed different implementation and review instructions for the prospective path. An explicitly excluded test path received no instruction. The rule editor prepared a downloadable project patch. After an external rule edit, **Refresh** loaded the new instruction and reported that agent guidance needed synchronization. In the real Shello viewer, the same dialog showed a governed prospective API path, a workspace-local rule and no instruction for the review task. Shello's existing analysis reopened with seven groups, 22 roles and 12 relationships.

**Read-only Shello acceptance.** The checkout at `19449fbe2e7582d5364f452b05c15b0d1d5ab1d2` was clean before and after adoption preview. With scope `**` and a 96 MiB budget, the scan took 19.453 seconds. Cthru inventoried 4,139 files, parsed 2,293 and classified 1,846 as unsupported. Zero files were excluded or skipped. The scanner resolved 13,049 internal references and reported 39 unresolved literal references and 84 computed references. Promoting one existing workspace rule produced a patch that passed `git apply --check`. Shello adoption remains a project decision. The check ran no Shello dependencies, applications, tests or CI jobs.

## Poteto evidence for the selected function or feature

The checks ran on the modified working tree based on `7bca3b830dc8bc8230db44f9957b65c6a2229f8e`. On Node 24.18.1, `npm test` passed 170 tests, with one Windows symlink test skipped and zero failures. Both `npm run typecheck` and `npm run build` passed.

**Synthetic workflow.** A five-file JavaScript repository contained a reader, a storage module, a named Node test, guidance and a package manifest. The agent saved a direct-import boundary in the analysis workspace, linked the reader to the test assertion and recorded a disagreement between a current requirement and the implementation. Running `node --test --test-reporter=tap test/read.test.js` in this fixture returned one pass. The agent imported that individual outcome using `verification-import`.

Desktop Chrome showed all four cells for the reader. Codebase showed one governed file. Static analysis found one prohibited import. Verification showed one named test passed. Prose opened the cited guidance beside the reader's implementation and included the authority citation. Each cell opened its lens with the reader and rule still selected. Excluding the reader in an unsaved draft removed the finding. The preview gave the explicit exclusion as its reason and marked the change on the graph. Opening the finding's source inside the editor preserved the draft YAML. At a 390 × 844 emulated viewport, the cells formed two columns and the comparison stacked both excerpts without horizontal page or dialog overflow.

**Read-only Shello workflow.** The clean checkout was at `19449fbe2e7582d5364f452b05c15b0d1d5ab1d2`. Reopening with scope `**` and a 96 MiB budget scanned in 15.820 seconds. Cthru inventoried 4,139 files, parsed 2,293 and classified 1,846 as unsupported. Zero files were excluded or skipped. There were 13,049 resolved internal references, 4,480 external references, 39 unresolved literal references and 84 computed references. Eight references had uncertain runtime-load behavior.

Through bounded CLI source reads and `cthru submit`, the host agent linked the private-book list handler to its named assertion. It also linked a proposal to the persistence function, its implementation and the passage establishing the proposal's status. The browser opened the assertion and implementation citations in Verification and the paired proposal and code excerpts in Prose. After a service restart, the scoped CLI query returned the current assertion and Chrome recovered both source links. The existing successful repository CI record supplied no individual case outcome. Shello's source stayed clean and none of its applications, tests or CI jobs ran during these checks.

To repeat on another checkout, run `node src/cli.js scan "<checkout>" --budget-mib 96`, select a function, and use the [Poteto evidence instructions](AGENT-GUIDE.md) to submit its cited assertion or guidance. Compare `node src/cli.js query evidence-links --selection "<node-id>"` with the inspector after **Refresh**. Import an individual case outcome when the runner supplies one. The public suite also covers stale citations after reopening, ambiguous test names and ranges, atomic retraction and finding comparison against changed check targets.

## Browser readability review

The review started on `08aa7a0` with the Shello workspace already open. Chrome at 1440 × 900 showed a 34-node overview with overlapping labels. On the Rules page, a long evaluation status left 71 pixels for the rule title. The revised overview opened with 14 nodes and primary labels measuring 12.6 CSS pixels at the initial map scale. Selecting a feature highlighted its 20 incident connections without moving the map. The rule title had 308 pixels and the complete evaluation status appeared below it.

In Chrome, Ctrl+K opened repository search. Paging advanced from matches 1–35 to 36–70. All four Poteto lenses kept the selected feature. At a 390 × 844 mobile viewport, Map, Details and Connections shared the selected item. Returning to Map brought a selected connection endpoint into view. The investigation picker displayed file paths and line numbers and opened an individual record from the second page of a 116-member connection. The drawer, Escape, repository totals and workspace actions were exercised. The map, rules and four lenses fit a 320-pixel viewport without horizontal page overflow.

On Node 24, `npm test` passed 155 tests with one Windows symlink test skipped. `npm run typecheck` and `npm run build` passed. The browser review used emulated phone dimensions in desktop Chrome.

## Investigation queue and evidence coverage

The starting revision was `c854e78bdee47175047325c47f97cbdc5424fad4`. Use `cthru query investigations --selection <node-id> --limit 10` and `cthru viewer --selection <node-id> --view investigations` to inspect the same selection. After submitting an interpretation or importing evidence, reload the first page against the new state revision.

Synthetic fixtures distinguish locally bound functions named `require` from CommonJS module loads. Additional fixtures exercise valid UTF-8 TypeScript containing a NUL inside a literal and source that cannot safely be decoded or parsed. Imported CI results can now link to their original HTTPS execution record and identify the tested commit. The host checks that the execution and the selected checkout correspond before importing.

The read-only Shello checkout was clean at `19449fbe2e7582d5364f452b05c15b0d1d5ab1d2`. The final full `**` scan with a 96 MiB budget took 22.835 seconds. It inventoried 4,139 files, parsed 2,293 (61,803,731 bytes), classified 1,846 as unsupported, and excluded or skipped zero. Of 17,652 references, 13,049 resolved internally, 4,480 were external, 39 literals remained unresolved and 84 were computed. The previous scanner reported 471 computed references and skipped one source file. Eight references still had uncertain runtime-load behavior. The external Expo base configuration remained unavailable.

The coding agent used bounded source reads and the normal CLI to add four private feature groups across the web, worker, mobile and admin applications, ten responsibilities, two conclusions about specific imports, and five relationships. A worker file initially had two candidate package boundaries. For one boundary, source established a call and a separate constant re-export. Submitting the call and recording the re-export left one candidate for that file. An admin declaration file had two unresolved dependencies queued. Recording the conclusion for one edge left one queue item while the scanner still reported both unresolved targets.

The agent imported an existing successful test step from the Ubuntu workspace CI job for the exact clean checkout commit. Chrome displayed the tested commit, execution link and repository scope. The step record supplied no individual test counts. The subject's applications, dependencies and CI were left untouched. Reopening the viewer recovered seven groups, 22 roles, 12 relationships, one assessment and the imported execution result. The scoped agent query and browser agreed on the remaining worker contract candidate. The stale-analysis query returned zero records.

In Chrome, the repository explanation queue showed items 1–20 and 21–25. Returning to the first page restored the original first item. From the worker queue, opening evidence and inspecting an edge kept its originating file and category available on return. Refresh after a real CLI submission preserved that scope and displayed the updated result. Aggregate connections offered a choice of member records.

On Node 24.18.1, `npm test` passed 149 tests, skipped one Windows symlink test and reported zero failures. `npm run typecheck` and `npm run build` passed. The public regression fixtures and this record contain no generated private maps.

## Project review corrections against `b6327cc`

The starting checkout was `b6327ccee1f308b227f9dcc5e131eeb8619902d7` with an existing rule-test change. The checks in this section exercised the modified working tree before commit. Private subject records stayed in the local analysis workspace.

| Reproduced at review | Observed after correction |
| --- | --- |
| An implicit type use produced a false runtime violation. A verbatim inline type binding concealed a side-effect import. | Synthetic scans compared runtime-load edges with TypeScript emit. Chrome showed the erased binding and the separate runtime load. The configured boundary reported one confirmed finding for the latter. An isolated TypeScript 6.0.3 fixture also emitted the side-effect import. |
| Two private methods shared an ID, and a callable annotation appeared as the return type. | Chrome enumerated distinct `PrivateReader.#load` and `PrivateWriter.#load` identities. Chrome and the agent returned the implementation parameter, its declared type and the `number` output for the annotated function. |
| Platform resolution chose the generic implementation and a local package alias remained unresolved. | Installed TypeScript 5.9.3 supplied the reference targets for ordered module suffixes and nearest-package exact and wildcard imports. Missing, blocked and unsupported branches retained resolution reasons. |
| Crossing the file cap reused the old revision. A concurrent edit during evidence reads could publish a current role. | A fixture crossed the cap without changing the first inventoried files. The live revision changed. A controlled edit during submission rejected the update and retained the previous analysis. |
| External invalid YAML prevented repair and a failed shared-state write could leave different rules on disk. | Chrome loaded the invalid text, previewed a corrected draft, saved it, and cleared the warning. The preview had one governed file, one confirmed finding and zero additions/removals against the saved scope. Filesystem regressions exercised concurrent edits and recovery from persistence failure. |
| Feature search and foreign-checkout links lost the requested map location. Prose omitted a feature citation on a member file. | In Chrome, selecting a cross-application feature from Structural search displayed it on the Semantic canvas. After switching subjects, reopening the original checkout recovered the linked feature. Its member's Prose lens showed a Markdown citation outside the group's membership. |

The Node 22.18 minimum check passed all 14 declaration and graph tests. The dependency tree resolved and npm audit reported zero known advisories. Cthru retains its installed TypeScript 5.9.3 and exposes the subject's compiler declaration separately.

Final checks ran on Node 24.18.1 using `npm test`, `npm run typecheck`, `npm run build`, `npm ls --all` and `npm audit --json`. The suite passed 135 tests, skipped one Windows symlink test for host privileges, and reported zero failures. The targeted TypeScript check and production build passed. The agent imported the actual suite outcome into a separate Cthru self-analysis workspace with the source revision captured before the run. Chrome displayed 135 passed and one skipped in **Recorded execution results**, alongside the separate test-file inventory. After a verification-document edit and a rescan, both Chrome and the CLI marked the recorded result as belonging to an older snapshot.

### Read-only Shello acceptance

The full local `kachiuli/shello-rewrite` checkout was clean at `19449fbe2e7582d5364f452b05c15b0d1d5ab1d2`. It declared TypeScript 6.0.3. The scanner read the working tree with scope `**` and a 96 MiB budget. The measured scan took 29.703 seconds.

| Inventory | Parsed | Excluded | Unsupported | Skipped by limit | Skipped on error | Parsed bytes |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 4,139 | 2,292 | 0 | 1,846 | 0 | 1 | 61,793,613 |

One source appeared binary. The 18,038 references comprised 13,048 resolved internal references, 4,480 external references, 39 unresolved literal references and 471 computed references. The 39 consisted of 24 missing relative targets, two extensionless Node ESM references, seven missing importer contexts, four incomplete importer contexts and two unexported workspace subpaths. The external Expo base configuration was unavailable. Eight references had uncertain runtime-load behavior, a separate count from target resolution.

The source-AST comparison found the correct output for all 85 previously identified callable annotations, all three callable class fields, and unique identities for all 35,441 declarations. The agent retrieved a 321-byte window in the formerly inaccessible 1,052,374-byte file and retrieved declarations after offset 901 of 951. Chrome opened a declaration and its source in that file. Chrome's first overview response measured 2,105,477 bytes on the wire and 18,395,847 decoded bytes, down from the reviewed 65,561,855 decoded bytes. The selected declaration detail arrived separately.

The agent re-read the private-book client, web proxy, route registration, dispatch, PostgreSQL adapter, response schema and boundary guidance through bounded source requests. Chrome opened the investigated HTTP contract with eight citations. Its Static analysis and Codebase lenses found the connection and module responsibility. A browser draft preview expanded the saved 34-file boundary to 50 files and identified the 16 additions. The draft was discarded. All subject code, its dependencies and its CI stayed untouched.

An independent migration check used a `git archive` of the reviewed revision to create a real pre-upgrade workspace. Its two-file fixture imported an unchanged JavaScript value. On the corrected version the role remained current. Separate regressions required reassessment for changed callable facts and ambiguous legacy identifiers. In the Shello workspace the agent checked 34 distinct source ranges, renewed ten roles, seven relationships and the limited boundary assessment, then found zero records in `analysis --stale`. In Chrome the private-book HTTP contract remained selectable on the expanded content module alongside its child files. Its check and assessment still carried separate statuses.

Restarting the local Shello viewer preserved three groups, ten roles, seven relationships and one assessment with zero stale records. Its standalone model provider was unconfigured. Shello supplied no executed verification result during this acceptance run.

## Earlier self-analysis demonstration

The demonstration uses a local Windows checkout of Cthru, the Codex shell, and Chrome. The Codex agent reads the live scanner output and supporting source. Neither the browser nor the agent needs an OpenAI API key for this workflow.

## Follow the request

In the self-analysis workspace, choose the feature map. Expand **Repository browser** to inspect its files and the nested **Evidence and rule lenses** group. Select the API connection between **Repository browser** and **Local analysis service**. The request contract records `POST /api/source`. The browser sends a selected file ID, an inclusive line range, and the active checkout and snapshot identity. The server returns the path, range, total line count and text. The response belongs to the same interaction.

Search for `displaySource` to inspect the function that divides source into numbered rows and opens the source dialog. Its role, inputs, outputs, effects and evidence come from the submitted investigation. Open a citation to inspect the implementation. The extracted imports remain available in the structural map.

The live records belong to the analysis workspace for the checkout that was examined. The [captured analysis](examples/self-analysis.json) contains the records the agent submitted, and the [demonstration rule](examples/source-window.yaml) contains the final saved scope. A new installation starts with the structural scan. To repeat the investigation in another checkout, follow the [host-agent guide](AGENT-GUIDE.md). Use these queries against the demonstrated workspace.

```powershell
node src/cli.js analysis --query inspect-source
node src/cli.js snapshot --query displaySource
node src/cli.js rule demo-source-window
```

## Rule and refresh checks

A demonstration rule named `demo-source-window` governs source windows for the active snapshot. The CLI created the baseline in the analysis workspace. The browser editor previewed a revised scope covering five files, with one explicit exclusion, two new inclusions and one removal. The preview graph displayed partial coverage. After a browser save, the CLI returned the revised YAML and the same five subjects. Its deterministic status is **Not evaluated** because this rule has no executable check. A separate source-backed agent assessment records the manual investigation and its limits.

The isolated integration fixture changes working-tree source and externally authored YAML. It checks that old submissions fail, affected interpretations become stale after refresh, unaffected interpretations remain current, and rejected evidence leaves the previous records intact. Scanner and rule fixtures cover anonymous default exports, object-property arrow functions, search beyond the initial source window, external dependency conflicts, direct executable-import violations and type-only imports.

```powershell
npm test
npm run typecheck
npm run build
```

The production build and typecheck passed. The test suite passed 40 tests and skipped one Windows symlink fixture that requires additional privileges. Chrome displayed the five submitted groups, three roles, two relationships and one assessment after Refresh. The walkthrough exercised connection selection, nested groups, source citations, graph focus, external references, zoom and fit, all four selection-aware lenses, and the rule draft overlay. Replaying an old state revision and submitting an unknown relationship endpoint both produced errors and preserved the saved analysis.

The optional standalone model provider has transport and validation tests. The host had no API key for a live test of that provider. The no-key host-agent investigation used actual source and the local browser service.

## Correction pass against `2df3bf7`

The local checkout and remote branch matched the reviewed revision. In an isolated Cthru checkout, a group edit invalidated a role and a relationship, then Refresh incorrectly marked both current. The old service accepted a requested retraction while keeping the record. Chrome showed the first operation and a Current badge on a two-member connection that included stale evidence. Repository Neighbors cleared all seven overview nodes.

A separate fixture had 46 components, a chain of imports, and a rarely referenced component with a direct-import violation. The previous preview drew its dependency target and omitted the governed component. The previous Fit also left a 3,384-pixel-wide stage in an 865-pixel viewport. These fixtures use static source inspection only.

After correction, Chrome displayed the rarely referenced governed component alongside its context target. Widening the draft displayed 20 areas and reported 25 scoped omissions. Zoom, Fit, expanded preview and the text view were available. Repository Neighbors retained the overview, node and connection neighborhoods retained their endpoints, and a same-file call remained visible from both declarations. Two parallel connections followed different paths. The investigated aggregate displayed both the current documented contract and the stale inferred contract with separate source links.

On a real checkout, the local agent submitted source-backed records without provider credentials. A membership edit invalidated the affected records across refresh and reopening. A new interpretation restored currency, explicit retraction persisted, and a conflicting submission left the saved state intact. An isolated source edit exercised content-based invalidation.

## Workspace resolution and drill-down

Synthetic pnpm fixtures exercise inherited project configuration, conditional public exports, blocked subpaths, and mapping unbuilt outputs to inventoried source. A 520-file fixture verifies later pages of files, symbols, edges and findings, including a submitted group containing every fixture file.

A separate read-only monorepo acceptance run exercised application → directory → file → function navigation and a source-backed browser-to-database read. The browser displayed the request and response contract, function inputs and effects, and selection-sensitive Poteto views. An edited import boundary appeared on the draft graph and the agent could read the saved scope. Its private map and evidence are stored in the local analysis workspace.

## Correction pass against `744f996`

On the reviewed revision, changing only an alias target left the old interpretation current. Adding a file changed directory membership but left the package role current. A two-file context sampled 30 declarations from each file, then advertised offset 60 into a differently ordered global query. In Chrome, a directory relationship opened with zero lens context files. Repository-wide lists stopped at 80 files and 100 dependencies.

The regressions use public synthetic workspaces. They compare conditional exports with Node, redirect an unchanged import through configuration, change area membership, reopen persisted state, and follow declaration continuations. Renderer checks exercise paging beyond both former limits and ensure a relationship citation outside its endpoints does not confer rule scope.

To repeat the private acceptance workflow, run the following in Cthru. Use the actual selection IDs from your scan and keep submissions and rule drafts in the analysis workspace or a temporary directory.

```powershell
node src/cli.js scan "<local-checkout>" --budget-mib 96 --scope "**"
node src/cli.js snapshot --kind directory --query "<module-path>"
node src/cli.js context "<directory-id>"
node src/cli.js query symbols --selection "<directory-id>" --offset <nextOffset> --limit 5
node src/cli.js source "<file-id>" --start <first-line> --end <last-line>
node src/cli.js template
node src/cli.js submit "<temporary-update.json>"
node src/cli.js query roles --selection "<directory-id>"
node src/cli.js query relationships --selection "<directory-id>"
```

Open the returned viewer URL on the same host. Drill from an application to the investigated declaration, inspect the connection and its citations, and open each Poteto lens. In the rule editor, preview a widened include against the saved YAML. After saving, use `rule <id>` to compare included, excluded and finding counts. Reopen the service on the same checkout and check the IDs and freshness again.

In the read-only acceptance checkout, Chrome and the CLI both showed five relevant roles and four investigated relationships for the selected module. The selected request had 89 endpoint files, three additional cited files and seven source ranges. A later file page and declaration page were readable. Expanding one saved check produced 42 governed files, 46 exclusions and 41 additions. Previewing the saved rule after reopening produced zero additions and removals. No subject tests or applications ran. The private analysis and authored rules stayed outside the checkout.

## Correction pass against `8a4672b`

In the freshness fixture, the caller, helper and data source are cited separately. Redirecting the helper's alias changes its resolved dependency without changing those files. The caller's role and an investigated call now stay stale across refresh and reopening, including for an older endpoint-only stamp. Replacing the records with current citations clears their stale flags.

In Chrome, an import of a missing file previously produced a red violation count alongside an unresolved overall result. The corrected card shows zero confirmed violations and one unresolved finding. A second fixture file has one prohibited import and two unresolved imports. Its card shows both counts and its findings table has three rows. Refresh preserves the distinction.

The CLI fixture has 400 matching lines, including a line larger than the source page limit. Previously `source` reported line 400 and a null continuation while its text stopped inside line 3. Search returned 80 matching lines and no continuation. Following the corrected cursors reproduced all 243,811 normalized UTF-8 bytes in nine source pages and all 400 matching line numbers in five search pages. The default 40-line window also reconstructed exactly.

The export fixtures compile a NodeNext CommonJS importer and execute its emitted code under Node. Its static import loads the CommonJS branch and its dynamic import loads the ESM branch. A separate Bundler project compares TypeScript's resolution trace with esbuild's browser inputs. Both select the explicitly activated browser branch.

The Chrome overflow fixture expands a module with two files and 37 external contracts under a 34-node limit. A child remains on the canvas. Five boundary connections appear in an expandable list, where selecting a connection opens its operation, inputs, outputs and citation. In the private acceptance checkout, the whole-module request also stays on the canvas while its API module is expanded. Opening a child and returning to the module showed one copy of that request.

The read-only full-inventory scan used a 96 MiB budget and took 25.3 seconds. It inventoried 4,139 files and parsed 2,292. Of the remainder, 1,846 had unsupported formats and one contained binary content. The scan excluded zero files and reached no size limit. It resolved 12,918 internal references, identified 4,444 external references, and reported 36 unresolved literals and 471 computed references.

The host agent read the supporting source and submitted ten responsibilities and seven relationships with model enrichment unconfigured. Chrome and the scoped CLI queries agreed on five relevant responsibilities and four relationships for the selected module. The request inspector opened its actual handler citation. Refreshing and reopening preserved the state revision, the current contract, its seven citations and the applicable rule. The Verification lens identified candidate test paths and reported that execution evidence was unavailable.

On Windows, `npm test` passed 87 tests and skipped the symlink test because symlink creation was unavailable. `npm run typecheck` and `npm run build` passed.

## TypeScript scanner corrections against `543132b`

Local and remote `main` started at `543132b2fbcdef3722eadd454986d773e78a3470` with a clean tree. The baseline regressions ran against that scanner with the new fixture tests present. The corrected checks used the same HEAD with uncommitted scanner and test changes, Node 24.18.1, and TypeScript 5.9.3.

The Bundler alias fixture declares the broad wildcard first. It compares every reference to the installed TypeScript resolver.

| Reference | Cthru before | TypeScript and corrected Cthru |
| --- | --- | --- |
| `#/feature/exact` | `src/broad/feature/exact.ts` | `src/exact.ts` |
| `#/feature/tool` | `src/broad/feature/tool.ts` | `src/feature/tool.ts` |
| `#/feature/missing` | `src/broad/feature/missing.ts` | Unresolved |
| `#/fallback/tool` | `src/feature/tool.ts` | `src/feature/tool.ts` via the second replacement |

The alias fixture also checks that patterns with equal prefix lengths retain declaration order and that a wildcard cannot match overlapping prefix and suffix text. The scanner now picks one pattern first and checks only its replacement paths.

The baseline produced zero edges from the inline type fixture's `types.ts`. The corrected scanner records `import("./model.js").Model` at line 1 to `model.ts`, `typeof import("./factory.js").createModel` at line 2 to `factory.ts`, an unresolved `./missing.js` at line 3, and a package reference at line 4 that selects its `types` export to `model.ts`. All four are type-only. The unresolved edge clears the snapshot's completeness flags. A separate executable `import("./factory.js")` still resolves as a dynamic import. It is the only confirmed violation of the fixture's runtime import rule.

The dependency snapshot version advanced so a refresh replaces older results for the same source tree.

| Command | Result |
| --- | --- |
| `node --test --test-name-pattern 'indexes inline type imports' test/scanner-contract.test.js` against baseline scanner | Failed as expected with zero inline edges |
| `node --test test/scanner-path-aliases.test.js` against baseline scanner | Failed as expected on the exact alias target |
| `node --test test/scanner-path-aliases.test.js test/scanner-contract.test.js test/scanner-workspace-resolution.test.js test/scanner-conditional-exports.test.js test/scanner-condition-environment.test.js test/graph.test.js test/graph-render.test.js test/rules.test.js` | 45 passed |
| `npm test` | 89 passed, one skipped because Windows symlink creation was unavailable |
| `npm run typecheck` | Passed |
| `npm run build` | Passed |

### Shello acceptance for this pass

The full authorized `kachiuli/shello-rewrite` checkout was at `19449fbe2e7582d5364f452b05c15b0d1d5ab1d2` with a clean working tree before and after. The corrected Cthru working tree ran `node .\src\cli.js scan "<local Shello checkout>" --budget-mib 96 --scope "**"` using an isolated `CTHRU_WORKSPACE` outside both repositories and `CTHRU_PORT=4337`.

The scan took 28.7 seconds. It inventoried 4,139 files, parsed 2,292 without partial parses, excluded zero, and classified 1,846 as unsupported. One binary source file was skipped. No file hit a size limit. Of 18,036 references, 13,048 resolved internally, 4,480 were classified as external, 37 literal references remained unresolved, and 471 computed references remained unknown. The unresolved literals comprise 24 missing relative targets, two unexported workspace subpaths, and 11 references with missing or incomplete importer configuration. The missing Expo base configuration still limits mobile project coverage.

In a live Chrome smoke check, I found a file from Shello with the repository search, filtered its Static analysis lens by specifier, selected an inline type dependency, and opened the source citation at the inline import. The inspector showed the resolved TypeScript target and the type-only classification. Cthru reported model enrichment unconfigured. The graph and rule checks in the command table are automated tests. Shello's dependencies, applications, tests, and CI were outside this acceptance run.

## Scanner, selection links and rule previews

Tested the working changes on Cthru `98b0446e8a09fcd684b5dc0b339b051dc7272caa` with Node's test runner and Chrome. The alias-pattern and inline type-import regressions from the preceding pass remain in the suite.

- In Node16 and NodeNext fixtures, ESM imports of a directory previously picked its index file. They now report an unresolved reference. A CommonJS static import and a require call still resolve that index. A bare import with competing baseUrl and workspace targets now chooses the applicable baseUrl target first. Explicit JS, MJS and CJS specifiers follow the installed TypeScript resolver when matching sources coexist.
- A rule using a copied package ID now finds the same forbidden import as its package path. Unknown explicit file, package or component selectors produce a diagnostic. An invalid external YAML edit preserves the last usable definition with a stale indicator. A failed scan through a relative path restores the canonical checkout's saved map.
- In Chrome, selecting a disconnected directory showed zero visible dependencies. A two-member aggregate reopened from its browser URL. Both commands prepared for that aggregate returned source-backed context through the CLI. A CLI-generated function link reopened the declaration and its breadcrumbs.
- In the same synthetic workspace, the semantic rule preview showed 1/2 files governed and one confirmed violation. Widening the draft showed 2/2 governed, two violations and one new inclusion. Refresh displayed the agent's revised group role and kept the selection. Rescan source displayed a newly added fixture file and a new snapshot ID.
- The current CLI rejected an older live viewer with `VIEWER_MISMATCH`. Tests also exercise a service with a missing scanner version and a browser with an obsolete snapshot.

The read-only Shello acceptance checkout was clean at `19449fbe2e7582d5364f452b05c15b0d1d5ab1d2`. The saved workspace reopened with scope `**` and a 96 MiB budget. The final scan took 30.6 seconds. Of 4,139 inventoried files, 2,292 parsed, 1,846 were unsupported and one was skipped on error. Zero were excluded or skipped by budget. There were 13,046 resolved internal references, 4,480 external references, 39 unresolved literals and 471 computed references. The initial browser state was 65,561,612 bytes. With the same snapshot, Refresh transferred about 453 kB of analysis and rule state.

The host agent reread the saved private-book flow's source citations, updated three responsibilities and two relationships, and opened the module-level GET contract in Chrome. The graph, inspector and Static analysis lens showed the updated record. Its eight citations remained accessible after Refresh. The separate saved rule assessment still needs reassessment. The acceptance run used Cthru and the local checkout without invoking Shello's applications or CI.

```powershell
npm test
npm run typecheck
npm run build
node .\src\cli.js scan "<local Shello checkout>" --budget-mib 96 --scope "**"
node .\src\cli.js viewer --selection "<saved relationship ID>"
```

The full suite passed 103 tests with one Windows symlink test skipped. Type checking and the production build passed.

