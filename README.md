# Cthru

Cthru maps a local JavaScript or TypeScript repository. Start at a directory-level architecture map, follow an import, or drill into a declaration and read its source. The first scan needs no architecture description, rule file, or model key.

## Run locally

Use Node.js 22.13 or newer and npm. Install and run these commands **in Cthru**. The final argument selects the repository to inspect.

```powershell
cd C:\dev\Cthru
npm ci
npm start -- "C:\dev\Cthru"
```

Open [the local workspace](http://127.0.0.1:4317). **Open repository** accepts a directory on the server's machine. With no argument, `npm start` reopens the last repository or scans the working directory on first use. `CTHRU_PORT` changes the listening port. The loopback server reads the subject without installing dependencies, running its code or tests, or writing analysis files into it.

## Try it on Cthru

1. In **Structure**, select `src/server`, choose **Explore files**, select `workspace.js`, and choose **Explore declarations**. Choose `createWorkspace` or find it with **Search snapshot**. Its inspector shows the documented role, parameters, declared return information, applicable rules, and a clickable source line.
2. Open **Connections** and select the `workspace.js` reference to `src/analysis/scanner.js`. Its source imports `scanRepository` and `readSource`. **Imports** at repository level groups directed references between components. The declaration of an import alone establishes no call or runtime effect.
3. In **Rules**, choose **Use example**, **Preview scope**, then **Save rule**. The bundled example deliberately flags two references to the scanner. One comes from `workspace.js` and the other from a dynamic import in `model.js`. **Show scope on map** highlights the server subjects.
4. Return to **Rules → Edit rule**. Add `src/server/workspace.js` under `scope.exclude` and preview again. Three server files remain included. One file is excluded and removed from the saved scope. The dynamic import in `model.js` still produces a finding. Close the draft to preserve the example or save to apply it.
5. Browse **Codebase**, **Static analysis**, **Verification**, and **Prose** at any depth. These Poteto views organize requirements and evidence. Test paths identify candidates for verification. Execution results remain unknown.

## Rules and persistence

Each requirement has a YAML file in `~/.cthru-workspace/<repository-id>/rules/`. The rule detail shows its full path. The UI editor and a text editor operate on that file. Use **Refresh** to read external edits. To reuse repository guidance, browse **Prose** or open compatible repository YAML and choose **Use YAML as a rule**. Saving creates a workspace copy. [Example rule](examples/component-boundary.yaml)

`scope.include` and `scope.exclude` match repository-relative globs or selectors such as `package:@org/web`. Exclusions win. `check.kind: forbid-import` checks direct executable references to selected targets, including explicit dynamic imports and re-exports. Type-only references are tracked separately. Supported checks report violations, an evaluated scope with no violation, or unresolved evidence. Other requirements show **Not evaluated**. Structural `allow-import` declarations can expose an overlapping exception or contradiction. Model-proposed group membership never rewrites a saved selector.

Set `CTHRU_WORKSPACE` to move the analysis directory outside the subject. Its `analysis.json` stores the content fingerprint, structural records, evaluations, investigation status, and cached explanations. Refresh recomputes scope and marks explanations stale when their supporting code, dependency context, applicable rules, or model changes. Source reads verify the snapshot hash. A failed scan or invalid rule edit preserves the last usable data.

## Optional model enrichment

Set these variables in the shell running Cthru, then restart the server.

```powershell
$env:OPENAI_API_KEY = "your-key"
$env:OPENAI_MODEL = "gpt-5-mini"
npm start -- "C:\dev\Cthru"
```

`OPENAI_MODEL` defaults to `gpt-5-mini`. Use a Responses API model that supports function tools and structured outputs. **Generate explanation** sends selected structural context and bounded source excerpts to OpenAI. The key stays on the server. Interpretations link to source and distinguish documented, inferred, and unclear roles. The structural workflow works without credentials. Live enrichment was unverified on the development machine.

## Coverage and verification

The TypeScript parser handles JS, JSX, TS, TSX, and modern module extensions. Other files appear in the inventory. Scan limits are 10,000 files, 2 MiB per analyzed file, and 30 MiB of parsed source. Source viewing is limited to 1 MiB per file. The scanner skips build output, dependencies, and symlinks, and restricts source access to readable text paths. Complex package exports, computed imports, and incomplete parsing can leave unresolved evidence.

```powershell
npm run build
npm run typecheck
npm test
```

The server uses Node, the browser map uses D3 curves and DOM nodes, and the model uses the OpenAI Responses API. See the [verification report](VERIFICATION.md) for the real-repository walkthrough and test limits.
