# Review a repository change

1. Open the Checkout example with `node src/cli.js viewer examples/checkout/subject`. Search for `submitOrder` and open the declaration in Storage. **Review selection** shows the importers established by its exported name. A file-level reference shows source dependency. An investigated call has its own evidence.
2. Choose **Mark reviewed** before a batch of work. Cthru keeps one comparison point in its local analysis workspace. It advances when someone explicitly marks another scan. After a source edit, **Rescan source**, then open the review again. Scope and budget changes are reported. An unparsed file leaves its previous routes uncertain.
3. In **Follow a workflow**, choose the investigated steps you want to remember, then **Save this workflow**. Give it a name and optionally record an open question. See the saved steps and their current evidence in **Review selection** or the repository-wide review. Missing and stale steps stay visible.
4. To investigate a gap, use **Question for my coding agent**, then **Copy request** under **Investigations**. A question on a bundled connection keeps its selected members. After a rescan, ambiguous or missing members need review. Save the URL to return to a question. A negative conclusion requires a relevant unresolved record with citations. If the answer is still uncertain, use a partial answer. **Archive request** retains even an unanswered question and its evidence links. Choose **Show archived investigations** to read or restore one. To link a new question to a retired one, copy its ID and enter it under **Replace an archived investigation** when asking the new question.
5. In Design, open your portable proposal and choose **Review changes**. Each section pages independently. Inspect the route, its required test, and the overall evidence verdict. For Checkout, matching the direct receipt import establishes the route. A failed receipt assertion still needs repair. Select **Follow-up** in Design to include its case and command in the agent handoff.
6. Download a Markdown report to share with someone who has no viewer. It includes the selected area, source revision, counts, findings, human reviews, and the results. For paged reviews, choose **Export displayed pages** or **Export all rows**. The latter is capped at 5,000 rows total. Narrow the selection if the limit is reached. Turn on **Include source excerpts** only if you want a small set of excerpts in the export. Human-authored notes and local repository-relative names can also be sensitive.

A comparison follows each imported name, including an alias or a type-only member. Splitting or joining imports can show up as a file edit without changing any routes. To save disconnected or uncertain workflow steps, record the missing evidence in the open questions. Review decisions and text in progress survive changing depth and paging in the dialog. Finish or explicitly discard edits before closing.

## Use the same review from the CLI

Start the viewer first. Use `node src/cli.js` in place of `cthru` when running from the Cthru checkout.

```sh
cthru mark-reviewed
cthru review --selection 'file:checkout%2Fcheckout.js'
cthru review --member '<edge ID from the map>' --depth 2
cthru review --request '<request ID from the handoff>'
cthru review --archived
cthru review --design order-service.cthru.json
cthru review --since HEAD --markdown
cthru review --markdown > change-review.md
```

`--since` lists paths changed from a Git reference when the active checkout is the Git root. The structural dependency comparison uses the marked scan, including its uncommitted source. Each result collection has its own total and next offset. Use `--offset`, `--limit`, `--snapshot` and `--state` to page a stable report.

To answer a tracked investigation, read its source and submit the usual Cthru analysis. Then run `cthru review` again for the current version fields. Save the following action outside the subject repository and run `cthru review-save answer.json`.

```json
{
  "action": "answer",
  "id": "<request ID from the handoff>",
  "repositoryId": "<from review>",
  "snapshotRevision": "<from review>",
  "stateRevision": "<from review>",
  "outcome": "supported",
  "recordIds": ["relationship:retrieve-example-receipt"],
  "answer": "Checkout calls Storage's receipt reader directly. The linked record cites both declarations."
}
```

Use `partial` to identify remaining questions, or `no-supported-connection` with the cited unresolved record documenting what you inspected. If the workspace changed, inspect its current state before resubmitting. `cthru viewer --view review --selection ID --request REQUEST_ID` returns a link for the active local viewer.
