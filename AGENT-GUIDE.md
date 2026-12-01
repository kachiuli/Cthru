# Using Cthru from a coding agent

Use this workflow when the user asks for a repository map, a feature or function explanation, a communication trace, rule scope, or a map refresh. Codex with a local shell is a supported host. Run the commands yourself and give the user the viewer address. The browser and CLI communicate with the same local Cthru service. The host chat supplies the interpretation.

## Investigate and submit

1. Run `cthru scan <subject-path>`. If using an unlinked checkout, substitute `node <Cthru-installation>/src/cli.js` for `cthru` throughout. Verify the returned root. The viewer URL is loopback on the machine running that command. Installation and build commands belong in the **Cthru checkout**.
2. Find IDs with `cthru snapshot --kind component` or `cthru snapshot --query <name>`. Page with `--offset` and `--limit`. Get `cthru context <id>` for the selection’s files, incident edges, evidence and rules. Read specific lines with `cthru source <file-id> --start 80 --end 115`. `cthru search <literal> --file <file-id>` reports the covered range and the next line to search. Cite the raw IDs returned by Cthru.
3. For a first overview, group a few areas whose responsibilities you can explain from source. For a connection, read both ends. For example, trace a UI action through its request helper to the matching route and response. Describe the return value as a contract output. Add a call, API, event, or data-access edge when there is separate evidence for that relationship.
4. Run `cthru template`. Keep its checkout identity, snapshot fingerprint, and state revision. Fill only the record arrays you investigated. Save UTF-8 JSON in a temporary file **outside the subject**, or use stdin. Run `cthru submit <update.json>`. On success, query `cthru analysis --query <id>` and ask the user to refresh the viewer. Submissions upsert by stable record ID; empty arrays leave existing records in place.
5. After a meaningful batch of source edits, run `cthru refresh <subject-path>` and inspect the `stale` flags in `cthru analysis`. Re-read affected source before submitting replacements. On a validation error, inspect the CLI error or `cthru errors`. On a revision conflict, inspect intervening updates and obtain a fresh template. Reconcile the records before resubmitting.

## Record fields

Every citation is `{"fileId":"<inventory ID>","startLine":12,"endLine":18}` with one-based inclusive lines. Use actual ranges supported by the source. Validation establishes traceability. The interpretation and its uncertainty remain the agent's responsibility.

| Array | Fields |
| --- | --- |
| `groups` | `id` such as `group:session-storage`, `title`, `parentId` (`repository` or another group), `fileIds`, `evidence`. Child files belong to the parent; siblings have disjoint membership. |
| `roles` | `nodeId`, human-readable `title`, `responsibility`, `basis`, arrays of strings for `inputs`, `outputs`, `effects`, `dependencies` and `consumers`, plus `evidence`. |
| `relationships` | `id` such as `relationship:load-session`, `sourceId`, `targetId`, `type`, `operation`, `description`, `basis`, string arrays `inputs`, `outputs`, `effects`, `errors`, and `evidence`. |
| `assessments` | `ruleId`, `fileIds` matching the complete resolved included scope, `assessment`, `reasoning`, `uncertainty`, and `evidence`. Record limitations when evidence covers only part of the scope. |

Relationship types are `import`, `call`, `api`, `event`, and `data-access`. Use `documented`, `inferred`, or `unresolved` for the basis of an interpretation. Describe effects and callers only when the evidence supports them. Assessment values are `violation-found`, `no-violation-found`, `not-evaluated`, and `unresolved`. They describe an agent's review; a discovered test file supplies no execution result.

## Rule edits

`cthru rules` lists saved requirements. Use `cthru rule <id>` for the saved YAML, exact resolved scope, findings and assessment. For a requested edit, prepare one YAML definition, run `cthru rule-preview <draft.yaml>`, and inspect `included`, `excluded`, `added`, `removed` and `findings`. For an authorized save, use `cthru rule-save <draft.yaml> --state <preview-stateRevision>`. A saved rule is shared immediately. Use **Refresh** after manually editing workspace YAML.

Commands print JSON. A nonzero exit means the operation failed. Exit 2 indicates a usage error and exit 3 a state conflict. Run `cthru help` to discover the commands and this guide.
