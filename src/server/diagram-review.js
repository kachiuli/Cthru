import { structuralPlan, validateDiagramDesign } from '../design/diagram-document.js';
import { diagramCompatibility } from '../design/diagram-identity.js';
import { diagramChanges } from '../design/diagram-prompt.js';
import { verifyDiagramStructure } from '../design/diagram-structure.js';
import { diagramRepository } from './design-context.js';
import { verifyDiagramFacts } from './diagram-fact-check.js';

// Only source observations can complete a structural requirement. Free-form
// constraints remain visible even when every checkable route matches.
export async function verifyDiagram(input, state, {confirmRepository = false} = {}) {
  const doc = validateDiagramDesign(input);
  const current = await diagramRepository(state);
  const match = diagramCompatibility(doc.repository, current, confirmRepository === true);
  if (!match.compatible) throw Object.assign(new Error(match.detail + (match.confirmable
    ? ' Confirm the checkout before verifying.' : '')), {code:'DIAGRAM_REPOSITORY_MISMATCH',status:409});
  if (state.potetoProject?.retained)
    throw new Error('The last scan was retained after an error. Repair the project and rescan before checking this diagram.');

  const changes = diagramChanges(doc);
  const observations = structuralPlan(doc.existing)
    ? verifyDiagramStructure(doc,state,changes)
    : await verifyDiagramFacts(doc,state,changes);
  const byId = new Map(observations.map(row => [row.type + ':' + row.id,row]));
  const rows = changes.map(change => {
    const observation = byId.get(change.type + ':' + change.id);
    return {...change, status:observation?.status ?? 'review',
      reason:observation?.reason ?? 'The current scan does not establish this change.',
      evidence:observation?.evidence ?? []};
  });
  for (const row of observations) if (row.action === 'preserve') rows.push(row);
  const counts = {matched:0,partial:0,outstanding:0,conflicting:0,review:0};
  for (const row of rows) counts[row.status]++;
  return {
    designId:doc.id, designRevision:doc.revision, repositoryId:current.id,
    snapshotRevision:current.snapshotRevision, stateRevision:current.stateRevision,
    identity:match.detail, checkedAt:new Date().toISOString(),
    summary:{...counts, total:rows.length, requested:changes.length,
      preserved:rows.length - changes.length, remaining:rows.length - counts.matched},
    rows,
  };
}
