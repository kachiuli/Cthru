# Repository diagrams

Cthru can show diagrams extracted from source and diagrams submitted by the coding agent. Both keep source evidence. Extracted records describe syntax that Cthru can establish directly. Agent records carry a `documented` or `inferred` basis and become stale when a cited source file changes.

Supported views include system, C4, component, deployment, data-flow, entity, class, sequence, activity, state and use-case diagrams. A diagram is an explanation of cited evidence. It does not turn an inferred interaction into a scanner fact or prove runtime behavior.

In the browser, choose **Diagrams**. After a coding agent submits or retracts a diagram, choose **Reload analysis**.

## Edit, save and reopen a proposal

1. Open **Diagrams** and choose a view. **Edit intended diagram** captures the diagram and its citations. If no supported diagram exists, **Start blank intended diagram** lets you sketch one.
2. Use **Existing** to see the read-only starting point. **Intended** is the editable copy. **Live diagrams** returns to current analysis, and **Resume intended** takes you back to your work.
3. Add a shape, select it to edit its label, type, fields or responsibility, then use **Add arrow** to connect it. Edit an arrow to change either endpoint, the relationship or its contract. Sequence diagrams let you set a message number. Removing a shape also removes its connected arrows after confirmation. Undo and redo work within the session.
4. Under **Goal and constraints**, name the proposal and record what should change and what must keep working. **Changes** lists the differences and locates each one. Removed elements open in Existing.
5. Use **Save intended** even for a draft. **File → Save as** creates an independent alternative. **File → Download JSON** saves a copy. Use **Open intended** to load a saved file. If your browser cannot edit files directly, save downloads a new copy. Check your downloads. **Recover diagram** can restore a local browser copy when available.
6. Use **Implementation prompt**. Check the text, attach the latest saved file and paste the request into your coding-agent chat when you want the changes made. Cthru does not send it or run code. No additional model key is needed.
7. Choose **Verify against code**. Cthru checks for changes on disk and rescans if needed. Use **Show all** to include satisfied items, open a citation to read the current code or locate the item on its diagram. **Changes** still compares the saved baseline with your edits.
8. Choose **Follow-up prompt** to send the remaining work to your agent. Editing the diagram or reloading a snapshot requires a new check. The report stays separate from the saved proposal.

### Example with Checkout

Open the Checkout sample and select the component arrow from checkout to storage. Choose **Plan this import** beside `submitOrder`. That statement and `readReceipt` now have separate arrows. Add an Order Service shape and set its repository path to `order-service`. Change the destination of `submitOrder` to Order Service. Add an import arrow named `submitOrder` from Order Service to storage. Under **Keep unchanged**, enter “Keep receipt retrieval direct.” Check that `readReceipt` still points at storage before saving. Use Architecture design for per-name edits within a single statement.

The sample is for exploration. To try implementation and drift detection, work in a disposable copy of `examples/checkout/subject`. After the agent implements the plan, verify the two order imports and the direct receipt import. Run the fixture's `node check.mjs` separately to test behavior. Reintroducing the original direct submission import should produce a conflict.

### What verification can establish

- Component, system and C4 proposals can check physical paths, import routes and Node entry points. Enter paths relative to the repository using forward slashes. Use an imported name as the arrow label for a specific binding. Choose **Plan this import** or **Plan this entry** to isolate a statement before editing a grouped connection. An edit to the entire arrow covers all its underlying references.
- Class, Prisma entity, Compose deployment, activity and state proposals compare the supported declarations or syntax in the identified source file. A matching branch in a function cannot establish what happens at runtime.
- Sequence, data-flow, use-case and agent-supplied views need an agent to investigate the cited evidence. Cthru reports uncertainty for missing evidence and incomplete checks. A matched path or import cannot certify a responsibility or a saved behavior instruction.
- **Source match** means the structural check succeeded. **Partial** means some evidence or a semantic assessment is still missing. **Outstanding** means the intended change was not found. **Conflict** includes a reintroduced original route or a lost preserved import. **Needs review** calls for investigation. Read [the agent guide](../AGENT-GUIDE.md) to run the same comparison from a terminal.

### What the file contains

The `.diagram.cthru.json` file is human-readable JSON with `format` set to `cthru-diagram` and `schemaVersion` set to 1. It carries the design ID, revision, timestamps, repository identity, snapshot and analysis revisions, name, objective and preservation instructions. The `existing` graph stores the original title, kind, basis, stale status, notes and source citations. The `intended` graph stores the desired nodes and ordered edges. Matching IDs identify the same element. Each edge has a source and target node ID. Layout is automatic.

When opening a file, Cthru compares hashed Git origins, local checkout identity and source fingerprints. Conflicting origins are rejected. A package-layout match alone needs explicit confirmation. Cross-checkout imports open as copies. Older files can still open with their original identity, but may lack the import references needed for automatic verification. A rejected file leaves the open proposal intact.

A structural shape can carry a repository-relative `path`. Baseline arrows can store `referenceCount` and up to 100 `references` with path, line, specifier, bindings and target path. The verifier identifies incomplete samples. The editor supports 200 shapes, 400 arrows and 2 MiB per document. For larger views, use **Find across pages** or the page number, narrow the area on the map or explicitly choose one page. JSON and SVG can contain private names, paths, expressions or user notes. Review them before sharing.

## How to read the views

Choose a file or area on the architecture map first, or use the entire repository. Choose a shape or arrow to read the full label, open source, or return to an indexed map item. The outline of a large diagram is split into pages. Both ends of each displayed link stay together. **Save SVG** exports the current page. Review exports before sharing because the labels can include private identifiers or code expressions.

- The **system** and **component** views group internal dependencies. Imports, child process entries and worker entries have separate arrows even when they connect the same files. Click an entry to inspect its launch site. Choose **Include tests and tools** to see colocated tests such as `cart.e2e.ts` and supporting files such as `verification/fixtures.mjs`. Drilling into a component shows files. The **C4** view approximates components with current feature groups or physical modules. Use an agent diagram for supported system context and container boundaries. Folder names alone do not establish deployable services.
- **Deployment** reads Compose service names and `depends_on` entries. For a service alias (`api: *app`) or a local YAML merge (`<<: *app`), select the arrow to see both the original declaration and where the service uses it. A service's own `depends_on`, including `{}`, takes precedence. Cyclic or excessive references are flagged for review. These declarations cannot establish running containers, hosts or traffic.
- **Entity relationship** reads Prisma models, fields, primary keys and explicit inline `@relation(fields: […], references: […])` entries within one schema. Named relations and composite keys work in either argument order. Both column lists must be present and the same length. Text inside comments and quoted defaults cannot declare a key. Other storage formats need cited agent work.
- **UML class** shows top-level classes and interfaces with explicit inheritance. The first sign on each member means public (`+`), protected (`#`) or private (`-`). For example, `- #read()` is a private JavaScript method. A `?` marks an optional member or parameter. Look for `static`, `readonly`, accessors and call signatures to see how the class or interface can be used. An **External type** marks a parent whose declaration kind cannot be established from this file. Select the parent to see the inheritance site.
- **Activity** shows one function’s local control flow. Select a scanned handler such as `on aborted handler` to see its own branches separately from the function that registered it. Loop headers distinguish keys (`for…in`), values (`for…of`) and asynchronous iteration (`for await…of`). An expanded `while (true)` or `for (;;)` has no **Done** arrow. A return or throw can still reach **End**. For a compact step, **Exit** means all supported paths leave the function. **May continue** leaves the next step possible. Select a collapsed loop to check its source for exits such as `break`. For large files, select a function on the map to go beyond the first 40.
- **State machine** distinguishes assignments from inferred returns. The file picker skips switches that only dispatch calls. Consecutive assignments form a chain. A number such as `1` and a string such as `"1"` stay separate. When the same expression appears in several switches, use the switch number to choose one.

  For a generic switch such as `event.type`, a returned value must match a case label. For a state variable, a return can also indicate a terminal state. A closed literal union can rule out unrelated values such as display labels. If the declared output union contains a value outside the closed input domain, even a shared label is insufficient to infer a transition. Explicit assignments remain visible. Cthru checks local types and direct relative type-only imports from up to four files of at most 128 KiB each. Select a transition to inspect its evidence. An uncertain return is labelled **May transition to**.

  A request shows up to 40 state diagrams. If a file exceeds that limit, select a function to focus the request. The same cap applies inside one function. These diagrams describe source code without running it.
- **Sequence** uses saved workflow order or shows a single investigated message. **Data flow** uses recorded inputs and explicit call or API outputs. A dashed return represents data, without adding a reverse import. Unverified endpoints stay out of these automatic diagrams.
- **Use case** needs evidence of actors and goals. Any view can include agent submissions. Each submission is separate from scanned facts and editable design proposals.

## Submit an inferred use-case diagram

This example uses `examples/checkout/subject/checkout/checkout.js`. Lines 4–10 define order submission and receipt retrieval. Scan the fixture and get an update document whose repository, snapshot and state revisions are current. From the Cthru checkout, you can use `node ./src/cli.js` in place of `cthru`.

```powershell
cthru scan examples/checkout/subject
cthru template > checkout-diagram.json
```

Save this valid record JSON as `checkout-records.json`.

```json
{
  "roles": [
    {
      "nodeId": "file:checkout%2Fcheckout.js",
      "title": "Checkout operations",
      "responsibility": "Submit an order and retrieve a receipt through the storage interface.",
      "basis": "inferred",
      "inputs": ["Order for checkout", "Receipt identifier"],
      "outputs": ["Submitted order result", "Stored receipt"],
      "effects": ["Order submission delegates to storage"],
      "dependencies": ["storage/storage.js"],
      "consumers": [],
      "evidence": [
        { "fileId": "file:checkout%2Fcheckout.js", "startLine": 4, "endLine": 10 }
      ]
    }
  ],
  "diagrams": [
    {
      "id": "diagram:checkout-use-cases",
      "kind": "use-case",
      "title": "Checkout use cases",
      "basis": "inferred",
      "evidence": [
        { "fileId": "file:checkout%2Fcheckout.js", "startLine": 4, "endLine": 10 }
      ],
      "nodes": [
        {
          "id": "caller",
          "label": "Checkout caller",
          "kind": "actor",
          "evidenceIndex": 0
        },
        {
          "id": "submit-order",
          "label": "Submit an order",
          "kind": "use-case",
          "detail": "Call checkout with an order.",
          "evidenceIndex": 0
        },
        {
          "id": "retrieve-receipt",
          "label": "Retrieve a receipt",
          "kind": "use-case",
          "detail": "Call receipt with its identifier.",
          "evidenceIndex": 0
        }
      ],
      "edges": [
        {
          "id": "caller-submits",
          "source": "caller",
          "target": "submit-order",
          "label": "uses",
          "evidenceIndex": 0
        },
        {
          "id": "caller-retrieves",
          "source": "caller",
          "target": "retrieve-receipt",
          "label": "uses",
          "evidenceIndex": 0
        }
      ],
      "notes": [
        "The source establishes callable operations. The caller is an inferred role."
      ]
    }
  ]
}
```

Merge the records into the current template, then submit the ready document. This preserves the repository, snapshot and state revisions created by Cthru.

```powershell
$update = Get-Content checkout-diagram.json | ConvertFrom-Json
$records = Get-Content checkout-records.json | ConvertFrom-Json
$update.roles = $records.roles
$update.diagrams = $records.diagrams
$update | ConvertTo-Json -Depth 20 | Set-Content checkout-diagram.json
cthru submit checkout-diagram.json
cthru query diagrams --query checkout
cthru analysis --kind diagram --query checkout
```

## Refresh, replace and retract

After changing cited source, refresh Cthru. The saved diagram remains available and is marked stale.

```powershell
cthru refresh
cthru query diagrams --stale
```

Read the current source, run `cthru template` again and resubmit the same diagram ID with current evidence to make a reviewed replacement current. To retract the diagram, create another current template and put its ID in `remove.diagrams`.

```json
{
  "remove": {
    "groups": [],
    "roles": [],
    "relationships": [],
    "assessments": [],
    "evidenceLinks": [],
    "diagrams": ["diagram:checkout-use-cases"]
  }
}
```

```powershell
cthru template > retract-diagram.json
$retraction = Get-Content retract-diagram.json | ConvertFrom-Json
$retraction.remove.diagrams = @('diagram:checkout-use-cases')
$retraction | ConvertTo-Json -Depth 20 | Set-Content retract-diagram.json
cthru submit retract-diagram.json
cthru query diagrams --query checkout
```

The retraction removes Cthru analysis only. It does not change the subject repository.

## Record limits

One workspace can store 20 agent diagrams. Each diagram can contain 40 nodes, 80 ordered edges, 30 source references and 20 notes within 128 KiB. A node can list 30 members. Node and edge IDs are lowercase diagram-local slugs and must be unique within the diagram. An `evidenceIndex` is zero-based and must select an entry from the diagram's `evidence` array. Sequence edges retain their submitted order.

Portable analysis export includes current diagrams. Reopening an older transfer without diagrams remains supported. Stale diagrams must be refreshed or retracted before portable export.
