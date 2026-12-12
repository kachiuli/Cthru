# Architecture design documents

Cthru architecture designs are portable JSON documents with the extension `.cthru.json`. A design records the user's intent and the changes requested from an observed repository snapshot. It stores only the observed nodes and dependency references needed to explain those changes.

The normative schema is [cthru-design.schema.json](cthru-design.schema.json). Schema version 1 files are limited to 2 MiB. Cthru treats imported files as data and rejects unknown fields, unsafe object keys, absolute paths, malformed records and unsupported schema versions.

## Main records

| Field | Purpose |
|---|---|
| `baseline.repository` | The normalized Git remote when available, an opaque local checkout identifier and an optional package-layout fingerprint. The fingerprint helps identify a possible match for manual confirmation. |
| `baseline.snapshotRevision` | Source fingerprint when the design baseline was captured. |
| `baseline.reproducibility` | Scanner version, effective scan settings, optional Git commit and dirty state, and linked rule fingerprints used for the baseline. |
| `baseline.nodes` | Observed modules, files or declarations referenced by the design. A captured repository, package, component, directory or semantic group includes a bounded, repository-relative membership manifest, member count and membership fingerprint. The fingerprint covers the complete membership even when the visible manifest is truncated. |
| `baseline.refs` | Individually selected imports, calls, API operations, events or data-access records. Bindings and operation names keep parallel references distinguishable. |
| `intent` | Objective, reasoning, constraints, preserved behaviour, scope, notes and open questions. |
| `modules` | User-created proposed modules. Their IDs start with `proposed:`. |
| `changes` | Added, removed, redirected or preserved dependencies, responsibility changes, and explicit module retirement or combination intentions. |
| `acceptanceChecks` | Required or advisory evidence linked to a particular design requirement. `evidenceKind` says whether it proves a named behavior or only that a command succeeds. A behavior check selects a named case. |
| `lineage` | Optional parent design, parent revision and rationale for an alternative created with Save As or Duplicate. |
| `layout` | Editor positions and view preferences. Moving a node changes this record only. |
| `governance` | Referenced Poteto rules and explicitly reasoned exceptions. |
| `verification` | Snapshot, computed evidence verdict, satisfied requirement IDs, requirement-specific acceptance outcomes, reproducibility context and related execution IDs. A checkpoint retains details for up to 100 requirements with bounded citations. A fresh comparison returns all requirements. |
| `agentResults` | Prompts or assessments pinned to a design and source revision. An assessment can record `supported`, `contradicted` or `inconclusive`. |
| `bindings` | Explicit user resolutions from an older node or dependency ID to its selected current ID. |
| `referenceApprovals` | The compact dependency signature explicitly approved for a reviewed reference. The original `baseline.refs` record remains unchanged so the document keeps its history. |

Select an individual reference in Explore before entering Design to carry just that reference across. In **Dependency plan**, click an operation to select it alone. You can also check several rows. The filter keeps prior selections and shows how many are hidden. Choose **Use visible matches only** before acting to replace that selection. Edit or revert an existing decision before giving the same reference another instruction. On narrow screens use **Edit & verify** to reveal the tools and **Map** or **Details** to move to the selected item.

For a selected route, **Insert module on selected route** creates the proposed boundary, redirects only the selected references to it and records a second undecided leg to the former target in one undoable edit. Its preview names affected and preserved operations. The second leg uses an unknown relationship type until source evidence establishes its mechanism and contract.

When a proposed path has one exact current match, Design labels the boundary **Implemented in …** and highlights the planned and observed nodes together when either is selected. **Show implementation** moves to that source-backed node. Ambiguous or missing matches remain separate and require review.

The `refIds` on a change select the exact underlying observed references affected by that change. Redirect endpoints describe the new route. Omitting one endpoint preserves its original endpoint. A `null` endpoint records an unresolved decision and remains valid in a draft. Additions and redirects can specify a purpose in `description`, plus `inputs`, `outputs`, `effects` and `errors`. Verification checks these expectations against current evidence. A structural import alone establishes only the route.

## Reshaping module boundaries

The Design editor supports a small module lifecycle alongside individual dependency changes.

- **Add module** creates a proposed boundary with an expected path, responsibility and working notes.
- **Combine modules** selects two or more proposed or observed boundaries and names the boundary that should own their combined responsibility. The destination can be an existing selected module or a newly proposed module. Record the reason, behaviour to preserve and intended responsibility in the same change.
- Combination inputs must be distinct peer boundaries. Cthru blocks a new edit that selects an area together with one of its child areas because the same source and dependencies would otherwise have two owners. An older draft with this overlap still opens, keeps its affected connections visible and presents a readiness warning so the author can repair it.
- **Plan module removal** records that an observed module should stop existing as an independent boundary. Retirement is an architectural requirement. It does not instruct an agent to delete source blindly. The generated prompt asks the agent to inspect responsibilities, public interfaces, dependants and preserved behaviour before moving or removing code.
- **Delete draft module** removes a draft-only module after confirmation. References to that draft must remain valid, so the editor also updates or rejects dependent draft changes rather than leaving hidden broken IDs. A responsibility change must be reverted before its module can be deleted.

Use **Current** to confirm the observed module still exists. **Proposed** hides a retired or absorbed boundary and shows its destination. **Changes** keeps the original and intended states distinguishable. Undo and redo include lifecycle edits. Saving and reopening the design preserves the selected modules, destination, explanation and layout.

Combining modules does not silently redirect every dependency. Keep individual dependency additions, removals and redirects explicit when their routes must change. This preserves selective operations such as one API request within an aggregated connection.

Verification treats structural, semantic and executed evidence separately. Cthru can confirm whether an old boundary remains and whether the destination exists when scan coverage is complete. A current source-backed assessment can support a responsibility or broad intent. A linked execution proves only its named behavior on the recorded source. Authors can make that execution a required acceptance check for the exact architectural requirement it covers. A passing narrow check does not certify a broader objective, and Cthru reports the remaining semantic requirement separately.

Every nonempty objective appears as `intent:objective`, including designs with concrete changes. Design-wide constraints and preserved behaviour appear as `intent:constraints` and `intent:preserve`. An agent can assess these requirements using current source evidence. Open questions appear as `intent:questions` until the design is refined. Readiness warnings identify missing decisions, and drafts can be saved at any point.

The author stage records where the team is in its workflow. New edits offer `draft`, `ready` and `implementing`; these are deliberately not evidence verdicts. Earlier schema-version 1 files that saved `partial` or `verified` remain valid and display that value as a **legacy saved stage** until the author chooses a current stage. A saved stage can never turn an outstanding requirement, stale check or failing execution green. Cthru computes the separate evidence verdict from current architecture, rules and required acceptance evidence. Required acceptance checks contribute to the verdict; advisory checks remain visible without blocking it. A named case proves only the recorded case outcome on its recorded source snapshot.

**Acceptance checks** link one recorded execution—or one named case inside it—to one exact module, change or intent requirement. Cthru stores a `requirementFingerprint` with the link. Editing that requirement makes the old evidence require review, while editing an unrelated note or requirement leaves the link current. Version 1 files created before this field was introduced still open safely, but their older links must be relinked before they count as current evidence. The browser shows the linked requirement, whether the check is required or advisory, and why the evidence is current, stale, absent or failing. Empty arrays mean no checks.

New checks also record `evidenceKind`. Choose `behavior` when the requirement describes an outcome and link one named case. Choose `command` only when success of that exact command is the requirement. A passing lint, build, or unrelated suite cannot certify a behavioral requirement. When a newer matching case fails, follow-up instructions use that failure’s command, summary, expected result, observed result and assertion instead of directing the agent back to an older pass.

Structural progress and required behavior evidence are reported separately. A matching route can therefore be structurally complete while the overall evidence verdict remains conflicting because its required test failed. Follow-up prompts retain that requirement and its route context until the required check passes, so an agent can repair behavior without undoing the architecture. Advisory checks remain visible without becoming a completion gate.

When you record a verification checkpoint, Cthru saves the computed verdict and bounded requirement results separately from the editable author stage. It also records the scanner version, effective scan budget and scope, Git commit and dirty state when available, and Poteto rule fingerprints. The browser exposes this under **Saved verification context**, making it possible to understand what a later comparison is actually comparing.

A linked rule may include `governance.ruleSubjects`, keyed by rule ID. The editor stores the original governed file IDs for links of up to 5,000 subjects and shows which files entered or left that scope. Older links and larger scopes retain a fingerprint and may need a manual scope comparison. Review the change in the Poteto panel and explicitly accept the updated link. Saving another edit leaves the original fingerprint in place.

Rule fingerprints cover the rule definition, reviewed authority records and the concrete included and excluded file membership. A new file entering a saved rule scope therefore invalidates linked verification even when the prose did not change. File-content edits that leave the rule and resolved membership unchanged do not change this governance fingerprint by themselves.

Save As and Duplicate record the original design ID and revision in `lineage`. The alternative keeps an optional rationale and displays its parent in the design brief. This is ordinary provenance, not a merge or branching system; each `.cthru.json` remains independent.

Module lifecycle intentions use two additive change records. `retire-module` identifies an observed module that should stop existing as an independent boundary. `combine-modules` records at least two observed or proposed input IDs and a destination ID; the destination can be an existing survivor or a distinct proposed module. Absorbed proposed definitions remain in `modules` so undo, history and generated prompts retain their responsibilities and notes, but they are no longer counted as independent implementation requirements. An unfinished combination can still be saved as a draft and appears in readiness warnings.

When a combination creates its destination, the change records its ID in `generatedTargetId`. Replacing an unused destination removes it from the proposal unless you choose **Keep it as a separate proposed module**. A destination used by another change, child, acceptance check, assessment, verification record or binding stays in the design. Older files without creation information retain their proposed modules.

Cthru never treats “missing from the map” as proof of retirement when scan coverage is incomplete. Retracting an agent-created semantic group is not physical retirement either, so that case requires a current source-backed assessment. A proposed-only module is deleted from the draft rather than recorded as retired. A combination is structurally plausible only when the destination is matched and absorbed boundaries are gone; responsibility and behavior transfer still require a current source-backed assessment. If another planned connection still names an absorbed module, verification leaves it outstanding and asks the author to refine it to the combined destination. Hand-edited documents that retire and absorb the same module, retire a combination destination, reuse one input in competing combinations or duplicate a combination input are rejected rather than silently choosing one instruction.

## Repository reconciliation

When you open a design, Cthru checks the repository identity before comparing dependencies. A matching remote, the original local checkout, or the exact saved snapshot can establish a match. Two unrelated projects can have identical package names and paths. If the layout is the only match, verify the checkout yourself and explicitly confirm the comparison. A conflicting remote remains a mismatch.

Cthru compares imports by route, specifier and bindings, so removing a neighboring import can change its ordinal without changing its meaning. For an investigated relationship, it checks the named operation or matching description, contract and citations. A same-route candidate with insufficient evidence appears as **Requires review**. Inspect the individual candidates before binding an old reference to a current one.

Current designs preserve each binding's imported, local and re-exported names and its type-only status. Earlier version 1 files may contain only a visible binding name. An unchanged, unaliased legacy binding remains compatible when its saved source evidence agrees. If the current import is aliased, or the importing source changed so the old exported name cannot be established, Cthru keeps the reference at **Requires review** instead of treating the visible name as proof.

Choosing a current dependency in the reconciliation panel is an explicit approval. Cthru records its current signature in `referenceApprovals`, keeps the original baseline alongside it, and compares later scans with the approved signature. A later imported-name, route, type or operation change becomes a conflict or another review item; the manual choice does not permanently suppress drift detection.

Results use `matched`, `conflicting`, `missing-reference` and `requires-review` during reconciliation. Implementation verification then classifies each requested change as `implemented`, `partial`, `outstanding`, `conflicting`, `requires-review` or `unverifiable`.

A matching filename or module name alone does not establish implementation. Structural absence is conclusive only where the relevant scan scope and parser coverage are complete. Semantic responsibilities, communication details, constraints and preserved behaviour can require a source-backed coding-agent assessment. Every assessment citation must name a current inventoried file and an exact one-based line range within that file. A source citation does not establish that a behavioural test passed.

One observed path cannot silently satisfy multiple active proposed modules. If two proposed modules claim the same path, both remain at **Requires review** until the author resolves their ownership. This keeps implementation progress from double-counting one observed boundary.

## Agent portability

**Rescan & verify** brings the result into view with outstanding requirements first. A structural checkpoint records a route match when no required behavior check is linked. To check behavior, link the relevant test case and its recorded run. When work remains, choose **Generate follow-up prompt** in the report to include unresolved decisions and failed checks.

A coding agent can validate and inspect a design without the browser. The design contains the architectural objective, selected references, requested endpoints, preserved behaviour, rule IDs and prior verification. Generated prompts omit layout fields. The attachment step checks the design, source and workspace revisions. New assessments also carry an `assessmentFingerprint` covering the assessed requirement, cited source and linked rules. On reopening, Cthru uses this fingerprint and checks the current citation ranges. Refined prompts and older assessments retain their revision-based checks.

Implementation prompts name an attached `.cthru.json` file only after the design has been saved or exported under that filename. A prompt generated from unsaved browser state says to export the current revision first, so a coding agent is not sent looking for a document that does not yet exist.

The document contains repository-relative paths and compact evidence ranges. It excludes source text, credentials, absolute checkout paths and Cthru workspace paths.
