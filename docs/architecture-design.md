# Architecture design documents

Cthru architecture designs are portable JSON documents with the extension `.cthru.json`. A design records the user's intent and the changes requested from an observed repository snapshot. It stores only the observed nodes and dependency references needed to explain those changes.

The normative schema is [cthru-design.schema.json](cthru-design.schema.json). Schema version 1 files are limited to 2 MiB. Cthru treats imported files as data and rejects unknown fields, unsafe object keys, absolute paths, malformed records and unsupported schema versions.

## Main records

| Field | Purpose |
|---|---|
| `baseline.repository` | The normalized Git remote when available, an opaque local checkout identifier and an optional package-layout fingerprint. The fingerprint helps identify a possible match for manual confirmation. |
| `baseline.snapshotRevision` | Source fingerprint when the design baseline was captured. |
| `baseline.nodes` | Observed modules, files or declarations referenced by the design. |
| `baseline.refs` | Individually selected imports, calls, API operations, events or data-access records. Bindings and operation names keep parallel references distinguishable. |
| `intent` | Objective, reasoning, constraints, preserved behaviour, scope, notes and open questions. |
| `modules` | User-created proposed modules. Their IDs start with `proposed:`. |
| `changes` | Added, removed, redirected or preserved dependencies and responsibility changes. |
| `layout` | Editor positions and view preferences. Moving a node changes this record only. |
| `governance` | Referenced Poteto rules and explicitly reasoned exceptions. |
| `verification` | Snapshot, satisfied requirement IDs, summary, and related execution IDs. A checkpoint retains details for up to 100 requirements with bounded citations. A fresh comparison returns all requirements. |
| `agentResults` | Prompts or assessments pinned to a design and source revision. An assessment can record `supported`, `contradicted` or `inconclusive`. |
| `bindings` | Explicit user resolutions from an older node or dependency ID to its selected current ID. |
| `referenceApprovals` | The compact dependency signature explicitly approved for a reviewed reference. The original `baseline.refs` record remains unchanged so the document keeps its history. |

The `refIds` on a change select the exact underlying observed references affected by that change. Redirect endpoints describe the new route. Omitting one endpoint preserves its original endpoint. A `null` endpoint records an unresolved decision and remains valid in a draft. Additions and redirects can specify a purpose in `description`, plus `inputs`, `outputs`, `effects` and `errors`. Verification checks these expectations against current evidence. A structural import alone establishes only the route.

Every nonempty objective appears as `intent:objective`, including designs with concrete changes. Design-wide constraints and preserved behaviour appear as `intent:constraints` and `intent:preserve`. An agent can assess these requirements using current source evidence. Open questions appear as `intent:questions` until the design is refined. Readiness warnings identify missing decisions, and drafts can be saved at any point.

## Repository reconciliation

When you open a design, Cthru checks the repository identity before comparing dependencies. A matching remote, the original local checkout, or the exact saved snapshot can establish a match. Two unrelated projects can have identical package names and paths. If the layout is the only match, verify the checkout yourself and explicitly confirm the comparison. A conflicting remote remains a mismatch.

Cthru compares imports by route, specifier and bindings, so removing a neighboring import can change its ordinal without changing its meaning. For an investigated relationship, it checks the named operation or matching description, contract and citations. A same-route candidate with insufficient evidence appears as **Requires review**. Inspect the individual candidates before binding an old reference to a current one.

Current designs preserve each binding's imported, local and re-exported names and its type-only status. Earlier version 1 files may contain only a visible binding name. An unchanged, unaliased legacy binding remains compatible when its saved source evidence agrees. If the current import is aliased, or the importing source changed so the old exported name cannot be established, Cthru keeps the reference at **Requires review** instead of treating the visible name as proof.

Choosing a current dependency in the reconciliation panel is an explicit approval. Cthru records its current signature in `referenceApprovals`, keeps the original baseline alongside it, and compares later scans with the approved signature. A later imported-name, route, type or operation change becomes a conflict or another review item; the manual choice does not permanently suppress drift detection.

Results use `matched`, `conflicting`, `missing-reference` and `requires-review` during reconciliation. Implementation verification then classifies each requested change as `implemented`, `partial`, `outstanding`, `conflicting`, `requires-review` or `unverifiable`.

A matching filename or module name alone does not establish implementation. Structural absence is conclusive only where the relevant scan scope and parser coverage are complete. Semantic responsibilities, communication details, constraints and preserved behaviour can require a source-backed coding-agent assessment. Every assessment citation must name a current inventoried file and an exact one-based line range within that file. A source citation does not establish that a behavioural test passed.

## Agent portability

A coding agent can validate and inspect a design without the browser. The design contains the architectural objective, selected references, requested endpoints, preserved behaviour, rule IDs and prior verification. Generated prompts omit layout fields. The attachment step checks the design, source and workspace revisions. New assessments also carry an `assessmentFingerprint` covering the assessed requirement, cited source and linked rules. On reopening, Cthru uses this fingerprint and checks the current citation ranges. Refined prompts and older assessments retain their revision-based checks.

The document contains repository-relative paths and compact evidence ranges. It excludes source text, credentials, absolute checkout paths and Cthru workspace paths.
