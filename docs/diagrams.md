# Repository diagrams

Cthru can show diagrams extracted from source and diagrams submitted by the coding agent. Both keep source evidence. Extracted records describe syntax that Cthru can establish directly. Agent records carry a `documented` or `inferred` basis and become stale when a cited source file changes.

Supported views include system, C4, component, deployment, data-flow, entity, class, sequence, activity, state and use-case diagrams. A diagram is an explanation of cited evidence. It does not turn an inferred interaction into a scanner fact or prove runtime behavior.

In the browser, choose **Diagrams**. After a coding agent submits or retracts a diagram, choose **Reload analysis**.

## How to read the views

Choose a file or area on the architecture map first, or use the entire repository. Choose a shape or arrow to read the full label, open source, or return to an indexed map item. The outline of a large diagram is split into pages. Both ends of each displayed link stay together. **Save SVG** exports the current page. Review exports before sharing because the labels can include private identifiers or code expressions.

- The **system** and **component** views group internal imports. Drilling into a component shows files. The **C4** view approximates components with current feature groups or physical modules. Use an agent diagram for supported system context and container boundaries. Folder names alone do not establish deployable services.
- **Deployment** reads Compose service names and explicit `depends_on` entries. This does not establish running containers, hosts or traffic. **Entity relationship** reads Prisma models, fields, primary keys and explicit inline `@relation(fields: […], references: […])` entries within one schema. Other storage formats need cited agent work.
- **UML class** shows top-level classes and interfaces with explicit inheritance. **Activity** shows one function's local control flow. For large files, select a function on the map to go beyond the first 40. **State machine** supports literal switch transitions. Return-based transitions are inferred. These views omit unsupported constructs and do not execute or trace code.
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
