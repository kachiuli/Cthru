# Verifying Cthru with its own source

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

