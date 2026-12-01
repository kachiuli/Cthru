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

