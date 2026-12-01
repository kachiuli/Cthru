# Cthru

Cthru gives you a browser map of a local JavaScript or TypeScript repository. Your existing coding agent investigates the code and adds feature boundaries, function responsibilities, and communication contracts. The scanner and the host-agent workflow require no model credentials.

## Install and open

Use Node.js 22.13 or newer. Run these commands **in the Cthru checkout**.

```powershell
npm ci
npm run build
node .\src\cli.js viewer "C:\path\to\subject"
```

`viewer` starts or locates the local server and prints JSON with `viewerUrl`. Open that URL in a browser **on the machine running Cthru**. For a remote coding environment, use an authorized port forward or run Cthru and the subject checkout on your own machine. The browser reads shared workspace state. Chat initiates the agent investigation.

For a foreground server you can stop with Ctrl+C, use `npm start -- "C:\path\to\subject"`. The default port is 4317; `CTHRU_PORT` selects another. The browser and CLI share one active subject per service. Use **Open repository** or `scan` to switch.

## Ask your coding agent

Codex with shell access is supported. Give it the path to the installed `src/cli.js`. Optionally run `npm link` in the Cthru checkout to expose the `cthru` command on PATH. The CLI’s `help` output points to its [host-agent guide](AGENT-GUIDE.md).

> Use Cthru to map this repository. Trace one frontend request to its backend handler, explain the inputs and result, and submit the evidence to the map. After our next batch of edits, refresh it and update affected explanations.

The agent scans the working tree, selects a few nodes, reads bounded source context, and submits versioned JSON. Cthru validates the update and persists it beside the structural snapshot. The browser’s **Refresh** loads the result. Submissions include uncommitted content identity and a separate state revision so competing edits can be detected. The host agent can delegate bounded investigations and submit a combined update.

## Explore the map

Follow directed references at the overview and expand a group or file to inspect its members. Switch between extracted structure and agent-defined features. Select a connection to see its direction, supporting records, contract, and source. The inspector labels extracted facts, interpreted responsibilities, and stale evidence. Magnification and expansion have separate controls.

The scanner extracts imports and re-exports, including explicit type-only references. The agent can add calls, HTTP requests, events, and data access with evidence from the relevant source. An HTTP response is an output of the request contract.

The four **Poteto** lenses follow the selection. **Codebase** shows structure, **Static analysis** shows references and check results, **Verification** shows relevant test candidates and evidence, and **Prose** shows guidance and requirements. The repository-wide option restores the full inventory. Agent assessments carry their reasoning and uncertainty. Discovered tests have unknown execution status.

## Rules and storage

Open **Rules** to preview YAML changes visually and save them. An included file is a rule subject. Exclusions remove subjects. The graph marks scope changes, structural findings, and dependency context, with coverage counts for partially governed groups. The direct-import check evaluates configured targets. Type-only imports are excluded from executable checks. Broader requirements can carry separate agent assessments. [Illustrative rule](examples/component-boundary.yaml)

Authored YAML lives in `~/.cthru-workspace/<checkout-directory>/rules/`. The UI displays the exact file path. Refresh after editing it externally. Compatible repository YAML can be copied into the workspace. `analysis.json` holds structural and semantic records, source identity, evaluations, and freshness. `CTHRU_WORKSPACE` selects an alternative directory outside the subject. Inspection reads source without installing the subject’s dependencies or executing its code.

## Coverage

The scanner covers JS, JSX, TS, TSX, and modern module extensions. It inventories other files, skips symlinks, dependencies, and build output, and restricts source reads to permitted text files. Default limits are 10,000 files, 2 MiB per analyzed file, 30 MiB of parsed source, and 1 MiB per viewable file. Computed imports and unsupported resolution patterns can remain unresolved. Runtime tracing and whole-program call inference are outside this version.

The original server-side OpenAI integration remains optional for existing API clients. The normal browser and CLI workflow uses the current coding agent. Run `npm test`, `npm run typecheck`, and `npm run build` to verify the checkout. [Real-repository verification](VERIFICATION.md)
