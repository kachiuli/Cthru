# Cthru architecture investigation request

Read the attached design as the complete architectural specification. For the commands below, use its actual filename (shown here as unfinished.cthru.json).
Design ID: design:checkout-draft
Design revision: 1
Design status: draft
Repository: cthru-checkout-example
Baseline snapshot: sha256:de9731297345f0c7fbe0acd0e1c510233166ae7d7713d943230fefc9cdd3bf2b

## Task
Investigate this design against the current repository. Resolve feasibility and open decisions with source evidence. Return recommendations associated with this design revision. Source modification requires separate user authorization.

## User intent
Objective: Route order submission through an Order Service.
Reasoning: Give checkout a boundary for submitting orders while keeping receipt retrieval simple.
Constraints:
- None recorded.
Behavior to preserve:
- None recorded.
Outstanding questions:
- Decide which storage operation the service calls.
Scope: checkout/checkout.js and its two imports from storage/storage.js
Design notes: Keep the order and receipt routes separately inspectable.

## Proposed modules
- Order Service (proposed:order-service) · suggested path services/order-service.js · responsibility: Submit checkout orders to storage using the existing submitOrder operation.

## Requested architecture changes
### change:route-orders — redirect
checkout.js → Order Service.
Route the Checkout submitOrder import through Order Service.
Relationship type: runtime-import
Selected underlying references:
- edge:checkout%2Fcheckout.js:import:..%2Fstorage%2Fstorage.js:value:0 (checkout.js → storage.js; runtime-import · specifier ../storage/storage.js · bindings submitOrder · line 1 · checkout/checkout.js → storage/storage.js)

## Current verification
Observed snapshot: sha256:de9731297345f0c7fbe0acd0e1c510233166ae7d7713d943230fefc9cdd3bf2b
Implemented: 0 of 3 (0%)
Partial: 0; outstanding: 2; conflicting: 0; requires review: 1; unable to verify automatically: 0.

- proposed:order-service: outstanding. The proposed module is not conservatively matched in the current repository.
- change:route-orders: outstanding. The redirect destination is incomplete or does not match a current module.
- intent:questions: requires-review. The design still records an outstanding architectural question.

## Governance
Current linked Poteto rules:
- None recorded.
Current rule assessments for proposed routes:
- None recorded.
Intentional exceptions:
- None recorded.

## Acceptance
Use the selected underlying reference IDs to avoid changing parallel relationships. Treat unresolved endpoints, intent requirements and questions as decisions requiring investigation. Editor layout does not authorize source changes. Source-supported contract structure does not establish runtime behavior or passing tests. A source-backed assessment must cite exact current file IDs and one-based line ranges; citations do not establish that a test passed. Apply the actual current Poteto rules reported by the checkout, including unlinked rules that govern an affected path. Cite changed files and functions, record test execution separately, rescan with Cthru, and verify this exact design revision.

Run:
cthru design diff "unfinished.cthru.json" --repo <checkout>
cthru design verify "unfinished.cthru.json" --repo <checkout>

## Request for the host coding agent

Read the attached .cthru.json design and inspect the current checkout with Cthru.
Run cthru design diff FILE --repo CHECKOUT. Investigate only the selected references, affected interfaces and applicable Poteto rules.
Return a refined implementation prompt with exact current source citations, migration steps, proposed acceptance checks and remaining decisions. Keep observed source evidence separate from any check you actually executed; a citation is not a passing test result. Wait for a separate implementation instruction before editing source.
To save the refinement, use the revision fields from the diff in a result JSON and run cthru design attach FILE RESULT.json --repo CHECKOUT --out REVIEWED.cthru.json.
Requested design design:checkout-draft, revision 1, source sha256:de9731297345f0c7fbe0acd0e1c510233166ae7d7713d943230fefc9cdd3bf2b.
