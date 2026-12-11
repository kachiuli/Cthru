# A small delivery plan for Cthru

This plan starts from `a0fd6ef`. The first release should answer “If I change this operation, what depends on it, what changed, and what evidence says it still works?” Use the existing Checkout example throughout. Keep the local browser and coding-agent CLI on the same workspace and use the existing no-key agent workflow.

## 1. Deliver one trustworthy change review

- From a selected operation or reference, offer **Review change**. Start with direct consumers, investigated calls, contracts, applicable rules and linked tests. Each entry says why it appears. Offer one more dependency hop on request. Preserve the selected import or operation when a graph arrow groups several.
- Combine the current design verification, Poteto findings and recorded executions in one report. Reuse that report for the browser, a JSON CLI response and a short Markdown export. Make source excerpts opt-in for sharing.
- Separate the author’s stage (such as *draft* or *ready*) from the latest verification verdict. Keep unfinished designs saveable. Where behavior needs a test, allow a requirement to name an acceptance check and link a recorded run or named case to it. Show structural evidence, agent assessments, and current test outcomes separately. A missing or failing required check stays visible.
- **Release check.** Redirect only Checkout’s order submission. The report identifies the exact changed reference, shows that receipt lookup still goes directly to Storage, and independently shows whether the receipt check ran and passed. Both CLI and browser must agree. Ship this first.

## 2. Remember what the user reviewed

- Keep one user-marked comparison baseline per local workspace. Store relative identities, file and dependency fingerprints, rule versions and scan settings. Advance it when the user chooses **Mark reviewed**. Reuse existing Git comparison support for changed paths and record the commit when available. Label changes in scan scope or incomplete coverage so an omitted dependency cannot masquerade as a removal.
- Show changed routes, newly applicable rules, and explanations that need another look in the same report. Show the before and after targets when an import resolves differently.
- Let users **Save this workflow** after exploring an investigated chain. Store its title, ordered relationship IDs, brief step descriptions and any explicit gaps. Preserve the distinction between a source-backed sequence and a reader’s suggested next step.
- Let an agent investigation carry a request ID and a link back to the selection. After refresh, show the submitted records, open questions, or an explicit “no supported connection found.” Add optional parent-design ID, revision and rationale on duplication. Record scanner version, source identity, scan settings and linked rule fingerprints with design checkpoints.
- **Release check.** Save the order and receipt workflows, close and reopen Cthru, then reintroduce the direct order import in an isolated copy. The report identifies the order regression and the evidence needing review. An unrelated rule edit preserves current receipt evidence.

## 3. Make the same workflow approachable

- Offer **Understand this repository**, **Trace a user action**, and **Review my changes** as entry actions. Use consistent terms for files, modules, connections and individual references. Give the keyboard-accessible connections list the same inspect, trace and design actions as the canvas.
- Rank exact paths and symbol names first, add kind filters, and support search within the opened source file. Offer **Copy path and line** and an opt-in editor link.
- Group coverage gaps by cause and affected area. Let the user change the existing scope and budget from that panel, with guidance appropriate to the cause.
- For an empty repository, start with a proposed boundary, one behavior to preserve and one optional Poteto rule. Reuse the design editor and Poteto adoption preview. Let the user inspect exactly what the coding agent will receive.
- **Release check.** Someone unfamiliar with the fixture can find both Storage operations, explain the difference between an import and a tested behavior, and begin a design in an empty repository using the browser.

## 4. Keep the map useful as the project grows

- In the existing rule editor, add optional allowed and forbidden examples and exact authority passages. Track the cited passage’s content and prompt for review if its meaning may have changed. Display the rule’s recipients, mechanical check and latest result together. Let a temporary exception carry a reason, owner and review date.
- Let a maintainer endorse or dispute an interpretation for the reviewed version of its evidence. Include that decision in the shareable review report and flag it when its support changes.
- Benchmark a one-file edit and a configuration change on a representative large checkout. Compare any optimization against a full scan. If parsing dominates, cache unchanged files’ extracted facts using the existing hashes and scanner version, then resolve dependencies again under the current configuration. Ship the cache only after results match full scans and timings improve enough to matter.
- **Release check.** Changing an authority passage flags the linked rule. Editing unrelated prose preserves it. A changed TypeScript alias produces the same edge and freshness results on the fast and full scan paths. The exported report opens outside the viewer and identifies its source revision.

## Delivery and verification

Start by extending the existing Checkout Chrome walkthrough to express the first release check. Deliver one milestone at a time in small commits. Prefer optional additions to existing files and readers, and cover reopening an older workspace and design. Run focused regressions during development, then the existing test, type and build checks. Extend the same walkthrough for the full baseline, impact, implementation, saved design, receipt execution and deliberate drift cycle. Use a read-only large checkout for performance measurements and disposable fixtures for mutations.
