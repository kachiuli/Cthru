# Workspace safety

Cthru treats the mapped repository as read-only. It writes maps, interpretations, rules, and recorded verification evidence only to its analysis workspace.

## Opening and refreshing

- A design supplied while opening a checkout is validated before scanning. Cthru then reconciles it against the candidate map before publishing that map or changing the recent-project pointer.
- A checkout with a compatible package-layout anchor still requires explicit confirmation. An incompatible design is rejected. The currently open map remains active.
- An invalid `.poteto/project.yaml` stops the refresh. Cthru retains the last usable map and its reviewed scan budget and scope instead of silently falling back to broad defaults.
- A damaged `last.json` cannot prevent the server lock or an explicit **Open repository** action. Automatic reopening reports the damaged pointer and leaves saved analyses untouched.
- Snapshot publication remains atomic. Agent evidence is checked against its cited source and the final working-tree fingerprint before it can replace valid shared state.

## Bounded and concurrent reads

Source, search, context, query, verification-history, and other read-only requests no longer wait behind a long rescan. Every result is checked against its repository and snapshot pins before it is returned. Readers of rules or interpreted evidence must also carry the workspace-state revision. Unpinned agent/CLI reads retain serialized behavior, so concurrency does not turn old data into current evidence.

The browser opens the newest 20 recorded executions and reports the complete history count. If they contain more than 40 named test cases in total, the opening map retains cases that could match a Poteto assertion and defers the rest. Opening **Verification** retrieves those cases for the same snapshot and state revision. A failed or outdated response cannot replace the visible results. **Load earlier runs** retrieves revision-pinned pages without deleting or pruning older evidence. Server-side design verification still sees the complete history, including an older run explicitly pinned by an acceptance check.

## Scanner safeguards

Multi-dot project configurations such as `tsconfig.web.test.json` share the highest inventory priority with package and workspace manifests and Cthru rules. At a hard file cap these can displace source files, including every source file for a very small cap. Check the omission warning before interpreting missing edges. Generated-directory matching follows the host filesystem. Case aliases are ignored on a case-insensitive checkout, while a distinct `Dist` directory on a case-sensitive checkout remains visible.

Scanner semantics changes increment the scanner version so an older service cannot present a new map as current.

## Maintainer checks

Test fixtures can use `scripts/temporary-subject.mjs` for isolated repositories and automatic cleanup. `node scripts/typecheck.mjs` runs the configured TypeScript checks and prints the exact production modules covered. Expand those checked boundaries incrementally instead of treating a partial check as whole-project proof.
