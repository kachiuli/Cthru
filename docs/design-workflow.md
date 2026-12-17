# Design, implement and verify an architecture

Start in Cthru with `npm ci` and `npm run build`. You can try this walkthrough on the [Checkout example](../examples/checkout/subject). Copy that example to a temporary directory before asking an agent to change it. Keep the design files beside that directory.

1. **Explore.** Run `node src/cli.js viewer /path/to/checkout` and open the printed address. Find Checkout and Storage. Checkout imports two operations from Storage, one for submitting orders and one for reading receipts.
2. **Design.** Open **Architecture design** from the area you are exploring. Add an **Order Service** module and describe its responsibility. Give it an expected repository-relative location such as `services/order-service.js` when you know it. Leaving the location open is fine for a draft.
3. **Redirect one reference.** Select the Checkout → Storage connection. Each row has one checkbox and shows the current and proposed route. Use **View evidence** on the row to inspect the source. Filtering keeps checked rows selected until you clear them or choose **Use visible matches only**. Select only `readReceipt` and choose **Keep direct**. Enter “keep receipt retrieval direct” as the reason. For the common service-layer change, select `submitOrder` and choose **Insert module on selected route**. Preview the affected and unchanged operations, then name Order Service. Cthru records Checkout → Order Service and an undecided Order Service → Storage leg together, so one Undo removes the whole insertion. It does not guess an API or call mechanism.
4. **Save unfinished work.** Use **Save** to keep a portable `.cthru.json` file. From the welcome screen or repository overview, **Open design** imports a copy alongside the checkout you specify. To save back to the original, choose **Open** inside Design in a browser with native file access. If another editor changed the file, use **Save As** and review both versions. While you type the brief or edit a module, Cthru updates the tab’s recovery copy. After a reload, accept the recovery prompt to continue. Closing another tab leaves your copy available. **Import copy** and download also work in browsers without a native file picker. **Download requested** means your browser received the request. Check your downloads before deleting a dated entry from **Recovery copies**.
5. **Try an alternative.** Use **Save As** or **Duplicate** to give the alternative its own identity. Check that the **Keep** note still appears for direct receipt lookup on the map. Look at **Current**, **Proposed** and **Changes** to inspect both routes. Under **More**, choose **Compare with file** for a layout-independent summary of modules, architecture changes, acceptance checks, manual matches, approved dependency signatures and governance choices. This does not replace or change the active draft.
6. **Hand the file to your agent.** If you see **Export current revision**, download that revision first. Generate an implementation prompt, or attach the design to your existing agent chat and use the short instruction below. For an unfinished design, choose an investigation prompt and ask the agent to resolve the open questions first.
7. **Verify.** After implementation, **Rescan & verify** compares the working tree against each requirement. Compare each operation’s current route, proposed route and result. When both routes still exist, follow the evidence for each one. A baseline-only entry has no confirmed current source link. Resolve any identity conflicts before relying on the comparison. For example, a receipt import that still uses the local name `readReceipt` can now refer to a different Storage export. Run the behavioural tests in the checkout. Save a verification checkpoint in the design.

   Cthru treats architecture and behavior as separate evidence. A structurally correct route can still have a failing required test, and a recorded run with an explicit zero passing tests cannot certify behavior. **Required by this design** identifies a design acceptance check; **Poteto assertion linked** is an independent governance link. Current evidence appears before older history. A historical source action links to the recorded version when a GitHub Actions URL and commit are available. Otherwise check the comparison label before reading the current file.

   For more than 40 choices, use **Find a run or case** to search by test title, file ID, command or run ID. The entire run and each named case count as separate choices. **Previous** and **Next** keep your selection, including a pinned case on another page. Verification checks the full history for newer failures before sending the displayed page. A failure for the same case in the same test file can require review even when the newer run covers only that test file. A whole-run check compares the command and the governed scope. The original pass stays selected, but a conflicting result stops it counting toward completion until you review and replace the evidence.

8. **Check for drift.** Reopen that file later and verify again. A previously satisfied requirement can regress when its dependency changes. Generate a follow-up prompt to work on the outstanding items.

> Read the attached design. Use Cthru to compare it with this checkout. Implement the outstanding decisions, preserve receipt retrieval, run the relevant tests and verify the result. Ask me about any unresolved architectural choice.

The design stores repository-relative identities and the original references needed to identify a change. User-authored descriptions may include private information. Review the file before sharing it.

When choosing a dependency endpoint, search for a directory, function, or external package entry point. Use **Next** to see later matches or **Browse all endpoints** to start without a search term. To verify a preserved operation, open its source citations and check its input and output contract. If its implementation changed from a dynamic to a static import, or the same endpoint now returns a different value, review the recorded requirement.

### Worked examples

| What to open | What it shows |
|---|---|
| [Unfinished design](../examples/checkout/unfinished.cthru.json) | A service boundary and a selected import saved before the second route was decided. |
| [Completed proposal](../examples/checkout/order-service.cthru.json) | Only order submission moves. Direct receipt lookup remains a requirement. |
| [Alternative](../examples/checkout/alternative.cthru.json) | Both original paths stay direct. Compare this file with the completed proposal using `cthru design compare`. |
| [Investigation request](../examples/checkout/investigation.md) and [implementation prompt](../examples/checkout/implementation.md) | Generated instructions for the existing coding agent, including the exact selected references. |
| [Verification result](../examples/checkout/verification.json) and [follow-up prompt](../examples/checkout/follow-up.md) | A saved checkpoint from an earlier run. Current verification also asks for evidence of the design objective and stated purpose of a route. Run the Checkout walkthrough against your copy to see its current result. |

## Use the CLI without a browser

Prompts exported from a portable design spell the command as `node "<path-to-cthru>/src/cli.js" ...`. Replace the placeholder with the local Cthru checkout. This keeps the design machine-independent and works without `npm link` or a global `cthru` command.

Older designs can identify a moved checkout only by its package layout. If verification asks you to confirm it, check the saved project, source paths and intended checkout. Once confirmed, use `cthru design verify order-service.cthru.json --repo ./checkout --confirm-repository` for that comparison.

Run these commands in Cthru, substituting your design filename and checkout path. The examples use the installed `cthru` command. You can also use `node src/cli.js`.

```sh
cthru design validate order-service.cthru.json
cthru design show order-service.cthru.json
cthru design compare unfinished.cthru.json order-service.cthru.json
cthru design diff order-service.cthru.json --repo ./checkout
cthru design prompt order-service.cthru.json --purpose implementation --repo ./checkout --text
cthru design verify order-service.cthru.json --repo ./checkout --record first-check.cthru.json
cthru design prompt first-check.cthru.json --purpose follow-up --repo ./checkout --text
```

`show`, `validate` and `compare` read only the design files. `diff`, `prompt`, `attach` and `verify` scan the specified checkout. Set `CTHRU_WORKSPACE` to the viewer's workspace when its locally saved interpretations or rules are relevant. Match the design's scan settings with `--max-files 12000` for inventory, `--budget-mib 96` for parsing and repeated `--scope` options for source selection. The CLI returns JSON by default. A successful comparison may still contain outstanding requirements. Inspect `summary` and `results` for conformance.

For a local Shello checkout on Windows, run the following in Cthru and open the second command’s `viewerUrl`. The budget covers the complete source inventory at the tested revision.

```powershell
node src/cli.js scan C:/dev/shello-rewrite --budget-mib 96
node src/cli.js viewer C:/dev/shello-rewrite --view design
```

## Return an agent assessment

The agent can return a refined prompt directly in chat. To associate its work with a portable design, run `design diff` and copy the returned identity fields into a result file. This example illustrates the shape of a source-backed assessment. Replace the sample identifiers, values and source ranges with those from the actual checkout.

```json
{
  "id": "assessment:order-service-ownership",
  "kind": "assessment",
  "requirementId": "proposed:order-service",
  "outcome": "supported",
  "text": "The service accepts the checkout order and delegates persistence to the existing storage operation.",
  "designId": "design:checkout-service",
  "designRevision": 2,
  "designFingerprint": "<from design diff>",
  "snapshotRevision": "<from design diff>",
  "stateRevision": "<from design diff>",
  "createdAt": "2026-12-10T13:00:00Z",
  "evidence": [{"fileId":"file:services%2Forder-service.js","startLine":1,"endLine":5}]
}
```

Copy `stateRevision` whenever the diff returns it. An assessment must include an outcome, a requirement ID and at least one exact current file range. The requirement may be a proposed module, a change, or an explicit semantic ID such as `intent:objective`, `intent:constraints` or `intent:preserve`. Use `kind: "prompt"` and `text` for a refined implementation prompt. Save the result beside the design and run:

```sh
cthru design attach order-service.cthru.json result.json --repo ./checkout --out reviewed.cthru.json
```

Open the new file in Cthru and verify. Current assessments follow their requirement, cited files and linked rules. Editing an unrelated workspace rule preserves an assessment. Changing cited source or a linked rule requires fresh evidence. Older results without a fingerprint use their original revision checks. Reassess them with `design attach --replace` to adopt the new tracking. Use `cthru verification-import` to record a test you actually ran. A checkpoint retains the execution IDs. [Design format and reconciliation](architecture-design.md)

To try the receipt workflow, type **keep receipt retrieval direct** in Objective. Switch to Current, return to Explore, and select the Checkout → Storage import. Choose the `readReceipt` reference and open its source line. Return to Design, save, and open the file again. An explicit requirement for the `readReceipt` runtime import verifies the structural route. An assessment with citations can separately record how Checkout handles an existing or missing receipt. Edit a workspace rule scoped to `check.mjs`, then choose **Rescan & verify** to compare the results.
