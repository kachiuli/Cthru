# Cthru architecture implementation request

Read the attached design as the complete architectural specification. For the commands below, use its actual filename (shown here as order-service.cthru.json).
Design ID: design:checkout-service
Design revision: 2
Design status: ready
Repository: cthru-checkout-example
Baseline snapshot: sha256:de9731297345f0c7fbe0acd0e1c510233166ae7d7713d943230fefc9cdd3bf2b

## Task
Implement this architecture design in the current repository. Inspect the actual source before editing, preserve unaffected functionality, run appropriate tests, rescan, and verify every requirement against the design.

## User intent
Objective: Route order submission through an Order Service.
Reasoning: Give checkout a boundary for submitting orders while keeping receipt retrieval simple.
Constraints:
- None recorded.
Behavior to preserve:
- Receipt reads keep calling storage directly. Preserve the checkout and receipt return values and the missing-order-ID error. Execute node check.mjs.
Outstanding questions:
- None recorded.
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

### change:service-to-storage — add
Order Service → storage.js.
Order Service imports storage to submit orders.
Relationship type: runtime-import
Selected underlying references: none recorded.

### change:keep-receipts — preserve
Keep the selected references and their behavior.
Preserve the direct receipt lookup.
Selected underlying references:
- edge:checkout%2Fcheckout.js:import:..%2Fstorage%2Fstorage.js:value:1 (checkout.js → storage.js; runtime-import · specifier ../storage/storage.js · bindings readReceipt · line 2 · checkout/checkout.js → storage/storage.js)

## Current verification
Observed snapshot: sha256:de9731297345f0c7fbe0acd0e1c510233166ae7d7713d943230fefc9cdd3bf2b
Implemented: 1 of 5 (20%)
Partial: 0; outstanding: 3; conflicting: 0; requires review: 0; unable to verify automatically: 1.

- proposed:order-service: outstanding. The proposed module is not conservatively matched in the current repository.
- change:route-orders: outstanding. The redirect destination is incomplete or does not match a current module.
- change:service-to-storage: outstanding. The proposed dependency endpoints are not both matched in the current repository.
- change:keep-receipts: implemented. Every selected dependency that must remain is still present.
- intent:preserve: unverifiable. High-level preserved behavior is not established by structural matching and needs a current source-backed assessment.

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
cthru design diff "order-service.cthru.json" --repo <checkout>
cthru design verify "order-service.cthru.json" --repo <checkout>
