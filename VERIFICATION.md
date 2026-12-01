# MVP verification

**Main subject:** the Cthru working tree at `C:\dev\Cthru`. The browser walkthrough used a real scan and a separately saved copy of the [illustrative boundary rule](examples/component-boundary.yaml). Temporary fixture repositories exercised cases that would otherwise require changing the subject.

| Workflow | Evidence |
| --- | --- |
| Open and inspect | Opened Cthru by local path in Chrome. Drilled from `src/server` to `workspace.js` and `createWorkspace`, inspected its declaration and opened the source at its recorded line. |
| Trace a connection | The connection from `workspace.js` to `src/analysis/scanner.js` identifies `scanRepository` and `readSource` as imported bindings. The scanner file exports both. |
| Preview a rule | Four server files matched the saved example. Two direct module references violated its illustrative boundary, one static import in `workspace.js` and one dynamic import in `model.js`. Excluding `workspace.js` in the draft removed that subject and its finding. The scanner target stayed outside scope. |
| Save and refresh | Saved the example as workspace YAML, reloaded it, and highlighted its scope. An HTTP integration test edited YAML on disk and refreshed. It also changed source in a temporary repository, rejected stale reads and stale saves, and verified a new snapshot revision. |
| Browse evidence | Opened all four Poteto views. Verification listed candidate test files with unknown execution status. Prose exposed repository guidance. |
| Model and cache | Mocked provider transport exercised strict structured responses, model tools, invalid evidence, refusal, and HTTP failures. A separate persistence test changed a dependency, an unrelated file, and an applicable rule. It verified cache reuse, invalidation, and preservation of the last explanation after a failed regeneration. |

**Checks:** `npm run build` builds the local assets. `npm run typecheck` checks the TypeScript map layout. `npm test` runs the scanner, rule, workspace HTTP, model, and cache tests. One symlink fixture was skipped on this Windows host because creating a symlink required additional privileges.

**Remaining limits:** live OpenAI enrichment was unverified because the server had no API key. The scanner supports the JavaScript/TypeScript family and reports unresolved relationships. Effects, consumers, API interactions, and event flows require source evidence. The supported compliance check covers direct executable import boundaries.

