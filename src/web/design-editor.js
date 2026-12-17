import { createDesignFiles } from './design-files.js';
import {
  MAX_DESIGN_BYTES,
  approveReferenceBinding,
  designReadinessIssues,
  newDesign,
  captureBaseline,
  repositoryCompatibility,
  validateSerializedDesign,
} from '../design/document.js';
import { keepKeyboardFocus } from './keyboard.js';
import { verificationCheckpoint } from '../design/checkpoint.js';
import { designGovernance, applyDesignGovernance } from './design-governance.js';
import { ancestry, esc, icon, words } from './items.js';
import { catalogIndex, designEditorModel, findInternalReferenceEdge, nodeTitle, originalRef } from './design-projection.js';
import { defaultDesignPositions, nextDesignPosition, renderDesignEdge, renderDesignNode, renderEndpointHandles } from './design-canvas.js';
import { compareDesignAlternatives, createProjectionGuard, insertModuleOnRoute } from './design-workflow-actions.js';
import { isModuleBoundary, isModuleChange, moduleChangeTitle, moduleActionFields, bindModulePicker,
  discardDraftModule, saveModulePlan } from './design-module-actions.js';
import {
  dependencyBindingLabel,
  dependencyBundleCountLabel,
  dependencyBundleCountExplanation,
  dependencyBundleLabel,
  dependencyReferenceGroups,
  dependencyReferenceLabel,
  dependencyRoute,
  dependencyTypeLabel,
} from '../dependency-description.js';
import {
  dependencyComparisonRows,
  dependencyVerificationReferenceIds,
  renderDependencyComparison,
} from './dependency-comparison.js';
import { leadingAcceptanceFailure, newerConflictingEvidence } from '../design/verification-presentation.js';
import { connectEvidenceSearch, evidencePicker, selectLinkedEvidence } from './design-evidence.js';
import { purposeNames, sourcePurpose } from '../source-purpose.js';

export { bundleDesignEdges, designEditorModel, designProjection, findInternalReferenceEdge } from './design-projection.js';

const TYPES = ['runtime-import', 'type-import', 'import', 'process', 'worker', 'stylesheet',
  'call', 'api', 'event', 'data-access', 'unknown'];
const AUTHOR_STAGES = ['draft', 'ready', 'implementing'];
const MODES = ['current', 'proposed', 'changes'];
const PARENT_KINDS = new Set(['repository', 'package', 'component', 'directory', 'group', 'proposed-module']);
const REFERENCE_PAGE_SIZE = 40;
const MAX_EXPLICIT_REFERENCE_SELECTION = 250;
// Confirmation is local to this page and this design/checkout comparison.
const confirmedComparisons = new Set();
const clone = value => structuredClone(value);
const unique = values => [...new Set(values.filter(Boolean))];
const uid = prefix => prefix + ':' + (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2));
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

/** Check the complete captured baseline plus room for the change that the form
 * will add. The returned document is deliberately discarded.
 * @param {object} design @param {object} catalog @param {string[]} refIds
 * @param {{parallel?:boolean}} [options] */
export function preflightDesignReferenceSelection(design, catalog, refIds, { parallel = false, change = {} } = {}) {
  if (!Array.isArray(refIds) || refIds.length > MAX_EXPLICIT_REFERENCE_SELECTION)
    throw new Error(`Choose a narrower group. One architectural change can select at most ${MAX_EXPLICIT_REFERENCE_SELECTION} references.`);
  const preview = structuredClone(design);
  captureBaseline(preview, catalog, refIds, { parallel });
  if (change.kind === 'insert-module') {
    const refs = refIds.map(id => originalRef(catalog, preview, id)).filter(Boolean);
    const sourceIds = unique(refs.map(ref => ref.sourceId));
    const targetIds = unique(refs.map(ref => ref.targetId));
    if (sourceIds.length !== 1 || targetIds.length !== 1 || !targetIds[0])
      throw new Error('Insert a module on references that share one established source and target.');
    const operations = unique(refs.map(ref => ref.operation).filter(Boolean));
    insertModuleOnRoute(preview, {
      module: { id: 'proposed:preflight', name: 'Pending module', responsibility: '', notes: '' },
      position: { x: 0, y: 0 }, refIds: unique(refIds), sourceId: sourceIds[0], targetId: targetIds[0],
      operation: operations.length === 1 ? operations[0] : '',
    });
  } else preview.changes.push({
    ...change,
    id: 'change:preflight',
    kind: change.kind ?? 'preserve',
    refIds: unique(refIds),
  });
  const serialized = JSON.stringify(preview);
  validateSerializedDesign(serialized);
  const encoder = new TextEncoder();
  const projectedBytes = encoder.encode(serialized).length;
  return { projectedBytes, availableBytes: MAX_DESIGN_BYTES - projectedBytes };
}

function authorStageOptions(current) {
  const legacy = AUTHOR_STAGES.includes(current) ? [] : [current];
  return [...AUTHOR_STAGES, ...legacy].map(value => '<option value="' + esc(value) + '"' +
    (value === current ? ' selected' : '') + '>' + esc(words(value) +
      (legacy.includes(value) ? ' · legacy saved stage' : '')) + '</option>').join('');
}

function authorStageLabel(status) {
  return words(status) + (AUTHOR_STAGES.includes(status) ? '' : ' (legacy saved stage)');
}

function shortestDistinctPath(node, peers) {
  const path = node.path ?? node.filePath ?? '';
  if (!path) return '';
  const segments = path.split('/');
  const peerPaths = peers
    .filter(peer => peer.id !== node.id)
    .map(peer => peer.path ?? peer.filePath)
    .filter(Boolean);
  for (let length = 1; length <= segments.length; length++) {
    const suffix = segments.slice(-length).join('/');
    if (!peerPaths.some(peerPath => peerPath === suffix || peerPath.endsWith('/' + suffix))) return suffix;
  }
  return path;
}

export function designEndpointLabel(node, nodes = []) {
  const name = node.name ?? node.path ?? node.filePath ?? node.id;
  const kind = words(node.kind === 'proposed-module' ? 'proposed module' :
    node.kind === 'symbol' ? node.symbolKind ?? node.declarationKind ?? 'declaration' : node.kind);
  const peers = nodes.filter(peer => (peer.name ?? peer.path ?? peer.filePath ?? peer.id) === name);
  const path = peers.length > 1 ? shortestDistinctPath(node, peers) : '';
  return [name, kind, path].filter(Boolean).join(' · ');
}

export function designEndpointOptions(nodes, selected = '', keep = false) {
  return (keep ? '<option value="__keep__"' + (selected === '__keep__' || !selected ? ' selected' : '') +
    '>Keep each selected endpoint</option>' : '') +
    '<option value=""' + (!selected ? ' selected' : '') + '>Undecided</option>' + nodes
    .map(node => '<option value="' + esc(node.id) + '"' + (node.id === selected ? ' selected' : '') + '>' +
      esc(designEndpointLabel(node, nodes)) + '</option>').join('');
}

export function redirectChangesRoute(item, references, sourceId, targetId) {
  const changed = (value, side) => {
    if (!value || value === '__keep__') return false;
    if (value === item?.[side + 'Id']) return false;
    if (references.length && references.every(reference => reference?.[side + 'Id'] === value)) return false;
    return true;
  };
  return changed(sourceId, 'source') || changed(targetId, 'target');
}

function field(label, name, value, rows = 2) {
  return '<label class="design-field"><span>' + esc(label) + '</span><textarea name="' + esc(name) +
    '" rows="' + rows + '">' + esc(value ?? '') + '</textarea></label>';
}

function changesList(design, catalog) {
  if (!design.changes?.length && !design.modules?.length)
    return '<p class="design-empty">No architectural differences yet.</p>';
  const combined = new Set((design.changes ?? []).filter(c=>c.kind==='combine-modules').flatMap(c=>(c.moduleIds ?? []).filter(id=>id!==c.targetId)));
  const modules = (design.modules ?? []).map(module => '<li><button type="button" data-design-select-node="' +
    esc(module.id) + '"><span class="design-change-state add">'+(combined.has(module.id)?'Input to combination':'Proposed module')+'</span><strong>' +
    esc(module.name) + '</strong><small>' + esc(module.responsibility || module.path || 'Responsibility is undecided') +
    '</small></button></li>');
  const changes = (design.changes ?? []).map(change => {
    const refs = (change.refIds ?? []).map(id => originalRef(catalog, design, id)).filter(Boolean);
    const source = change.sourceId ?? refs[0]?.sourceId;
    const target = change.targetId ?? refs[0]?.targetId;
    return '<li><button type="button" data-design-select-change="' + esc(change.id) +
      '"><span class="design-change-state ' + esc(change.kind) + '">' + esc(words(change.kind)) +
      '</span><strong>' + (isModuleChange(change) ? esc(moduleChangeTitle(change,id=>nodeTitle(catalog,id,design))) :
        esc(nodeTitle(catalog, source, design)) + ' → ' + esc(nodeTitle(catalog, target, design))) +
      '</strong><small>' + (refs.length ? dependencyBundleLabel(refs) + ' · ' + refs.length + ' selected ' + (refs.length === 1 ? 'reference' : 'references') :
        esc(change.operation || change.description || (isModuleChange(change) ? 'Proposed boundary change' : dependencyTypeLabel(change)))) + '</small></button>' +
      '<button type="button" class="icon-button" data-design-revert="' + esc(change.id) +
      '" aria-label="Revert change">' + icon('rotate-ccw', 14) + '</button></li>';
  });
  return '<ol class="design-change-list">' + [...modules, ...changes].join('') + '</ol>';
}

function sourceFileId(catalog, endpointId) {
  const node = catalogIndex(catalog).nodeById.get(endpointId);
  if (node?.kind === 'file') return node.id;
  return node?.fileId ?? (String(endpointId ?? '').startsWith('file:') ? endpointId : null);
}

function citationPath(catalog, citation) {
  const node = catalogIndex(catalog).nodeById.get(citation.fileId);
  if (node?.path || node?.filePath) return node.path ?? node.filePath;
  const encoded = String(citation.fileId ?? '').replace(/^file:/, '');
  try { return decodeURIComponent(encoded); }
  catch { return encoded.replaceAll(/%2f/gi, '/'); }
}

function sourceButton(catalog, citation, label = '') {
  const start = Number(citation.startLine) || 1;
  const end = Number(citation.endLine) || start;
  const title = label || citationPath(catalog, citation) + ':' + start + (end !== start ? '–' + end : '');
  return '<button type="button" class="source-link design-source-link" data-design-source="' +
    esc(citation.fileId) + '" data-line="' + start + '" data-end="' + end + '">' +
    icon('code-xml', 14) + '<span><strong>View evidence</strong><small>' + esc(title) + '</small></span>' +
    icon('arrow-up-right', 12) + '</button>';
}

export function designContractDetails(ref, catalog, showEvidence = true) {
  const rows = [['Purpose', ref.description], ['Inputs', ref.inputs], ['Outputs', ref.outputs],
    ['Effects', ref.effects], ['Errors', ref.errors], ['Constraints', ref.constraints], ['Preserve', ref.preserve]]
    .filter(([, value]) => value?.length)
    .map(([label, value]) => '<dt>' + label + '</dt><dd>' + esc(Array.isArray(value) ? value.join(', ') : value) + '</dd>');
  const citations = (showEvidence ? ref.evidence ?? [] : []).map(citation => '<li>' + sourceButton(catalog, citation) + '</li>');
  if (!rows.length && !citations.length && !ref.stale) return '';
  return '<details class="design-contract-detail"><summary>Contract details' +
    (ref.basis ? ' · ' + esc(words(ref.basis)) : '') + (ref.stale ? ' · Stale evidence' : '') +
    '</summary><dl>' + rows.join('') + '</dl>' + (citations.length ? '<ul>' + citations.join('') + '</ul>' : '') + '</details>';
}

function designReferenceEntries(item, catalog, design) {
  return (item.refIds ?? []).map(selectionId => ({
    selectionId,
    baselineSelection: item.state !== 'unchanged',
    ref: item.state === 'unchanged'
      ? catalogIndex(catalog).refById.get(selectionId) ?? originalRef(catalog, design, selectionId)
      : originalRef(catalog, design, selectionId),
  })).filter(item => item.ref);
}

function designReferenceGroups(item, entries) {
  return dependencyReferenceGroups(entries.map(({ ref, selectionId }) => ({
    ...ref,
    selectionId: item.state === 'unchanged' ? ref.id : selectionId,
  })));
}

export function designReferenceInspector(item, catalog, design, selectedRefIds = null, comparisonReport = null,
  referenceView = {}) {
  const refs = designReferenceEntries(item, catalog, design);
  const values = refs.map(({ ref, selectionId }) => item.state === 'unchanged' ? ref.id : selectionId);
  const selected = new Set(selectedRefIds == null ? (values.length > 5 ? [] : values) : selectedRefIds);
  const selectedCount = values.filter(id => selected.has(id)).length;
  const observedRefs = (item.observedRefIds ?? [])
    .map(id => catalogIndex(catalog).refById.get(id)).filter(Boolean);
  const observedContext = observedRefs.length
    ? '<details class="design-contract-detail"><summary>Observed route · purpose or contract still pending</summary>' +
      observedRefs.map(ref => '<div class="design-reference-context">' +
        evidenceReference(ref, catalog, design) + designContractDetails(ref, catalog) + '</div>').join('') +
      '</details>'
    : '';
  const comparisonRows = dependencyComparisonRows(refs, {
    design,
    additionalChanges: item.changes ?? [],
    titleOf: id => nodeTitle(catalog, id, design),
    verificationResults: comparisonReport?.results ?? [],
    reconciliation: comparisonReport?.reconciliation,
  });
  const searchText = row => [row.detail, row.current, row.proposed, row.reference.specifier,
    row.reference.sourcePath, row.reference.targetPath, row.operation].filter(Boolean).join(' ');
  const query = String(referenceView.query ?? '').trim().toLowerCase();
  const matchingRows = query
    ? comparisonRows.filter(row => searchText(row).toLowerCase().includes(query))
    : comparisonRows;
  const pageSize = Number(referenceView.pageSize) || REFERENCE_PAGE_SIZE;
  const pageCount = Math.max(1, Math.ceil(matchingRows.length / pageSize));
  const page = Math.max(0, Math.min(Number(referenceView.page) || 0, pageCount - 1));
  const pageStart = page * pageSize;
  const pageRows = matchingRows.slice(pageStart, pageStart + pageSize);
  const rowValue = row => item.state === 'unchanged' ? row.reference.id : row.id;
  const pageValues = new Set(pageRows.map(rowValue));
  const groups = designReferenceGroups(item, refs);
  const pageGroups = groups.map(file => ({
    ...file,
    statements: file.statements.filter(statement => statement.referenceIds.some(id => pageValues.has(id))),
  })).filter(file => file.statements.length);
  const groupControls = pageGroups.length ? '<details class="design-reference-groups"><summary>Choose a smaller file or statement group · ' +
    groups.length + ' source file' + (groups.length === 1 ? '' : 's') + '</summary>' + pageGroups.map(file =>
      '<section><strong>' + esc(file.label) + '</strong><button type="button" class="subtle-button" ' +
      'data-design-reference-group-kind="file" data-design-reference-group-key="' + esc(file.key) + '"' +
      (file.referenceIds.length > MAX_EXPLICIT_REFERENCE_SELECTION ? ' disabled title="Choose individual rows or a source statement"' : '') +
      '>Add this file · ' + file.referenceIds.length + ' editable occurrence' + (file.referenceIds.length === 1 ? '' : 's') + '</button><div>' +
      file.statements.map(statement => '<button type="button" class="subtle-button" data-design-reference-group-kind="statement" ' +
        'data-design-reference-group-file="' + esc(file.key) + '" data-design-reference-group-key="' + esc(statement.key) + '"' +
        (statement.referenceIds.length > MAX_EXPLICIT_REFERENCE_SELECTION ? ' disabled' : '') + '>Add ' + esc(statement.label) + ' · ' +
        statement.referenceIds.length + ' occurrence' + (statement.referenceIds.length === 1 ? '' : 's') + '</button>').join('') +
      '</div></section>').join('') + '</details>' : '';
  const comparison = renderDependencyComparison(pageRows, {
    caption: 'Dependency plan',
    searchText,
    evidenceHtml: ({ reference }) => '<small class="dependency-purpose">' +
      esc(purposeNames[reference.purpose ?? sourcePurpose(reference.sourcePath ?? reference.path)]) + ' source</small>' +
      evidenceReference(reference, catalog, design, true) + designContractDetails(reference, catalog, false),
    showVerification: Boolean(comparisonReport),
    actionAttributes: row => ({ 'data-plan-id': item.state === 'unchanged'
      ? row.reference.id : row.id }),
    selectionControl: row => {
      const value = item.state === 'unchanged' ? row.reference.id : row.id;
      return '<label class="dependency-choice"><input type="checkbox" name="design-ref" value="' +
        esc(value) + '"' + (selected.has(value) ? ' checked' : '') +
        '><span class="visually-hidden">Select ' + esc(row.operation) + '</span></label>';
    },
    planAction: row => {
      const value = item.state === 'unchanged' ? row.reference.id : row.id;
      return '<span class="dependency-row-actions"><button type="button" data-plan-command="redirect" data-ref-id="' +
        esc(value) + '">Redirect</button><button type="button" data-plan-command="preserve" data-ref-id="' +
        esc(value) + '">Keep direct</button></span>';
    },
  });
  const first = matchingRows.length ? pageStart + 1 : 0;
  const last = Math.min(pageStart + pageSize, matchingRows.length);
  const referenceSummary = `${first}–${last} of ${matchingRows.length} matching · ${values.length} total`;
  const visibleSelectedCount = pageRows.filter(row => selected.has(row.id)).length;
  const hiddenSelectedCount = Math.max(0, selectedCount - visibleSelectedCount);
  const selectionSummary = `${selectedCount} selected · ${visibleSelectedCount} visible selected · ` +
    `${hiddenSelectedCount} hidden selected · ${referenceSummary}`;
  const bundleCounts = dependencyBundleCountLabel(refs.map(entry => entry.ref));
  const purposeFiles = new Map(groups.map(file => [file.key, file.purpose ?? sourcePurpose(file.sourcePath)]));
  const purposeCounts = Object.entries([...purposeFiles.values()].reduce((counts, purpose) => {
    counts[purpose] = (counts[purpose] ?? 0) + 1; return counts;
  }, {})).map(([purpose, count]) => `${count} ${purposeNames[purpose].toLowerCase()} source file${count === 1 ? '' : 's'}`).join(' · ');
  const title = id => id?.startsWith('design-impact:') ? 'Undecided boundary' : nodeTitle(catalog,id,design);
  return '<section class="design-inspector-block design-selection-inspector" tabindex="-1"><h3>' + esc(title(item.sourceId)) + ' → ' +
    esc(title(item.targetId)) + '</h3><span class="design-change-state ' + esc(item.state) + '">' +
    esc(words(item.state)) + '</span><p>' + esc(item.operation || words(item.type)) + '</p>' +
    (item.state === 'affected' || item.boundaryState === 'affected' ? '<p>A planned module change affects this connection. The references below show the original endpoints. Select specific references to redirect or remove.</p>' : '') +
    (refs.length ? '<fieldset class="design-reference-list" data-reference-total="' + values.length +
      '" data-reference-summary="' + esc(referenceSummary) + '"><legend>Operations · <span data-design-reference-count aria-live="polite">' +
      selectedCount + ' of ' + values.length + ' selected</span></legend>' +
      '<p class="design-reference-counts">' + esc(bundleCounts + (purposeCounts ? ` · ${purposeCounts}` : '')) + '</p>' +
      '<p class="dependency-count-explanation">' + esc(dependencyBundleCountExplanation(refs.map(entry => entry.ref))) + '</p>' +
      '<div class="design-reference-controls">' + (values.length <= MAX_EXPLICIT_REFERENCE_SELECTION
        ? '<button type="button" class="subtle-button" data-design-action="select-all-references">Select all ' + values.length + '</button>'
        : '<span class="design-reference-scope-note">Large connection · choose a page or narrow the search</span>') +
      '<button type="button" class="subtle-button" data-design-action="clear-references">Clear selection</button>' +
      '<button type="button" class="subtle-button" data-design-action="use-visible-references">Use visible matches only · this page</button>' +
      '<input type="search" data-design-reference-filter placeholder="Find an operation or file" aria-label="Filter underlying references" value="' + esc(referenceView.query ?? '') + '"></div>' +
      '<p class="design-reference-selection" data-design-reference-selection aria-live="polite">' +
      esc(selectionSummary) + '</p>' + groupControls + comparison +
      (pageCount > 1 ? '<div class="design-reference-pages" data-design-reference-pages><button type="button" class="subtle-button" data-design-reference-page="previous"' +
        (page === 0 ? ' disabled' : '') + '>Previous</button><span>' + esc(referenceSummary) + '</span><button type="button" class="subtle-button" data-design-reference-page="next"' +
        (page >= pageCount - 1 ? ' disabled' : '') + '>Next</button></div>' : '') +
      '</fieldset>' : '<p class="design-help">Proposed connection</p>') +
    (item.changes ?? []).map(change => designContractDetails(change, catalog)).join('') + observedContext +
    '<div class="design-actions">' + (refs.length
      ? '<button type="button" class="button" data-design-action="redirect"' + (selectedCount ? '' : ' disabled') + '>Redirect selected</button>' +
        '<button type="button" class="button primary" data-design-action="insert-module"' + (selectedCount ? '' : ' disabled') + '>Insert module on selected route</button>' +
        '<button type="button" class="button" data-design-action="preserve-references"' + (selectedCount ? '' : ' disabled') + '>Keep selected direct</button>' +
        '<button type="button" class="button danger" data-design-action="remove-references"' + (selectedCount ? '' : ' disabled') + '>Remove selected</button>'
      : '') + (item.changes ?? []).map(change => '<button type="button" class="subtle-button" data-design-revert="' +
        esc(change.id) + '">Revert ' + esc(words(change.kind)) + '</button>').join('') +
    '</div><p class="design-help">Drag either round endpoint to redirect the selected references. The form provides the same operation.</p></section>';
}

function nodeInspector(node, design, nodes = []) {
  if (node.kind === 'change-anchor') return '<section class="design-inspector-block design-selection-inspector" tabindex="-1"><h3>Connections needing a route</h3>'+
    '<p>These references touch a module marked for removal. Select a connection to choose its future endpoint.</p>'+
    '<button type="button" class="button" data-design-select-change="'+esc(node.changeId)+'">Review module removal</button></section>';
  const proposed = design.modules.find(item => item.id === node.id);
  const combine = '<button type="button" class="button" data-design-action="combine-modules">Combine modules</button>';
  if (!proposed) return '<section class="design-inspector-block design-selection-inspector" tabindex="-1"><h3>' +
    esc(node.name ?? node.path ?? node.id) + '</h3><p>' + esc(words(node.kind)) +
    '</p>' + (node.responsibility ? '<p><strong>Agent responsibility' +
      (node.roleStale ? ' · Stale' : '') + '</strong><br>' + esc(node.responsibility) + '</p>' : '') +
    (node.internalReferenceCount ? '<p><strong>' + node.internalReferenceCount + ' internal reference' +
      (node.internalReferenceCount === 1 ? '' : 's') + '</strong><br>These stay inside this area and remain available under Browse connections.</p>' +
      '<button type="button" class="subtle-button" data-design-show-internal="' + esc(node.id) + '">Inspect internal references</button>' : '') +
    '<div class="design-actions"><button type="button" class="button" data-design-action="change-responsibility">Change responsibility</button>' +
    '<button type="button" class="button primary" data-design-focus="' + esc(node.id) + '">Drill into this area</button>' +
    '<button type="button" class="button" data-design-explore="' + esc(node.id) + '">Explore observed area</button>' +
    (isModuleBoundary(node) ? combine + '<button type="button" class="button danger" data-design-action="retire-module">Plan module removal</button>' : '') + '</div></section>';
  return '<form class="design-inspector-block design-selection-inspector" tabindex="-1" data-design-form="module"><input type="hidden" name="id" value="' +
    esc(proposed.id) + '"><label class="design-field"><span>Name</span><input name="name" value="' +
    esc(proposed.name) + '" required></label><label class="design-field"><span>Expected repository path</span><input name="path" value="' +
    esc(proposed.path ?? '') + '" placeholder="packages/order-service"></label>' +
    '<label class="design-field"><span>Parent area</span><select name="parentId">' +
    designEndpointOptions(nodes.filter(candidate => candidate.id !== proposed.id && PARENT_KINDS.has(candidate.kind)), proposed.parentId ?? '') +
    '</select></label>' +
    field('Responsibility', 'responsibility', proposed.responsibility, 3) +
    field('Notes', 'notes', proposed.notes, 3) +
    (node.implementedId ? '<p><strong>Implementation match</strong><br>' + esc(node.implementedPath) +
      '</p><button class="subtle-button" type="button" data-design-select-node="' + esc(node.implementedId) +
      '">Show implementation</button>' : '') +
    '<div class="design-actions"><button class="button primary">Update module</button>' +
    combine+'<button class="button danger" type="button" data-design-action="remove-module">Delete draft module</button></div></form>';
}

function requirementLabel(item, design, catalog) {
  const intentLabel = ({
    'intent:objective': 'Architectural objective',
    'intent:reasoning': 'Architectural reasoning',
    'intent:constraints': 'Architectural constraints',
    'intent:preserve': 'Behavior to preserve',
    'intent:scope': 'Requested scope',
  })[item.id];
  if (intentLabel) return intentLabel;
  const change = (design.changes ?? []).find(candidate => candidate.id === item.id);
  const module = (design.modules ?? []).find(candidate => candidate.id === item.id);
  if (module) return `Introduce ${module.name}`;
  if (isModuleChange(change)) return moduleChangeTitle(change,id=>nodeTitle(catalog,id,design));
  if (!change) return item.id;
  const refs = (change.refIds ?? []).map(id => originalRef(catalog, design, id)).filter(Boolean);
  const source = change.sourceId ?? refs[0]?.sourceId;
  const target = change.targetId ?? refs[0]?.targetId;
  if (change.kind === 'responsibility') return `Responsibility of ${nodeTitle(catalog, source ?? target, design)}`;
  const route = `${nodeTitle(catalog, source, design)} → ${nodeTitle(catalog, target, design)}`;
  const operation = change.operation || (refs.length === 1
    ? dependencyReferenceLabel(refs[0]) : dependencyBundleLabel(refs, change));
  return `${words(change.kind)} ${operation} · ${route}`;
}

function evidenceReference(ref, catalog, design, compact = false) {
  const route = dependencyRoute(ref, {
    source: ref.sourcePath ?? nodeTitle(catalog, ref.sourceId, design),
    target: (ref.targetPath ?? nodeTitle(catalog, ref.targetId, design)) || ref.specifier,
  });
  const fileId = sourceFileId(catalog, ref.sourceId);
  const label = compact ? '' : `${dependencyReferenceLabel(ref)} · ${route}`;
  const citations = [...(ref.evidence ?? []), ...(ref.contractSides?.source?.evidence ?? []),
    ...(ref.contractSides?.target?.evidence ?? [])];
  if (citations.length) {
    const unique = new Map(citations.map(citation => [
      JSON.stringify([citation.fileId, citation.startLine, citation.endLine]), citation,
    ]));
    return (label ? '<div class="design-evidence-label">' + esc(label) + '</div>' : '') +
      evidenceCitations([...unique.values()], catalog).join('');
  }
  const line = ref.line ?? ref.source?.startLine;
  return fileId && Number.isInteger(line) && line >= 1
    ? sourceButton(catalog, {
      fileId,
      startLine: line,
      endLine: ref.endLine ?? ref.source?.endLine ?? line,
    }, label)
    : label ? '<span class="design-evidence-label">' + esc(label) + '</span>' : '';
}

function evidenceCitations(citations, catalog) {
  return (citations ?? []).filter(item => item?.fileId).map(item => sourceButton(catalog, item));
}

function resultEvidence(item, design, catalog) {
  const refs = (item.evidence?.referenceIds ?? []).map(id => {
    const ref = catalogIndex(catalog).refById.get(id);
    return ref ? evidenceReference(ref, catalog, design) :
      '<span class="design-evidence-label">Current dependency evidence is not loaded. Refresh verification to inspect its source.</span>';
  });
  const citations = evidenceCitations([
    ...(item.evidence?.citations ?? []),
    ...(item.assessment?.evidence ?? []),
  ], catalog);
  const rows = [...refs, ...citations];
  if (!rows.length) return '';
  return '<div class="design-result-evidence"><strong>Supporting evidence</strong>' + rows.join('') + '</div>';
}

function verificationTitle(report) {
  if (report.evidenceVerdict?.status === 'verified' || (!report.evidenceVerdict && report.summary?.percent === 100)) {
    return report.acceptanceChecks?.some(check => check.level === 'required')
      ? 'Structure and required checks matched' : 'Structure matched · behavior untested';
  }
  return ({
    conflicting: 'Verification blocked', outstanding: 'Implementation still outstanding',
    partial: 'Implementation is partial', 'partially-implemented': 'Implementation is partial',
  })[report.evidenceVerdict?.status] ?? 'Verification needs review';
}

function sentence(text) {
  const value = String(text ?? '').trim();
  return value && !/[.!?]$/.test(value) ? value + '.' : value;
}

function leadingFailureStructure(leadingFailure, report, design, catalog) {
  const requirementId = leadingFailure?.requirementId;
  if (!requirementId) return '';
  const intactDirectImport = (report.results ?? []).some(result => {
    if (result.status !== 'implemented') return false;
    if (result.id !== requirementId) return false;
    const change = (design.changes ?? []).find(candidate => candidate.id === result.id);
    if (change?.kind !== 'preserve') return false;
    const refs = (change.refIds ?? []).map(id => originalRef(catalog, design, id)).filter(Boolean);
    return refs.length > 0 && refs.length === change.refIds.length &&
      refs.every(ref => ref.kind === 'import' || /(?:^|-)import$/.test(ref.type));
  });
  if (intactDirectImport) return 'The direct import is intact.';
  return (report.results ?? []).some(result =>
    result.id === requirementId && result.status === 'implemented')
    ? 'The linked structural requirement is intact.'
    : '';
}

function leadingFailureEvidence(leadingFailure) {
  const rows = [
    ['Expected outcome', leadingFailure.expected],
    ['Observed outcome', leadingFailure.observed],
    ['Reported assertion', leadingFailure.assertion],
  ].filter(([, value]) => value);
  const rowValues = new Set(rows.map(([, value]) => value));
  const summary = leadingFailure.summary && !rowValues.has(leadingFailure.summary)
    ? '<p>' + esc(leadingFailure.summary) + '</p>'
    : '';
  const fallback = !summary && !rows.length ? '<p>' + esc(leadingFailure.reason) + '</p>' : '';
  return '<div class="design-failure-evidence"><strong>Latest evidence</strong>' + summary + fallback +
    (rows.length ? '<dl>' + rows.map(([label, value]) =>
      '<dt>' + label + '</dt><dd>' + esc(value) + '</dd>').join('') + '</dl>' : '') + '</div>';
}

export function designReportHtml(report, design, catalog) {
  if (!report) return '';
  const summary = report.summary ?? {};
  const assessments = (report.agentResults ?? []).length
    ? '<details><summary>Agent assessments · ' + report.agentResults.length + '</summary>' +
      report.agentResults.map(item => '<div class="design-agent-result"><p><strong>' +
        esc(item.summary || words(item.kind)) + '</strong>' + (item.stale ? ' · Needs refresh' : '') +
        '<br>' + esc(item.text) + '</p>' +
        (evidenceCitations(item.evidence, catalog).length
          ? '<div class="design-result-evidence"><strong>Assessment evidence</strong>' +
            evidenceCitations(item.evidence, catalog).join('') + '</div>'
          : '') +
        '<button type="button" class="subtle-button" data-design-remove-result="' +
        esc(item.id) + '">Remove this result</button></div>').join('') + '</details>'
    : '';
  const pendingFirst = (a, b) => Number(a.status === 'implemented') - Number(b.status === 'implemented');
  const index = catalogIndex(catalog);
  // An aggregate may cover thousands of references. Index each result once.
  const resultById = new Map((report.results ?? []).map(item => [item.id, {
    details: new Map((item.details ?? []).map(detail => [detail.refId, detail])),
    evidenceIds: new Set(item.evidence?.referenceIds ?? []),
  }]));
  const dependencyChanges = (design.changes ?? [])
    .filter(change => ['remove', 'preserve', 'redirect'].includes(change.kind));
  const dependencyChangeIds = new Set(dependencyChanges.map(change => change.id));
  const changeByReference = new Map(dependencyChanges.flatMap(change =>
    (change.refIds ?? []).map(id => [id, change])));
  const currentReferences = new Map();
  const verifiedReferences = unique([
    ...dependencyChanges.flatMap(change => change.refIds ?? []),
    ...(report.results ?? []).flatMap(result => dependencyChangeIds.has(result.id)
      ? [] : dependencyVerificationReferenceIds(result)),
  ])
    .map(id => {
      const change = changeByReference.get(id);
      const result = resultById.get(change?.id);
      const detail = result?.details.get(id);
      const reconciled = report.reconciliation?.refs?.[id];
      const directIdentity = design.bindings?.[id] || reconciled ? null : id;
      const currentIds = unique([
        design.bindings?.[id],
        reconciled?.status === 'matched' ? reconciled.id : null,
        ...(detail?.originalIds ?? []),
        ...(detail?.expectedIds ?? []),
        directIdentity,
      ]);
      const loaded = currentIds.map(candidate => index.refById.get(candidate)).filter(Boolean);
      currentReferences.set(id, loaded);
      const current = loaded[0];
      return {
        selectionId: id,
        reference: current ?? originalRef(catalog, design, id),
        baselineSelection: true,
        currentLabel: loaded.length > 1
          ? `${loaded.length} current routes · inspect the source evidence below`
          : current ? null : 'Not present in the current scan',
      };
    })
    .filter(item => item.reference);
  const dependencyVerification = renderDependencyComparison(dependencyComparisonRows(verifiedReferences, {
    design,
    titleOf: id => nodeTitle(catalog, id, design),
    verificationResults: report.results ?? [],
    reconciliation: report.reconciliation,
  }), {
    caption: 'Dependency verification',
    showVerification: true,
    actionAttributes: row => row.verification.resultId
      ? { 'data-design-reference-result': row.verification.resultId } : null,
    evidenceHtml: row => {
      const references = currentReferences.get(row.id) ?? [];
      if (!references.length)
        return '<div class="dependency-source">Baseline only · no current source evidence.</div>';
      const resultId = row.verification.resultId;
      const evidenceIds = resultById.get(resultId)?.evidenceIds ?? new Set();
      const linkedBelow = references.filter(ref => evidenceIds.has(ref.id));
      const shownHere = references.filter(ref => !evidenceIds.has(ref.id));
      return '<div class="dependency-source">' +
        (references.length > 1
          ? '<span class="design-evidence-label">' + references.length + ' current routes found:</span>' : '') +
        (linkedBelow.length
          ? '<button type="button" class="text-link" data-result-evidence="' + esc(resultId) + '">View ' +
            (linkedBelow.length === 1 ? 'this route' : linkedBelow.length + ' routes') + ' in the evidence below</button>' : '') +
        shownHere.map(ref => evidenceReference(ref, catalog, design)).join('') + '</div>';
    },
  });
  const results = (report.results ?? []).length
    ? '<ol class="design-result-list">' + [...report.results].sort(pendingFirst).map(item =>
      '<li><button type="button" class="design-result-main" data-design-result="' + esc(item.id) + '"><span class="design-change-state ' +
      esc(item.status) + '">' + esc(words(item.status)) + '</span><strong>' + esc(requirementLabel(item, design, catalog)) +
      '</strong><small>' + esc(item.reason) + ' · ' + esc(item.method ? words(item.method) + ' verification' : words(item.kind)) +
      (item.regressed ? ' · Architectural drift' : item.needsReassessment ? ' · Renew the evidence' : '') +
      '</small></button>' + resultEvidence(item, design, catalog) + '</li>').join('') + '</ol>'
    : '';
  const verdict = report.evidenceVerdict ?? { status: summary.percent === 100 ? 'verified' : 'outstanding' };
  const acceptance = [...(report.acceptanceChecks ?? [])].sort(pendingFirst);
  const requiredAcceptance = acceptance.filter(check => check.level === 'required');
  const passedAcceptance = requiredAcceptance.filter(check => check.status === 'implemented').length;
  const behaviorSummary = requiredAcceptance.length
    ? `Required behavior checks · ${passedAcceptance} of ${requiredAcceptance.length} passed`
    : 'Behavior untested · no required behavior check is linked';
  const verdictTitle = verificationTitle(report);
  const leadingFailure = leadingAcceptanceFailure(report);
  const leadingFailureStructureNote = leadingFailure
    ? leadingFailureStructure(leadingFailure, report, design, catalog) : '';
  const leadingFailureHeadline = leadingFailure
    ? sentence(leadingFailure.title) + (leadingFailureStructureNote ? ' ' + leadingFailureStructureNote : '')
    : '';
  const requirementOptions = (report.results ?? []).map(item => '<option value="' + esc(item.id) + '" data-requirement-fingerprint="' +
    esc(item.requirementFingerprint ?? '') + '">' +
    esc(requirementLabel(item, design, catalog)) + '</option>').join('');
  const conflictWarning = check => {
    const warning = check.conflictingEvidence ?? newerConflictingEvidence(check, report.executions);
    return warning && warning !== check.reason ? '<small class="design-warning">' + esc(warning) + '</small>' : '';
  };
  const acceptanceHtml = '<details class="design-acceptance"' + (acceptance.length ? ' open' : '') +
    '><summary>Acceptance checks · ' + acceptance.length + '</summary>' +
    (acceptance.length ? '<ol>' + acceptance.map(check => '<li><span class="design-change-state ' +
      esc(check.status) + '">' + esc(words(check.status)) + '</span><strong>' + esc(check.title) +
      '</strong><small>' + esc(check.reason) + ' · ' + esc(words(check.level)) +
      (check.evidenceKind ? ' · proves ' + esc(check.evidenceKind) : '') + '</small>' +
      conflictWarning(check) +
      '<button type="button" class="subtle-button" data-design-replace-check="' + esc(check.id) + '">Replace evidence</button>' +
      '<button type="button" class="subtle-button" data-design-remove-check="' + esc(check.id) +
      '">Remove</button></li>').join('') + '</ol>' : '<p>No behavior check is linked to a requirement yet.</p>') +
    (requirementOptions ? '<form data-design-form="acceptance"><input type="hidden" name="checkId"><label>Requirement<select name="requirementId">' +
      requirementOptions + '</select></label><label>What should this prove?<input name="title" required maxlength="2000"></label>' +
      '<label>Evidence should prove<select name="evidenceKind"><option value="behavior">A named behavior</option><option value="command">This command succeeds</option></select></label>' +
      evidencePicker(report) +
      '<label class="design-check-option"><input type="checkbox" name="required" checked> Required for verification</label>' +
      '<button class="button" data-design-acceptance-submit>Add acceptance check</button>' +
      '<button type="button" class="subtle-button" data-design-cancel-replace hidden>Cancel replacement</button></form>' :
      report.executions?.length ? '<form data-design-form="history">' + evidencePicker(report) + '</form>' : '') + '</details>';
  const checkpointContext = design.verification?.reproducibility;
  const changedRuleLinks = (report.governance?.rules ?? []).filter(rule => rule.linkStatus === 'changed');
  const changedRuleHtml = changedRuleLinks.length
    ? '<aside class="design-warning" role="alert"><strong>Linked policy changed · review required</strong><ul>' +
      changedRuleLinks.map(rule => '<li><code>' + esc(rule.id) + '</code> · ' + esc(rule.reason) + '</li>').join('') +
      '</ul></aside>' : '';
  const reproducibilityHtml = checkpointContext ? '<details class="design-reproducibility"><summary>Saved verification context</summary><dl>' +
    [['Scanner', checkpointContext.scannerVersion],
      ['Source commit', checkpointContext.sourceCommit],
      ['Working tree', checkpointContext.dirty === undefined ? '' : checkpointContext.dirty ? 'Had uncommitted changes' : 'Clean'],
      ['Scan budget', checkpointContext.scanSettings?.budgetMiB == null ? '' : checkpointContext.scanSettings.budgetMiB + ' MiB'],
      ['Inventory file limit', checkpointContext.scanSettings?.maxFiles],
      ['Scan scope', checkpointContext.scanSettings?.scope?.join(', ')],
      ['Rule fingerprints', checkpointContext.ruleFingerprints ? Object.keys(checkpointContext.ruleFingerprints).length + ' recorded' : '']]
      .filter(([, value]) => value !== undefined && value !== '').map(([label, value]) =>
        '<dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd>').join('') + '</dl></details>' : '';
  return '<section class="design-report" tabindex="-1"><h3>' + esc(verdictTitle) + '</h3>' +
    (leadingFailure ? '<aside class="design-warning" role="alert"><strong>' + esc(leadingFailureHeadline) +
      '</strong>' + leadingFailureEvidence(leadingFailure) +
      (leadingFailure.command ? '<p>Rerun <code>' + esc(leadingFailure.command) + '</code></p>' : '') +
      (leadingFailure.source ? sourceButton(catalog, leadingFailure.source) : '') + '</aside>' : '') +
    '<p class="design-verification-summary"><strong>Structure · ' +
    (Number(summary.implemented) || 0) + ' of ' + (Number(summary.total) || 0) + ' requirements matched</strong><br>' +
    '<strong>' + esc(behaviorSummary) + '</strong></p><p><strong>Evidence verdict · ' +
    esc(words(verdict.status)) + (verdict.status === 'verified' && !requiredAcceptance.length ? ' for structure only' : '') +
    '</strong><br>Author stage · ' + esc(words(design.status)) +
    '</p><div class="design-progress"><span style="--progress:' +
    (Number(summary.percent) || 0) + '%"></span></div><strong>Structural progress · ' + (Number(summary.percent) || 0) +
    '%</strong><p>Structural matching does not establish runtime behavior.</p>' +
    (summary.regressed || summary.needsReassessment ? '<p>' + summary.regressed +
      ' regressed · ' + summary.needsReassessment + ' need fresh evidence</p>' : '') +
    changedRuleHtml + (report.warnings ?? []).map(item => '<p class="design-warning">' + esc(item) + '</p>').join('') +
    (report.reconciliation?.repository?.confirmable && !report.reconciliation.compatible
      ? '<button type="button" class="button" data-design-action="confirm-repository">Review repository match</button>' : '') +
    (verdict.status !== 'verified' && report.reconciliation?.compatible !== false
      ? '<button type="button" class="button" data-design-action="follow-up">Generate follow-up prompt</button>' : '') +
    dependencyVerification + results + acceptanceHtml + reproducibilityHtml + assessments +
    (report.reconciliation?.compatible === false ? '' :
      '<button type="button" class="button" data-design-action="checkpoint">Record ' +
        (verdict.status !== 'verified' ? 'review' : requiredAcceptance.length ? 'verification' : 'structural') + ' checkpoint</button>') + '</section>';
}

export function designReconciliationHtml(report, catalog, visible) {
  if (!report?.reconciliation) return '';
  const unresolved = [
    ...Object.entries(report.reconciliation.nodes ?? {}).filter(([, item]) => item.status !== 'matched')
      .map(([id, item]) => ({ id, kind: 'node', item })),
    ...Object.entries(report.reconciliation.refs ?? {}).filter(([, item]) => item.status !== 'matched')
      .map(([id, item]) => ({ id, kind: 'reference', item })),
  ];
  for (const result of report.results ?? []) {
    if (result.kind !== 'module' || !result.node || result.node.status === 'matched' ||
        unresolved.some(item => item.id === result.id)) continue;
    unresolved.push({ id: result.id, kind: 'node', item: {
      ...result.node,
      detail: result.node.status === 'ambiguous'
        ? 'Several current architecture nodes share this proposed path. Choose the intended module boundary.'
        : result.reason,
    } });
  }
  if (!unresolved.length) return '';
  const nodeChoices = catalog.nodes.map(node => ({
    id: node.id,
    label: (node.name ?? node.path ?? node.id) + ' · ' + words(node.kind) + (node.path ? ' · ' + node.path : ''),
  }));
  const refChoices = unique([...(catalog.refs ?? []).map(ref => ref.id), ...visible.edges.flatMap(item => item.refIds)])
    .map(id => catalogIndex(catalog).refById.get(id)).filter(Boolean)
    .map(ref => ({ id: ref.id, label: `${dependencyReferenceLabel(ref)} · ${dependencyRoute(ref)}` }));
  const ordered = (choices, candidates = []) => {
    const priority = new Set(candidates ?? []);
    return [...choices].sort((a, b) => Number(priority.has(b.id)) - Number(priority.has(a.id)) || a.label.localeCompare(b.label));
  };
  return '<section class="design-reconciliation"><h3>References to review</h3>' +
    '<p>Choose a conservative current match, then verify again.</p>' +
    unresolved.map(({ id, kind, item }) => '<label><span>' + esc(id) + '<small>' +
      esc(item.detail) + '</small></span><input type="search" data-design-reconciliation-search="' + esc(id) +
      '" aria-label="Find a replacement for ' + esc(id) + '" data-reconciliation-kind="' + esc(kind) + '" placeholder="Search the repository for a replacement">' +
      '<small data-design-reconciliation-status="' + esc(id) + '">' +
      (item.candidates?.length ? item.candidates.length + ' identified candidates are shown first.' : 'Loaded candidates are shown below.') + '</small>' +
      '<select aria-label="Choose ' + esc(kind) + ' to replace ' + esc(id) + '" data-design-binding="' + esc(id) +
      '"><option value="">Choose ' + kind + '</option>' + ordered(kind === 'node' ? nodeChoices : refChoices, item.candidates)
        .map(option => '<option value="' + esc(option.id) + '">' +
          (item.candidates?.includes(option.id) ? 'Suggested match · ' : '') + esc(option.label) + '</option>').join('') +
      '</select><span class="design-actions" data-design-reconciliation-pages="' + esc(id) + '">' +
      '<button type="button" class="subtle-button" data-design-reconciliation-page="previous" hidden>Previous candidates</button>' +
      '<button type="button" class="subtle-button" data-design-reconciliation-page="next" hidden>Next candidates</button>' +
      '</span></label>').join('') + '</section>';
}

function promptHtml(prompt, agentRequest, purpose, filename = '') {
  if (!prompt) return '';
  return '<section class="design-prompt"><div><strong>' + esc(words(purpose)) +
    ' prompt</strong><button type="button" class="icon-button" data-design-action="close-prompt" aria-label="Close prompt">' +
    icon('x', 14) + '</button></div><textarea readonly rows="14">' + esc(prompt) +
    '</textarea>' + (filename ? '<p class="design-help">Companion design file · <code>' + esc(filename) +
      '</code></p>' : '<p class="design-warning">Standalone prompt. Export this revision before giving it to an agent.</p><button type="button" class="button" data-design-action="export">Export current revision</button>') +
    '<button type="button" class="button primary" data-design-action="copy-prompt">' +
    icon('copy', 14) + 'Copy prompt</button>' + (agentRequest
      ? '<details><summary>Ask the coding agent to refine this prompt</summary><textarea readonly rows="8">' +
        esc(agentRequest) + '</textarea><button type="button" class="button" data-design-action="copy-agent-request">' +
        icon('copy', 14) + 'Copy refinement request</button></details>' : '') + '</section>';
}

function toolbar(session) {
  const recoveries = (session.recoveryCopies ?? []).map(copy => '<li><span><strong>' + esc(copy.name || 'Untitled design') +
    '</strong><small>' + esc(String(copy.updatedAt ?? '').replace('T', ' ').slice(0, 16) + ' UTC') +
    (copy.fileDisposition === 'download' ? ' · download recovery' : copy.current ? ' · current browser copy' : '') +
    '</small></span><button type="button" class="subtle-button" data-design-remove-recovery="' +
    esc(copy.key) + '">Delete</button></li>').join('');
  return '<div class="design-file-actions">' +
    '<button type="button" class="button" data-design-action="save">' + icon('save', 14) + 'Save</button>' +
    '<details><summary class="button">' + icon('ellipsis', 14) + 'More</summary><div>' +
    '<button type="button" data-design-action="new">' + icon('file-plus-2', 14) + 'New design</button>' +
    '<button type="button" data-design-action="open">' + icon('folder-open', 14) + 'Open design</button>' +
    '<button type="button" data-design-action="save-as">Save As</button>' +
    '<button type="button" data-design-action="duplicate">Duplicate</button>' +
    '<button type="button" data-design-action="compare-file">Compare with file</button>' +
    '<button type="button" data-design-action="import">Import copy</button>' +
    '<button type="button" data-design-action="export">Download copy</button>' +
    '<button type="button" data-design-action="close">Close design</button></div></details>' +
    (recoveries ? '<details class="design-recovery-menu"><summary class="button">Recovery copies (' +
      (session.recoveryCopies ?? []).length + ')</summary><ul>' + recoveries + '</ul></details>' : '') +
    '<span class="design-save-state">' + esc(session.recoveryWarning ?? session.saveLabel ??
      (session.dirty ? 'Unsaved changes' : session.filename ? 'Saved · ' + session.filename : 'Local draft')) + '</span></div>';
}

function emptyHtml() {
  return '<section class="design-empty-state"><span>' + icon('drafting-compass', 30) +
    '</span><h2>Shape the architecture</h2><p>Create a portable design or open a previous <code>.cthru.json</code> file.</p>' +
    '<div><button type="button" class="button primary" data-design-action="new">New design</button>' +
    '<button type="button" class="button" data-design-action="open">Open design</button>' +
    '<button type="button" class="button" data-design-action="import">Import copy</button></div></section>';
}

function alternativeComparisonHtml(comparison) {
  if (!comparison) return '';
  const sections = comparison.sections.map(section => {
    const items = [
      ...section.added.map(item => 'Added · ' + (item.name || item.operation || item.description || item.id)),
      ...section.removed.map(item => 'Removed · ' + (item.name || item.operation || item.description || item.id)),
      ...section.changed.map(item => 'Changed · ' + (item.name || item.operation || item.description || item.id)),
    ];
    return '<li><strong>' + esc(words(section.label)) + '</strong><ul>' +
      items.map(item => '<li>' + esc(item) + '</li>').join('') + '</ul></li>';
  }).join('');
  return '<section class="design-alternative-comparison" role="status"><div><strong>' +
    esc(comparison.left) + ' compared with ' + esc(comparison.right) +
    '</strong><button type="button" class="icon-button" data-design-action="close-comparison" aria-label="Close alternative comparison">' +
    icon('x', 14) + '</button></div>' +
    (comparison.identical ? '<p>No architectural differences. Layout differences are ignored.</p>' :
      (comparison.intentChanged ? '<p>The design intent also changed.</p>' : '') + '<ul>' + sections + '</ul>') +
    '</section>';
}

function mergeCatalog(current, incoming) {
  if (current === incoming) return current;
  if (!current) return incoming;
  if (current.repository?.id !== incoming.repository?.id || current.snapshotRevision !== incoming.snapshotRevision)
    return incoming;
  const mergeById = (left, right) => [...new Map([...left, ...right].map(item => [item.id, item])).values()];
  return {
    ...current,
    ...incoming,
    nodes: mergeById(current.nodes ?? [], incoming.nodes ?? []),
    refs: mergeById(current.refs ?? [], incoming.refs ?? []),
    totals: incoming.totals ?? current.totals,
  };
}

/** Search a bundled connection without hiding names that only exist on an underlying reference. */
export function designConnectionMatches(item, catalog, design, query) {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return true;
  const references = (item.refIds ?? []).map(id => originalRef(catalog, design, id)).filter(Boolean);
  const values = [
    nodeTitle(catalog, item.sourceId, design), nodeTitle(catalog, item.targetId, design),
    item.operation, item.type, item.id,
    ...references.flatMap(ref => [
      ref.id, ref.operation, ref.specifier, ref.description, ref.type, ref.kind,
      ...(ref.bindings ?? []).flatMap(binding => typeof binding === 'string' ? [binding] : [
        dependencyBindingLabel(binding), binding.imported, binding.name, binding.local, binding.exported,
        binding.typeOnly ? 'type only' : '', binding.explicitTypeOnly ? 'explicit type' : '',
      ]),
    ]),
  ];
  return values.some(value => String(value ?? '').toLowerCase().includes(needle));
}

export async function mountDesignEditor(host, options) {
  let catalog = await (options.loadCatalog
    ? options.loadCatalog(options.focus?.id ?? 'repository', options.mode, options.allAreas)
    : options.request('design-catalog'));
  const key = catalog.repository?.id ?? catalog.repository?.remote ?? catalog.repository?.name ?? 'repository';
  const legacyRecoveryKeys = [catalog.repository?.remote, catalog.repository?.anchor, catalog.repository?.name]
    .filter(value => value && value !== key);
  const acceptLegacyRecovery = design =>
    design.baseline?.snapshotRevision === catalog.snapshotRevision ||
    Boolean(catalog.repository?.remote && design.baseline?.repository?.remote === catalog.repository.remote);
  const comparisonKey = design => JSON.stringify([design.id, design.baseline.repository, design.baseline.snapshotRevision,
    catalog.repository.id, catalog.snapshotRevision]);
  // File/session boundaries validate the document. Opening it needs only
  // checkout identity here. Reconcile dependencies after loading the saved scope.
  function checkDocument(design) {
    const key = comparisonKey(design);
    const match = repositoryCompatibility(design.baseline.repository, catalog.repository,
      design.baseline.snapshotRevision === catalog.snapshotRevision, confirmedComparisons.has(key));
    if (match.compatible) return design;
    if (match.confirmable) {
      const root = options.view?.snapshot?.root || catalog.repository.name;
      const confirmed = window.confirm('“' + design.name + '” has the same package layout as this checkout.\n\n' +
        root + '\n\nConfirm that this is the project intended by the saved design?');
      if (confirmed) { confirmedComparisons.add(key); return design; }
      throw new DOMException('Repository comparison cancelled.', 'AbortError');
    }
    throw new Error(match.detail);
  }
  const session = options.filesFor
    ? options.filesFor(key, checkDocument, { legacyRecoveryKeys, acceptLegacyRecovery })
    : createDesignFiles(key, { checkDocument, legacyRecoveryKeys, acceptLegacyRecovery });
  let needsDesignCatalog = Boolean(session.doc);
  if (!session.doc) {
    await session.recover();
    needsDesignCatalog = Boolean(session.doc);
    if (!session.doc && !session.recoveryError)
      session.replace(newDesign(catalog, (catalog.repository?.name ?? 'Repository') + ' architecture'), '', false);
  }
  const requestedFocusId = options.entryFocusId || session.doc?.layout?.focusId || options.focus?.id || 'repository';
  if (session.doc && options.loadCatalog && needsDesignCatalog)
    catalog = mergeCatalog(catalog, await options.loadCatalog(
      requestedFocusId, options.mode, options.allAreas, session.doc, options.nodeLimit, catalog));
  // Repository reconciliation is intentionally an import/open boundary check. Running it on
  // every drag or keystroke makes large workspaces pay an O(catalog) cost for layout edits.
  session.setChecker?.(null);
  let focus = options.idx?.getAny?.(requestedFocusId) ?? options.focus;
  const hasSemanticGroups = () => catalogIndex(catalog).hasGroups;
  let hierarchy = options.mode === 'semantic' && hasSemanticGroups() ? 'semantic' : 'structural';
  let showAllAreas = Boolean(options.allAreas);
  let projectionLimit = Math.max(1, Math.min(200, Number(options.nodeLimit) || 30));
  let mode = session.doc?.layout?.mode ?? 'proposed';
  let selectedNodeId = '';
  let selectedEdgeId = '';
  let selectionPinId = options.selected?.id ?? options.selected?.record?.id ?? '';
  const referenceSelections = new Map();
  const referenceViews = new Map();
  let filter = '';
  let searchPage = null;
  let searchGeneration = 0;
  let edgeFilter = '';
  let edgeLimit = 30;
  let report = null;
  let prompt = '';
  let agentRequest = '';
  let alternativeComparison = null;
  let purpose = 'implementation';
  let connector = null;
  let drag = null;
  let pan = null;
  const minimumZoom = () => window.innerWidth <= 640 ? .8 : .55;
  let zoom = Math.max(minimumZoom(), session.doc?.layout?.zoom ?? 1);
  let graphSize = { width: 940, height: 590 };
  let canvasExpanded = false;
  let toolsExpanded = false;
  let scrollTimer = null;
  const endpointPages = new WeakMap();
  const reconciliationSearches = new WeakMap();
  const reconciliationPages = new Map();
  let dialogReturnFocus = null;
  let dialogReturnSelector = '';
  let dead = false;
  let selectionGeneration = 0;

  async function extendCatalog() {
    if (!options.loadCatalog || !session.doc) return;
    const before = catalog;
    const next = await options.loadCatalog(focus?.id ?? 'repository', hierarchy, showAllAreas, session.doc,
      projectionLimit, before, selectionPinId);
    if (dead || next === before) return;
    catalog = mergeCatalog(catalog, next);
    lastModel = null;
  }

  async function extendSearch(query, offset = 0, generation = searchGeneration) {
    if (!options.searchCatalog || !query.trim()) return;
    const result = await options.searchCatalog(query.trim(), 30, offset, false);
    if (dead || generation !== searchGeneration || query.trim() !== filter.trim()) return;
    if (result.catalog) catalog = mergeCatalog(catalog, result.catalog);
    searchPage = {
      query: query.trim(), matched: result.matched, nextOffset: result.nextOffset,
      loaded: Math.min(result.matched, offset + result.ids.length),
    };
    lastModel = null;
  }

  const baseModel = () => options.project?.(focus?.id ?? 'repository', hierarchy, showAllAreas, projectionLimit,
    selectedNodeId || selectedEdgeId || selectionPinId) ?? { nodes: [] };
  const projectionGuard = createProjectionGuard({
    nodes: [], edges: [], allEdges: [], hiddenNodes: 0, hiddenEdges: 0, otherAreaCount: 0,
  });
  let projectionError = null;
  let currentBase = { nodes: [], hiddenNodes: 0, otherAreaCount: 0 };
  let lastModel;
  const model = () => {
    const result = projectionGuard.run(() => {
      const base = baseModel();
      const doc = session.doc;
      const key = JSON.stringify([
        mode, filter, selectedEdgeId, searchPage?.loaded, doc.modules, doc.changes, doc.baseline,
        doc.bindings, doc.referenceApprovals,
      ]);
      if (lastModel?.catalog !== catalog || lastModel.base !== base || lastModel.key !== key)
        lastModel = { catalog, base, key, value: designEditorModel(catalog, doc, mode, base, filter, selectedEdgeId,
          searchPage?.query === filter.trim() ? Math.max(30, searchPage.loaded) : 30) };
      currentBase = base;
      return lastModel.value;
    });
    projectionError = result.error;
    return result.value;
  };
  const edgeReferenceValues = item => (item?.refIds ?? []).map(selectionId => {
    const ref = item.state === 'unchanged'
      ? catalogIndex(catalog).refById.get(selectionId) ?? originalRef(catalog, session.doc, selectionId)
      : originalRef(catalog, session.doc, selectionId);
    return item.state === 'unchanged' ? ref?.id ?? selectionId : selectionId;
  });
  const referenceSelectionFor = item => {
    const available = edgeReferenceValues(item);
    if (!referenceSelections.has(item.id))
      referenceSelections.set(item.id, new Set(available.length > 5 ? [] : available));
    const selected = referenceSelections.get(item.id);
    for (const id of [...selected]) if (!available.includes(id)) selected.delete(id);
    return selected;
  };
  function selectExternalItem(selection) {
    if (!selection) return;
    const selectionId = selection.id ?? selection.record?.id;
    selectionPinId = selectionId ?? '';
    if (model().nodes.some(node => node.id === selectionId)) {
      selectedNodeId = selectionId;
      selectedEdgeId = '';
      selectionPinId = selectionId;
      return;
    }
    const explicitMembers = [selection.record?.members, selection.members, selection.record?.refIds, selection.refIds]
      .some(value => Array.isArray(value));
    const directReference = selection.bindingId ? [selection.bindingId]
      : catalogIndex(catalog).refById.has(selectionId) ? [selectionId] : [];
    const members = unique([
      ...directReference,
      ...(selection.record?.members ?? []), ...(selection.members ?? []),
      ...(selection.record?.refIds ?? []), ...(selection.refIds ?? []),
    ]);
    const includesMember = (refId, memberId) => refId === memberId || refId.startsWith(memberId + ':binding:');
    const sourceId = selection.record?.source ?? selection.sourceId;
    const targetId = selection.record?.target ?? selection.targetId;
    const edge = model().allEdges.find(item => item.id === selectionId ||
      (members.length && members.some(memberId => item.refIds.some(refId => includesMember(refId, memberId)))) ||
      (sourceId && targetId && item.sourceId === sourceId && item.targetId === targetId));
    if (!edge) {
      selectedEdgeId = '';
      selectedNodeId = '';
      return;
    }
    selectedEdgeId = edge.id;
    selectedNodeId = '';
    selectionPinId = members[0] ?? selectionId ?? edge.id;
    if (members.length || explicitMembers || directReference.length) {
      const exact = edgeReferenceValues(edge).filter(id => members.some(memberId => includesMember(id, memberId)));
      if (exact.length > MAX_EXPLICIT_REFERENCE_SELECTION) {
        referenceSelections.set(edge.id, new Set());
        options.onNotice?.(`This connection contains ${exact.length} editable occurrences. Search or select a page before creating a change.`);
      } else referenceSelections.set(edge.id, new Set(exact));
    }
  }
  const mutate = (change, semantic = true) => {
    session.edit(draft => {
      change(draft);
      if (semantic) draft.verification = { implementedIds: [], results: [] };
      return draft;
    });
    if (semantic) {
      report = null;
      prompt = '';
      agentRequest = '';
    }
    render();
  };
  const clearDerived = () => {
    report = null; prompt = ''; agentRequest = ''; alternativeComparison = null;
  };
  const present = (change, redraw = true) => {
    const changed = session.editPresentation(change);
    if (redraw) render();
    else updateFileControls();
    return changed;
  };
  const checkedRefs = () => {
    const item = model().allEdges.find(edge => edge.id === selectedEdgeId);
    return item ? [...referenceSelectionFor(item)] : [];
  };
  function confirmHiddenReferenceSelection() {
    const visibleIds = new Set([...host.querySelectorAll('.design-reference-row input[name="design-ref"]')]
      .map(input => input.value));
    const hiddenCount = checkedRefs().filter(id => !visibleIds.has(id)).length;
    if (!hiddenCount) return true;
    return window.confirm(hiddenCount + ' selected ' + (hiddenCount === 1 ? 'reference is' : 'references are') +
      ' hidden on another page or by the current search. Include ' + (hiddenCount === 1 ? 'it' : 'them') +
      ' in this architectural change?');
  }
  function updateReferenceSelectionControls(fieldset = host.querySelector('.design-reference-list')) {
    if (!fieldset) return;
    const rows = [...fieldset.querySelectorAll('[data-reference-search]')];
    const selected = checkedRefs();
    const visibleChecked = rows.filter(row => row.querySelector('input[name="design-ref"]:checked')).length;
    const hiddenChecked = Math.max(0, selected.length - visibleChecked);
    const count = fieldset.querySelector('[data-design-reference-count]');
    if (count) count.textContent = selected.length + ' of ' + (fieldset.dataset.referenceTotal ?? rows.length) + ' selected';
    const summary = fieldset.querySelector('[data-design-reference-selection]');
    if (summary) summary.textContent = selected.length + ' selected · ' + visibleChecked + ' visible selected · ' +
      hiddenChecked + ' hidden selected · ' + (fieldset.dataset.referenceSummary ?? `${rows.length} shown`);
    for (const button of host.querySelectorAll('[data-design-action="redirect"], [data-design-action="insert-module"], [data-design-action="preserve-references"], [data-design-action="remove-references"]'))
      button.disabled = !selected.length;
  }
  const addChange = value => mutate(design => {
    if (value.refIds?.length) ensureAvailable(design, value.refIds);
    const change = {
      id: uid('change'),
      refIds: unique(value.refIds ?? []),
      inputs: value.inputs ?? '',
      outputs: value.outputs ?? '',
      effects: value.effects ?? '',
      errors: value.errors ?? '',
      ...value,
    };
    design.changes.push(change);
    captureBaseline(design, catalog, unique([...(change.refIds ?? []), change.sourceId, change.targetId]),
      { parallel: change.kind === 'redirect' || change.kind === 'remove' });
  });
  function preflightReferenceSelection(refIds, { parallel = false, change = {} } = {}) {
    if (refIds.length > MAX_EXPLICIT_REFERENCE_SELECTION) {
      options.onNotice?.(`Choose a narrower group. One architectural change can select at most ${MAX_EXPLICIT_REFERENCE_SELECTION} references.`);
      return false;
    }
    try {
      preflightDesignReferenceSelection(session.doc, catalog, refIds, { parallel, change });
      return true;
    } catch (error) {
      options.onNotice?.('This selection cannot fit in the portable design. Narrow it by file, operation, or search. ' + error.message);
      return false;
    }
  }
  const withCompatibilityCheck = async operation => {
    session.setChecker?.(checkDocument);
    try { return await operation(); }
    finally { session.setChecker?.(null); }
  };
  function ensureAvailable(design, refIds, editingId) {
    const key = id => design.bindings?.[id] ?? id;
    const chosen = new Set(refIds.map(key));
    const existing = design.changes.find(change => change.id !== editingId &&
      ['preserve', 'redirect', 'remove'].includes(change.kind) &&
      change.refIds?.some(id => chosen.has(key(id))));
    if (existing)
      throw new Error('This selection already has a ' + existing.kind + ' decision. Edit or revert that decision first.');
  }
  const verifyActiveDesign = async (reveal = false) => {
    if (!session.doc) return null;
    const requested = session.doc;
    const requestedSnapshot = catalog.snapshotRevision;
    const next = await options.request('design-report', { design: requested, confirmRepository: confirmedComparisons.has(comparisonKey(requested)) });
    const stillCurrent = () => session.doc?.id === requested.id &&
      session.doc?.revision === requested.revision &&
      session.doc?.updatedAt === requested.updatedAt &&
      catalog.snapshotRevision === requestedSnapshot;
    if (!dead && stillCurrent()) {
      const missingEvidence = unique((next.results ?? []).flatMap(item => item.evidence?.referenceIds ?? []))
        .filter(id => !catalogIndex(catalog).refById.has(id));
      if (missingEvidence.length) {
        try {
          const evidenceCatalog = await options.request('design-catalog', {
            scope: { nodeIds: [], refIds: missingEvidence, exactNodes: true },
          });
          if (!dead && stillCurrent()) catalog = mergeCatalog(catalog, evidenceCatalog);
        } catch (error) { options.onNotice?.('Verified dependency evidence could not be loaded: ' + error.message); }
      }
      const candidateNodeIds = unique([
        ...Object.values(next.reconciliation?.nodes ?? {}).flatMap(item => item.candidates ?? []),
        ...(next.results ?? []).flatMap(item => item.node?.candidates ?? []),
      ]).filter(id => !catalogIndex(catalog).nodeById.has(id));
      const candidateRefIds = unique(Object.values(next.reconciliation?.refs ?? {})
        .flatMap(item => item.candidates ?? [])).filter(id => !catalogIndex(catalog).refById.has(id));
      if (candidateNodeIds.length || candidateRefIds.length) {
        try {
          const candidateCatalog = await options.request('design-catalog', {
            scope: { nodeIds: candidateNodeIds, refIds: candidateRefIds, exactNodes: true },
          });
          if (!dead && stillCurrent()) catalog = mergeCatalog(catalog, candidateCatalog);
        } catch (error) { options.onNotice?.('Reconciliation candidates could not be loaded: ' + error.message); }
      }
    }
    if (!dead && stillCurrent()) {
      report = next;
      if (host.querySelector('.design-popover')) return next;
      if (reveal) canvasExpanded = false;
      render();
      if (reveal) {
        const summary = host.querySelector('.design-report');
        summary?.focus({ preventScroll: true });
        summary?.scrollIntoView({ block: 'start' });
      }
    }
    return next;
  };
  const restoreEditorState = (clearSelection = true) => {
    if (!session.doc) return;
    clearDerived();
    mode = session.doc.layout?.mode ?? 'proposed';
    zoom = Math.max(minimumZoom(), session.doc.layout?.zoom ?? 1);
    focus = options.idx?.getAny?.(session.doc.layout?.focusId) ?? options.focus;
    if (clearSelection) selectedNodeId = selectedEdgeId = '';
  };

  function updateFileControls() {
    const state = host.querySelector('.design-save-state');
    if (state) state.textContent = session.recoveryWarning ?? session.saveLabel ??
      (session.dirty ? 'Unsaved changes' : session.filename ? 'Saved · ' + session.filename : 'Local draft');
    const undo = host.querySelector('[data-design-action="undo"]');
    const redo = host.querySelector('[data-design-action="redo"]');
    if (undo) undo.disabled = !session.canUndo;
    if (redo) redo.disabled = !session.canRedo;
  }

  function chooseAlternativeFile() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.cthru.json,.json';
    input.hidden = true;
    document.body.append(input);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      window.removeEventListener('focus', returned);
      input.remove();
    };
    const returned = () => setTimeout(() => { if (!input.files?.length) finish(); }, 0);
    input.oncancel = finish;
    input.onchange = async () => {
      try {
        const file = input.files?.[0];
        if (!file) return;
        const alternative = validateSerializedDesign((await file.text()).replace(/^\uFEFF/, ''));
        const compatibility = repositoryCompatibility(
          session.doc.baseline.repository, alternative.baseline.repository,
          session.doc.baseline.snapshotRevision === alternative.baseline.snapshotRevision, false,
        );
        let confirmed = false;
        if (compatibility.confirmable) {
          confirmed = window.confirm('These designs have the same package layout, but no portable repository identity.\n\n' +
            'Compare them as alternatives for the same repository?');
          if (!confirmed) throw new DOMException('Design comparison cancelled.', 'AbortError');
        }
        alternativeComparison = compareDesignAlternatives(session.doc, alternative, { confirmRepository: confirmed });
        render();
        host.querySelector('.design-alternative-comparison')?.scrollIntoView({ block: 'nearest' });
      } catch (error) {
        options.onNotice?.(error.message);
      } finally {
        finish();
      }
    };
    window.addEventListener('focus', returned);
    input.click();
  }

  function render() {
    if (dead) return;
    if (!session.doc) {
      host.innerHTML = emptyHtml() + (session.recoveryError ? '<p class="design-warning" role="alert">' +
        esc(session.recoveryError) + '</p>' : '') +
        (session.recoveryWarning ? '<p class="design-warning" role="status">' + esc(session.recoveryWarning) + '</p>' : '');
      return;
    }
    const design = session.doc;
    const current = model();
    const projectionDisabled = projectionError
      ? ' disabled title="Retry the diagram before choosing repository endpoints."' : '';
    const lanes = new Map();
    const flagged = new Map((report?.results ?? []).filter(result => ['conflicting','requires-review'].includes(result.status))
      .map(result => [result.id, words(result.status)]));
    const positions = defaultDesignPositions(current.nodes, design.layout?.positions);
    const selectedNode = current.nodes.find(node => node.id === selectedNodeId);
    const selectedBoundaries = new Set(selectedNodeId ? [selectedNodeId] : []);
    if (selectedNode?.implementedId) selectedBoundaries.add(selectedNode.implementedId);
    for (const node of current.nodes)
      if (node.implementedId === selectedNodeId) selectedBoundaries.add(node.id);
    const selectedEdge = current.allEdges.find(item => item.id === selectedEdgeId);
    let governedSelection = selectedNode;
    if (selectedEdge && catalog.rules.length) {
      const index = catalogIndex(catalog);
      const sources = selectedEdge.refIds.map(id => originalRef(catalog, design, id)?.sourceId);
      if (!sources.length) sources.push(selectedEdge.sourceId);
      governedSelection = { fileIds: unique(sources.flatMap(id => {
        const source = index.nodeById.get(id);
        return source?.fileIds ?? [source?.fileId ?? id];
      })) };
    }
    const width = Math.max(940, ...current.nodes.map(node => (positions[node.id]?.x ?? 0) + 225));
    const wires = current.edges.map(item => renderDesignEdge(item, positions, item.id === selectedEdgeId, lanes,
      (item.changes ?? []).map(change => flagged.get(change.id)).find(Boolean))).join('');
    const height = Math.max(590, lanes.get('bottom') ?? 0, ...current.nodes.map(node => (positions[node.id]?.y ?? 0) + 125));
    graphSize = { width, height };
    const trail = focus && options.idx ? ancestry(focus, options.idx) : [];
    const edgeQuery = edgeFilter.trim().toLowerCase();
    const matchingEdges = current.allEdges.filter(item =>
      designConnectionMatches(item, catalog, design, edgeQuery));
    const connectionBrowser = '<details class="design-connection-browser"' + (edgeQuery ? ' open' : '') +
      '><summary>Browse connections · ' + matchingEdges.length +
      (current.hiddenEdges ? ' (' + current.hiddenEdges + ' omitted from canvas)' : '') + '</summary>' +
      '<label>' + icon('search', 13) + '<input data-design-edge-filter aria-label="Find an operation or endpoint" value="' + esc(edgeFilter) +
      '" placeholder="Find an operation or endpoint"></label><ol>' + matchingEdges.slice(0, edgeLimit).map(item =>
        '<li><button type="button" data-design-browse-edge="' + esc(item.id) + '"><strong>' +
        esc(nodeTitle(catalog, item.sourceId, design)) + ' → ' + esc(nodeTitle(catalog, item.targetId, design)) +
        '</strong><small>' + esc(item.operation || words(item.type)) + ' · ' + esc(words(item.state)) +
        '</small></button></li>').join('') + '</ol>' + (matchingEdges.length > edgeLimit
        ? '<button type="button" class="button" data-design-action="more-edges">Load ' +
          Math.min(30, matchingEdges.length - edgeLimit) + ' more</button>' : '') + '</details>';
    const lineageHtml = design.lineage ? '<p class="design-lineage"><strong>Alternative of</strong> <code>' +
      esc(design.lineage.parentDesignId) + '</code> · parent revision ' + esc(design.lineage.parentRevision) + '</p>' : '';
    const intentHtml = '<form data-design-form="intent" class="design-intent">' + lineageHtml +
      '<label class="design-field"><span>Author stage</span><select name="status">' +
      authorStageOptions(design.status) +
      '</select></label>' + field('Objective · verified as a requirement', 'objective', design.intent.objective, 3) +
      field('Reasoning', 'reasoning', design.intent.reasoning, 3) +
      field('Constraints', 'constraints', design.intent.constraints, 3) +
      field('Behaviour to preserve', 'preserve', design.intent.preserve, 3) +
      field('Outstanding questions', 'questions', design.intent.questions, 2) +
      field('Design scope', 'scope', design.intent.scope, 2) +
      field('Working notes', 'notes', design.intent.notes, 3) +
      (design.lineage ? field('Why this alternative exists', 'lineageRationale', design.lineage.rationale, 2) : '') +
      '<button class="button">Update design brief</button></form>';
    const readiness = design.status === 'draft' ? [] : designReadinessIssues(design);
    const readinessHtml = readiness.length
      ? '<aside class="design-warning" role="status"><strong>This design is marked ' + esc(words(design.status)) +
        ', but still needs decisions:</strong><ul>' + readiness.map(item => '<li>' + esc(item) + '</li>').join('') + '</ul></aside>'
      : '';
    const projectionWarning = projectionError
      ? '<aside class="design-projection-error" role="alert"><strong>Couldn’t update the diagram.</strong> ' +
        'Your design edits are still available. <button type="button" class="subtle-button" data-design-action="retry-projection">Retry</button>' +
        '<details><summary>Technical details</summary><code>' + esc(projectionError.message) + '</code></details></aside>'
      : '';
    const inspectorHtml = selectedNode ? nodeInspector(selectedNode, design, model().nodes) : selectedEdge
      ? designReferenceInspector(selectedEdge, catalog, design, referenceSelectionFor(selectedEdge), report,
        referenceViews.get(selectedEdge.id) ?? {})
      : '<section class="design-inspector-block"><h3>Proposed changes</h3>' + changesList(design, catalog) + '</section>';
    const sidebarLead = selectedNode || selectedEdge ? inspectorHtml + intentHtml : intentHtml + inspectorHtml;
    const selectionLabel = selectedNode?.name || selectedNode?.path || selectedEdge?.operation || 'Design';
    const searchStatus = current.search ? '<div class="design-search-status" role="status"><strong>' +
      (searchPage?.query === filter.trim() ? searchPage.loaded + ' of ' + searchPage.matched :
        current.search.matches + ' of ' + current.search.total) + ' matching modules loaded</strong> · ' +
      (current.search.neighbors === current.search.neighborTotal ? current.search.neighbors :
        current.search.neighbors + ' of ' + current.search.neighborTotal) + ' connected neighbors shown' +
      (searchPage?.query === filter.trim() && searchPage.nextOffset != null
        ? '<button type="button" class="subtle-button" data-design-action="more-search-nodes">Load more matches</button>' : '') +
      '<button type="button" class="subtle-button" data-design-action="clear-filter">Clear filter</button></div>' : '';
    host.innerHTML = '<section class="design-workspace' + (canvasExpanded ? ' canvas-expanded' : '') + '"><header class="design-header"><div>' +
      '<span class="design-eyebrow">' + icon('drafting-compass', 15) + 'Architecture Design Mode</span>' +
      '<input class="design-name" data-design-field="name" value="' + esc(design.name) + '" aria-label="Design name">' +
      '<small data-design-revision>Revision ' + design.revision + ' · Author stage ' + esc(authorStageLabel(design.status)) +
      (report?.evidenceVerdict ? ' · ' + esc(verificationTitle(report)) : '') + '</small></div>' +
      toolbar(session) + '</header>' +
      (session.recoveryWarning ? '<p class="design-warning" role="status">' + esc(session.recoveryWarning) + '</p>' : '') +
      readinessHtml + projectionWarning +
      '<div class="design-scope-bar"><nav aria-label="Design area">' +
      trail.map(item => '<button type="button" data-design-focus="' + esc(item.id) + '"' +
        (item.id === focus?.id ? ' aria-current="page"' : '') + '>' + esc(item.title ?? item.record?.name ?? item.id) + '</button>').join('<span>›</span>') +
      '</nav><div class="switcher"><button type="button" data-design-hierarchy="structural" aria-pressed="' +
      (hierarchy === 'structural') + '">Structure</button><button type="button" data-design-hierarchy="semantic" aria-pressed="' +
      (hierarchy === 'semantic') + '"' + (hasSemanticGroups() ? '' : ' disabled title="No agent-defined feature groups have been submitted yet."') +
      '>Features</button></div>' +
      (currentBase.otherAreaCount ? '<button type="button" class="subtle-button" data-design-action="overview-areas">' +
        (showAllAreas ? 'Show main areas' : 'Show all areas (+' + currentBase.otherAreaCount + ')') + '</button>' : '') +
      (currentBase.hiddenNodes && projectionLimit < 200
        ? '<button type="button" class="subtle-button" data-design-action="more-nodes">Show ' +
          Math.min(Number(options.nodeLimit) || 30, 200 - projectionLimit, currentBase.hiddenNodes) + ' more nodes</button>'
        : '') +
      '</div><div class="design-command-bar" data-tools-open="' + toolsExpanded + '"><div class="switcher">' +
      MODES.map(value => '<button type="button" data-design-mode="' + value + '" aria-pressed="' +
        (value === mode) + '" class="' + (value === mode ? 'chosen' : '') + '">' + esc(words(value)) +
        '</button>').join('') + '</div>' +
      '<button type="button" class="button design-small-tools" data-design-action="toggle-tools" aria-expanded="' +
      toolsExpanded + '">' + (toolsExpanded ? 'Hide tools' : 'Edit &amp; verify') + '</button>' +
      '<button type="button" class="button" data-design-action="undo"' + (session.canUndo ? '' : ' disabled') + '>' +
      icon('undo-2', 14) + 'Undo</button><button type="button" class="button" data-design-action="redo"' +
      (session.canRedo ? '' : ' disabled') + '>' + icon('redo-2', 14) + 'Redo</button>' +
      '<button type="button" class="button" data-design-action="add-module">' + icon('box', 14) + 'Add module</button>' +
      '<details class="design-edit-menu"><summary class="button">More edits</summary><div>' +
      '<button type="button" data-design-action="combine-modules"' + projectionDisabled + '>Combine modules</button>' +
      '<button type="button" data-design-action="add-dependency"' + projectionDisabled + '>' + icon('arrow-right', 14) + 'Add dependency</button></div></details>' +
      '<label class="design-search">' + icon('search', 14) + '<input data-design-filter aria-label="Find a module" value="' + esc(filter) +
      '" placeholder="Find a module" aria-describedby="design-search-help"></label><button type="button" class="button" data-design-action="rescan">' +
      icon('refresh-cw', 14) + 'Rescan & verify</button><button type="button" class="button" data-design-action="review-changes">' +
      icon('list-checks', 14) + 'Review changes</button><div class="design-handoff"><select aria-label="Prompt purpose" data-design-purpose>' +
      ['investigation', 'implementation', 'follow-up'].map(value => '<option value="' + value + '"' +
        (value === purpose ? ' selected' : '') + '>' + esc(words(value)) + '</option>').join('') +
      '</select><button type="button" class="button primary" data-design-action="prompt">' +
      icon('bot', 14) + 'Generate prompt</button></div></div><div class="design-main">' +
      '<nav class="design-jump" aria-label="Design reading position"><strong>' + esc(selectionLabel) + '</strong>' +
      '<button type="button" class="subtle-button" data-design-action="to-canvas">Map</button>' +
      '<button type="button" class="subtle-button" data-design-action="to-details">Details</button></nav>' +
      '<section class="design-canvas-panel">' +
      '<span id="design-search-help" class="visually-hidden">Searches module names, paths and identifiers. Matching modules and their connected neighbors remain visible.</span>' + searchStatus +
      '<div class="design-legend"><span><i class="neutral"></i>Existing</span><span><i class="added"></i>Added</span>' +
      '<span><i class="removed"></i>Removed</span><span><i class="redirected"></i>Redirected</span>' +
      '<span><i class="affected"></i>Needs routing</span>' +
      '<span><i class="proposed"></i>Proposed module</span><button type="button" class="subtle-button design-expand-canvas" data-design-action="toggle-canvas">' +
      (canvasExpanded ? 'Show details' : 'Expand canvas') + '</button><div class="design-zoom"><button type="button" data-design-action="zoom-out" aria-label="Zoom out">−</button>' +
      '<button type="button" data-design-action="fit" aria-label="Fit architecture">Fit</button><button type="button" data-design-action="zoom-in" aria-label="Zoom in">+</button>' +
      '<small>' + Math.round(zoom * 100) + '%</small></div></div><div class="design-canvas-scroll" tabindex="0" aria-label="Design canvas. Drag empty space to pan, or use the arrow keys.">' +
      '<div class="design-canvas-stage" style="width:' + Math.ceil(width * zoom) + 'px;height:' + Math.ceil(height * zoom) + 'px">' +
      '<div class="design-canvas" style="width:' + width + 'px;height:' + height + 'px;transform:scale(' + zoom + ')"><svg width="' + width +
      '" height="' + height + '" aria-label="' + esc(words(mode)) + ' architecture"><defs><marker id="design-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 10 5 0 10z"></path></marker></defs>' +
      wires + '</svg>' +
      current.nodes.map(node => renderDesignNode(node, positions[node.id], selectedBoundaries.has(node.id), flagged.get(node.id))).join('') +
      renderEndpointHandles(selectedEdge?.sourceId === selectedEdge?.targetId ? null : selectedEdge, positions, width, height, zoom) +
      '</div></div></div><div class="design-canvas-foot"><span>' + current.nodes.length + ' modules · ' +
      current.edges.length + ' of ' + current.allEdges.length + ' connections drawn' +
      (current.hiddenNodes ? ' · ' + current.hiddenNodes + ' modules outside this view' : '') +
      '</span><span>Moving a module changes its layout only.</span></div>' +
      (current.search && current.search.total === 0 ? '<div class="design-canvas-empty"><strong>No module matches “' +
        esc(current.search.query) + '”.</strong><span>The current design changes remain visible. Clear the filter or search another full path.</span>' +
        '<button type="button" class="button" data-design-action="clear-filter">Clear filter</button></div>' : '') + connectionBrowser +
      '</section><aside class="design-sidebar" tabindex="-1">' + sidebarLead +
      designGovernance(design, catalog, governedSelection, report) + designReportHtml(report, design, catalog) + designReconciliationHtml(report, catalog, current) +
      alternativeComparisonHtml(alternativeComparison) +
      promptHtml(prompt, agentRequest, purpose, session.dirty ? '' : session.filename) + '</aside></div></section>';
    if (report) connectEvidenceSearch(host, report, options.request);
    if (projectionError) {
      for (const panel of host.querySelectorAll('.design-canvas, .design-selection-inspector, .design-connection-browser'))
        panel.inert = true;
    }
    const viewport = host.querySelector('.design-canvas-scroll');
    if (viewport && design.layout.pan) {
      viewport.scrollLeft = design.layout.pan.x;
      viewport.scrollTop = design.layout.pan.y;
    }
  }

  function dialogTriggerSelector(kind, initial) {
    if (initial.id && kind.startsWith('edit-'))
      return '[data-design-select-change="' + CSS.escape(initial.id) + '"]';
    const actionName = ({
      module: 'add-module', dependency: 'add-dependency', redirect: 'redirect',
      remove: 'remove-references', preserve: 'preserve-references', responsibility: 'change-responsibility',
    })[kind];
    return actionName ? '[data-design-action="' + actionName + '"]' : '';
  }

  function restoreDialogFocus() {
    const previous = dialogReturnFocus;
    const selector = dialogReturnSelector;
    dialogReturnFocus = null;
    dialogReturnSelector = '';
    const target = previous?.isConnected ? previous : selector ? host.querySelector(selector) : null;
    target?.focus?.();
  }

  const popoverState = form => JSON.stringify([...new FormData(form).entries()]
    .map(([name, value]) => [name, String(value)]).sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv)));
  const popoverModified = () => {
    const form = host.querySelector('.design-popover');
    return Boolean(form && form.dataset.initialState !== undefined && popoverState(form) !== form.dataset.initialState);
  };

  function closePopover(restoreFocus = true, force = false) {
    const form = host.querySelector('.design-popover');
    if (form && !force && popoverModified() &&
        !window.confirm('Discard the unfinished architectural change? Your typed fields have not been added to the design.')) return false;
    form?.remove();
    host.querySelector('.design-popover-backdrop')?.remove();
    if (restoreFocus) restoreDialogFocus();
    else { dialogReturnFocus = null; dialogReturnSelector = ''; }
    return true;
  }

  function revealSelectionInspector() {
    const inspector = host.querySelector('.design-selection-inspector');
    if (!inspector) return;
    const sidebar = host.querySelector('.design-sidebar');
    if (sidebar) sidebar.scrollTop = 0;
    inspector.focus?.({ preventScroll: true });
  }

  function showForm(kind, initial = {}) {
    if (!closePopover(false)) return;
    dialogReturnFocus = host.contains(document.activeElement) ? document.activeElement : null;
    dialogReturnSelector = dialogTriggerSelector(kind, initial);
    const visibleNodes = model().nodes;
    const endpointCandidates = (query = '', selected = '') => {
      const localIds = new Set(visibleNodes.flatMap(node => [node.id, ...(node.fileIds ?? [])]));
      const index = catalogIndex(catalog);
      const proposed = (session.doc.modules ?? []).map(node => ({ ...node, kind: 'proposed-module' }));
      const lowered = query.trim().toLowerCase();
      let candidates = lowered
        ? [...index.searchableNodes.filter(item => item.text.includes(lowered)).map(item => item.node),
          ...proposed.filter(node => [node.name, node.path, node.id].some(value =>
            String(value ?? '').toLowerCase().includes(lowered)))]
        : [...localIds].map(id => index.nodeById.get(id)).filter(Boolean).concat(proposed);
      candidates = [...new Map(candidates.map(node => [node.id, node])).values()].slice(0, 30);
      const selectedNode = index.nodeById.get(selected) ?? proposed.find(node => node.id === selected);
      if (selectedNode && !candidates.some(node => node.id === selected)) candidates.unshift(selectedNode);
      return candidates;
    };
    const endpoint = (label, name, selected, keep) => '<label>' + label +
      '<input type="search" data-design-endpoint-search="' + name + '" placeholder="' +
      (options.searchCatalog ? 'Search the whole repository' : 'Search loaded architecture') + '">' +
      '<small data-design-endpoint-status="' + name + '">' +
      (options.searchCatalog ? 'Search includes areas, files, and declarations not yet opened.' : 'Search is limited to the loaded architecture.') + '</small>' +
      '<select name="' + name + '" data-design-endpoint-select="' + name + '">' +
      designEndpointOptions(endpointCandidates('', selected), selected, keep) + '</select></label>' +
      '<div class="design-actions" data-endpoint-pages="' + name + '">' +
      '<button type="button" class="subtle-button" data-endpoint-page="previous" hidden>Previous</button>' +
      '<button type="button" class="subtle-button" data-endpoint-page="next">Browse all endpoints</button></div>';
    const referenceChoices = (initial.refIds ?? []).length
      ? '<fieldset class="design-reference-list"><legend>Selected underlying references</legend>' +
        initial.refIds.map(id => {
          const ref = originalRef(catalog, session.doc, id);
          return '<label><input type="checkbox" name="refId" value="' + esc(id) + '" checked><span><strong>' +
            esc(ref ? dependencyReferenceLabel(ref) : id) + '</strong><small>' +
            esc(ref ? `${dependencyRoute(ref, {
              source: nodeTitle(catalog, ref.sourceId, session.doc),
              target: nodeTitle(catalog, ref.targetId, session.doc) || ref.specifier,
            })}` : '') +
            '</small></span></label>';
        }).join('') + '</fieldset>'
      : '';
    let content;
    const moduleAction = ['retire-module','discard-module','combine-modules'].includes(kind);
    const titleFor = id => nodeTitle(catalog,id,session.doc);
    if (moduleAction) content = moduleActionFields(kind,initial,titleFor,session.doc);
    else if (kind === 'insert-module') {
      content = '<p class="design-help"><strong>Affected operations</strong><br>' +
        esc((initial.affected ?? []).join(', ') || 'Selected references') + '</p>' +
        '<p class="design-help"><strong>Stays direct</strong><br>' +
        esc((initial.preserved ?? []).join(', ') || 'No other operation on this connection') + '</p>' +
        referenceChoices +
        '<input type="hidden" name="sourceId" value="' + esc(initial.sourceId) + '">' +
        '<input type="hidden" name="targetId" value="' + esc(initial.targetId) + '">' +
        '<label>Name<input name="name" required autofocus placeholder="Order Service"></label>' +
        '<label>Expected repository path<input name="path" placeholder="services/order-service"></label>' +
        '<label>Responsibility<textarea name="responsibility" rows="3" required></textarea></label>' +
        '<label>Reason for this route<textarea name="description" rows="2"></textarea></label>' +
        '<p class="design-help">Cthru will record both legs as draft intentions. The new leg stays “unknown” until source evidence establishes its mechanism and contract.</p>';
    } else if (kind === 'module') {
      const parents = model().nodes.filter(node => PARENT_KINDS.has(node.kind));
      content = '<label>Name<input name="name" required autofocus></label>' +
        '<label>Expected repository path<input name="path" placeholder="packages/order-service"></label>' +
        '<label>Parent area<select name="parentId">' + designEndpointOptions(parents) + '</select></label>' +
        '<label>Responsibility<textarea name="responsibility" rows="3"></textarea></label>' +
        '<label>Notes<textarea name="notes" rows="2"></textarea></label>';
    } else if (kind === 'responsibility' || kind === 'edit-responsibility') {
      const proposed = session.doc.modules.map(node => ({ ...node, kind: 'proposed-module' }));
      const eligibleKinds = new Set(['repository','package','component','directory','group','file','symbol','proposed-module']);
      const owners = [...new Map([...proposed, ...model().nodes, ...catalog.nodes]
        .filter(node => eligibleKinds.has(node.kind)).map(node => [node.id, node])).values()];
      content = (kind === 'edit-responsibility' ? '<input type="hidden" name="id" value="' + esc(initial.id) + '">' : '') +
        '<label>Responsible module<select name="sourceId">' +
        designEndpointOptions(owners, initial.sourceId ?? initial.nodeId ?? '') +
        '</select></label><label>Responsibility<textarea name="description" rows="4" required>' +
        esc(initial.description ?? '') + '</textarea></label>';
    } else if (['remove', 'edit-remove', 'preserve', 'edit-preserve'].includes(kind)) {
      content = (kind.startsWith('edit-') ? '<input type="hidden" name="id" value="' + esc(initial.id) + '">' : '') + referenceChoices +
        '<p class="design-help">' + (kind.endsWith('preserve') ? 'Keep the direct route for ' : 'Remove ') + (initial.refIds?.length ?? 0) + ' selected underlying reference' +
        (initial.refIds?.length === 1 ? '' : 's') + '.</p>' +
        '<label>Reason<textarea name="description" rows="3">' + esc(initial.description ?? '') + '</textarea></label>' +
        '<label>Constraints<textarea name="constraints" rows="2">' + esc(initial.constraints ?? '') + '</textarea></label>' +
        '<label>Behaviour to preserve<textarea name="preserve" rows="3">' + esc(initial.preserve ?? '') + '</textarea></label>';
    } else {
      const editing = kind === 'edit-change';
      const redirect = kind === 'redirect' || (editing && initial.kind === 'redirect');
      const sourceValue = kind === 'redirect' || (redirect && !hasOwn(initial, 'sourceId')) ? '__keep__' : initial.sourceId;
      const targetValue = kind === 'redirect' || (redirect && !hasOwn(initial, 'targetId')) ? '__keep__' : initial.targetId;
      content = (editing ? '<input type="hidden" name="id" value="' + esc(initial.id) + '">' : '') + referenceChoices +
        endpoint('Source', 'sourceId', sourceValue, redirect) +
        endpoint('Target', 'targetId', targetValue, redirect) +
        '<label>Type<select name="type">' + TYPES.map(type => '<option value="' + esc(type) + '"' +
        (type === (initial.type ?? 'unknown') ? ' selected' : '') + '>' + esc(dependencyTypeLabel({ type })) + '</option>').join('') +
        '</select></label><label>Operation<input name="operation" value="' + esc(initial.operation ?? '') +
        '"></label><label>Purpose<textarea name="description" rows="3">' + esc(initial.description ?? '') +
        '</textarea></label><label>Inputs<textarea name="inputs" rows="2" placeholder="Describe the expected input">' + esc(initial.inputs ?? '') + '</textarea></label>' +
        '<label>Outputs<textarea name="outputs" rows="2" placeholder="Describe the expected output">' + esc(initial.outputs ?? '') + '</textarea></label>' +
        '<label>Effects<textarea name="effects" rows="2" placeholder="Describe relevant side effects">' + esc(initial.effects ?? '') + '</textarea></label>' +
        '<label>Errors<textarea name="errors" rows="2" placeholder="Describe error behavior">' + esc(initial.errors ?? '') + '</textarea></label>' +
        '<label>Constraints<textarea name="constraints" rows="2">' + esc(initial.constraints ?? '') + '</textarea></label>' +
        '<label>Behaviour to preserve<textarea name="preserve" rows="2">' + esc(initial.preserve ?? '') + '</textarea></label>';
    }
    const moduleTitles = {'retire-module':'Plan module removal','discard-module':'Delete draft module',
      'combine-modules':'Combine modules','insert-module':'Insert module on selected route'};
    const title = moduleTitles[kind] || (kind === 'module' ? 'Proposed module' : kind === 'redirect' ? 'Redirect references' :
      kind === 'remove' || kind === 'edit-remove' ? 'Remove selected references' :
      kind === 'preserve' || kind === 'edit-preserve' ? 'Keep selected dependencies direct' :
      kind === 'responsibility' || kind === 'edit-responsibility' ? 'Change responsibility' :
      kind === 'edit-change' ? 'Edit architectural change' : 'Proposed dependency');
    const titleId = uid('design-dialog-title');
    host.insertAdjacentHTML('beforeend', '<div class="design-popover-backdrop" data-design-action="cancel-form" aria-hidden="true"></div>' +
      '<form class="design-popover" role="dialog" aria-modal="true" aria-labelledby="' + esc(titleId) + '" data-design-form="' +
      (kind === 'module' ? 'new-module' : kind) + '"><h3 id="' + esc(titleId) + '">' + esc(title) + '</h3>' +
      '<p class="design-help">Choose Add or Update to include these fields in the design. Cancel leaves the saved design unchanged.</p>' +
      content + '<div><button class="button primary">' + (moduleTitles[kind] || (kind.startsWith('edit-') ? 'Update change' :
        kind === 'redirect' ? 'Redirect' : kind === 'remove' ? 'Remove references' : 'Add change')) +
      '</button><button type="button" class="button" data-design-action="cancel-form">Cancel</button></div></form>');
    const dialog = host.querySelector('.design-popover');
    if (kind === 'combine-modules') {
      const proposed = session.doc.modules.map(n => ({...n,kind:'proposed-module'}));
      const candidates = [...proposed,...visibleNodes,...catalog.nodes];
      const lookup = options.searchCatalog && (async (query,offset) => {
        const result = await options.searchCatalog(query,30,offset,true);
        if (dialog.isConnected && result.catalog) catalog = mergeCatalog(catalog,result.catalog);
        const byId=catalogIndex(catalog).nodeById;
        return {nodes:result.ids.map(id=>byId.get(id)).filter(Boolean),total:result.matched,nextOffset:result.nextOffset};
      });
      bindModulePicker(dialog,candidates,initial,id=>{
        const n = catalogIndex(catalog).nodeById.get(id) || proposed.find(node=>node.id===id);
        return n ? [n.name,n.kind==='proposed-module'?'draft':n.kind,n.path].filter(Boolean).join(' · ') : titleFor(id);
      },lookup);
    }
    if (dialog) dialog.dataset.initialState = popoverState(dialog);
    dialog?.querySelector('[autofocus],input:not([type="hidden"]),textarea,select,button')?.focus?.();
  }

  async function updateReconciliationSearch(input, direction = '') {
    if (!options.searchReconciliation) return;
    const id = input.dataset.designReconciliationSearch;
    const kind = input.dataset.reconciliationKind;
    const select = host.querySelector('[data-design-binding="' + CSS.escape(id) + '"]');
    const status = host.querySelector('[data-design-reconciliation-status="' + CSS.escape(id) + '"]');
    if (!select || !status) return;
    const query = input.value.trim();
    const old = reconciliationPages.get(id);
    const history = old?.query === query ? [...old.history] : [];
    let cursor = null;
    if (direction === 'previous') cursor = history.pop() ?? null;
    else if (direction === 'next' && old?.nextCursor) {
      history.push(old.cursor);
      cursor = old.nextCursor;
    }
    const page = { query, kind, cursor, history, nextCursor: null };
    reconciliationPages.set(id, page);
    const request = { query, kind, page };
    reconciliationSearches.set(input, request);
    status.textContent = 'Searching the whole repository…';
    if (!direction) await new Promise(resolve => setTimeout(resolve, 160));
    if (!input.isConnected || reconciliationSearches.get(input) !== request) return;
    try {
      const result = await options.searchReconciliation(kind, request.query, 30, cursor);
      if (!input.isConnected || reconciliationSearches.get(input) !== request) return;
      page.nextCursor = result.nextCursor;
      if (result.catalog) catalog = mergeCatalog(catalog, result.catalog);
      lastModel = null;
      const index = catalogIndex(catalog);
      const choices = kind === 'node'
        ? result.ids.map(candidateId => index.nodeById.get(candidateId)).filter(Boolean).map(node => ({
          id: node.id,
          label: (node.name ?? node.path ?? node.id) + ' · ' + words(node.kind) + (node.path ? ' · ' + node.path : ''),
        }))
        : [...new Map(result.ids.flatMap(candidateId => {
          const bindings = (catalog.refs ?? []).filter(ref => ref.id.startsWith(candidateId + ':binding:'));
          return bindings.length ? bindings : [index.refById.get(candidateId)];
        }).filter(Boolean).map(ref => [ref.id, ref])).values()].map(ref => ({
          id: ref.id, label: `${dependencyReferenceLabel(ref)} · ${dependencyRoute(ref)}`,
        }));
      const prior = select.value;
      select.innerHTML = '<option value="">Choose ' + kind + '</option>' + choices.map(choice =>
        '<option value="' + esc(choice.id) + '"' + (choice.id === prior ? ' selected' : '') + '>' +
        esc(choice.label) + '</option>').join('');
      const pager = host.querySelector('[data-design-reconciliation-pages="' + CSS.escape(id) + '"]');
      const previous = pager?.querySelector('[data-design-reconciliation-page="previous"]');
      const next = pager?.querySelector('[data-design-reconciliation-page="next"]');
      if (previous) previous.hidden = !history.length;
      if (next) next.hidden = !result.nextCursor;
      status.textContent = 'Candidate page ' + (history.length + 1) + ' · ' + choices.length + ' shown · ' +
        result.matched + ' repository matches.';
    } catch (error) {
      if (input.isConnected && reconciliationSearches.get(input) === request)
        status.textContent = 'Repository search unavailable. Loaded candidates remain available.';
      options.onNotice?.(error.message);
    }
  }

  async function updateEndpointSearch(input, direction) {
    const field = CSS.escape(input.dataset.designEndpointSearch);
    const select = host.querySelector('[data-design-endpoint-select="' + field + '"]');
    if (!select) return;
    const query = input.value.trim().toLowerCase();
    const status = host.querySelector('[data-design-endpoint-status="' + field + '"]');
    const pager = host.querySelector('[data-endpoint-pages="' + field + '"]');
    const previous = pager.querySelector('[data-endpoint-page=previous]');
    const next = pager.querySelector('[data-endpoint-page=next]');
    const old = endpointPages.get(input);
    const history = direction && old?.query === query ? [...old.history] : [];
    let offset = 0;
    if (direction === 'previous') offset = history.pop() ?? 0;
    if (direction === 'next' && old?.next != null) { history.push(old.offset); offset = old.next; }
    const page = { query, offset, history, next: null };
    endpointPages.set(input, page);
    const active = () => input.isConnected && endpointPages.get(input) === page;
    const allProposed = session.doc.modules.map(node => ({ ...node, kind: 'proposed-module' }));
    const proposed = allProposed.filter(node => [node.name, node.path, node.id].some(value =>
      String(value ?? '').toLowerCase().includes(query)));
    const size = 30;
    const renderCandidates = (rows, total) => {
      const candidates = [...rows];
      const selected = select.value;
      const selectedNode = catalogIndex(catalog).nodeById.get(selected) ?? allProposed.find(node => node.id === selected);
      if (selectedNode && !candidates.some(node => node.id === selected)) candidates.unshift(selectedNode);
      const keep = [...select.options].some(option => option.value === '__keep__');
      select.innerHTML = designEndpointOptions(candidates, selected, keep);
      const end = offset + rows.length;
      page.next = end < total && rows.length ? end : null;
      previous.hidden = !history.length;
      next.hidden = page.next === null;
      next.textContent = 'Next';
      status.textContent = total
        ? `${offset + 1}–${end} of ${total} ${options.searchCatalog ? 'repository' : 'loaded'} match${total === 1 ? '' : 'es'}`
        : 'No matching endpoint.';
    };
    const local = () => [...proposed, ...catalogIndex(catalog).searchableNodes
      .filter(item => item.text.includes(query)).map(item => item.node)];
    // Show known candidates immediately while the first server page is in flight.
    if (!direction || !options.searchCatalog) {
      const candidates = local();
      renderCandidates(candidates.slice(offset, offset + size), candidates.length);
    }
    if (!options.searchCatalog) return;
    previous.disabled = next.disabled = true;
    status.textContent = 'Searching the whole repository…';
    if (!direction) await new Promise(resolve => setTimeout(resolve, 160));
    if (!active()) return;
    try {
      const draftPage = proposed.slice(offset, offset + size);
      const remaining = size - draftPage.length;
      const result = await options.searchCatalog(query, Math.max(1, remaining), Math.max(0, offset - proposed.length));
      if (!active()) return;
      if (result.catalog) catalog = mergeCatalog(catalog, result.catalog);
      lastModel = null;
      const index = catalogIndex(catalog);
      const rows = result.ids.slice(0, remaining).map(id => index.nodeById.get(id)).filter(Boolean);
      renderCandidates([...draftPage, ...rows], proposed.length + result.matched);
    } catch (error) {
      if (!active()) return;
      const candidates = local();
      renderCandidates(candidates.slice(offset, offset + size), candidates.length);
      status.textContent = 'Repository search unavailable. Showing loaded endpoints only.';
      options.onNotice?.(error.message);
    } finally {
      if (active()) previous.disabled = next.disabled = false;
    }
  }

  function commitPendingEditorFields(group = null) {
    if (!session.doc) return false;
    const read = (form, name) => form?.elements?.namedItem(name)?.value ?? '';
    const intent = host.querySelector('form[data-design-form="intent"]');
    const moduleForm = host.querySelector('form[data-design-form="module"]');
    const governanceForm = host.querySelector('form[data-design-form="governance"]');
    const name = host.querySelector('[data-design-field="name"]')?.value?.trim();
    const changed = session.edit(design => {
      const before = JSON.stringify([design.name, design.status, design.intent, design.modules, design.lineage, design.governance]);
      if (name) design.name = name;
      if (intent) {
        design.status = read(intent, 'status');
        for (const field of ['objective', 'reasoning', 'constraints', 'preserve', 'questions', 'scope', 'notes']) {
          const text = read(intent, field);
          if ((design.intent[field] ?? '') !== text) design.intent[field] = text;
        }
        if (design.lineage && (design.lineage.rationale ?? '') !== read(intent, 'lineageRationale'))
          design.lineage.rationale = read(intent, 'lineageRationale');
      }
      if (moduleForm) {
        const module = design.modules.find(item => item.id === read(moduleForm, 'id'));
        if (module) {
          module.name = read(moduleForm, 'name').trim() || module.name;
          for (const field of ['responsibility','notes']) {
            const text = read(moduleForm, field);
            if ((module[field] ?? '') !== text) module[field] = text;
          }
          const path = read(moduleForm, 'path').trim();
          if (path) module.path = path;
          else delete module.path;
          const parentId = read(moduleForm, 'parentId');
          if (parentId) {
            module.parentId = parentId;
            captureBaseline(design, catalog, [parentId]);
          } else delete module.parentId;
        }
      }
      if (governanceForm) applyDesignGovernance(design, governanceForm, catalog);
      if (JSON.stringify([design.name, design.status, design.intent, design.modules, design.lineage, design.governance]) !== before)
        design.verification = { implementedIds: [], results: [] };
    }, group);
    if (changed) {
      clearDerived();
      host.querySelector('.design-report')?.remove();
      host.querySelector('.design-prompt')?.remove();
      const label = host.querySelector('[data-design-revision]');
      if (label) label.textContent = 'Revision ' + session.doc.revision + ' · Author stage ' + authorStageLabel(session.doc.status);
      updateFileControls();
    }
    return changed;
  }

  function requireClosedChangeForm() {
    if (host.querySelector('.design-popover'))
      throw new Error('Add or cancel the open architectural change before saving, opening another design, or generating a prompt.');
  }

  async function openDocument(native, file) {
    requireClosedChangeForm();
    const opened = await withCompatibilityCheck(() => native ? session.open() : session.importFile(file));
    if (!opened) return false;
    restoreEditorState();
    render();
    await extendCatalog();
    await verifyActiveDesign();
    return true;
  }

  async function action(name) {
    if (name === 'new') {
      requireClosedChangeForm();
      if (session.replace(newDesign(catalog, (catalog.repository?.name ?? 'Repository') + ' architecture'))) {
        restoreEditorState(); render();
      }
    } else if (name === 'open' || name === 'import') return openDocument(name === 'open');
    else if (name === 'save') { requireClosedChangeForm(); commitPendingEditorFields(); if (await session.save(false)) { prompt = ''; agentRequest = ''; render(); } }
    else if (name === 'save-as') { requireClosedChangeForm(); commitPendingEditorFields(); if (await session.save(true)) { clearDerived(); render(); } }
    else if (name === 'duplicate') { requireClosedChangeForm(); commitPendingEditorFields(); if (await session.duplicate()) { restoreEditorState(); render(); } }
    else if (name === 'compare-file') { requireClosedChangeForm(); commitPendingEditorFields(); chooseAlternativeFile(); }
    else if (name === 'close-comparison') { alternativeComparison = null; render(); }
    else if (name === 'retry-projection') {
      projectionError = null; lastModel = null; render();
    }
    else if (name === 'export') { requireClosedChangeForm(); commitPendingEditorFields(); await session.exportFile(); options.onNotice?.('Download requested. Check your downloads for this revision.'); }
    else if (name === 'close') { requireClosedChangeForm(); commitPendingEditorFields(); if (session.close()) { clearDerived(); render(); } }
    else if (name === 'undo') {
      if (session.undo()) { clearDerived(); restoreEditorState(false); }
      render();
    }
    else if (name === 'redo') {
      if (session.redo()) { clearDerived(); restoreEditorState(false); }
      render();
    }
    else if (name === 'more-edges') { edgeLimit += 30; render(); }
    else if (name === 'more-search-nodes') {
      await extendSearch(filter, searchPage?.nextOffset ?? 0, searchGeneration);
      render();
    }
    else if (name === 'clear-filter') {
      filter = '';
      searchPage = null;
      searchGeneration++;
      render();
      host.querySelector('[data-design-filter]')?.focus();
    }
    else if (name === 'more-nodes') {
      projectionLimit = Math.min(200, projectionLimit + (Number(options.nodeLimit) || 30));
      await extendCatalog();
      render();
    }
    else if (name === 'to-canvas' || name === 'to-details') {
      if (name === 'to-details' && canvasExpanded) { canvasExpanded = false; render(); }
      const destination = host.querySelector(name === 'to-canvas' ? '.design-canvas-scroll' : '.design-sidebar');
      destination.focus({ preventScroll: true });
      destination.scrollIntoView({ block: 'start' });
    }
    else if (name === 'toggle-tools') {
      toolsExpanded = !toolsExpanded;
      host.querySelector('.design-command-bar').dataset.toolsOpen = String(toolsExpanded);
      const toggle = host.querySelector('.design-small-tools');
      toggle.textContent = toolsExpanded ? 'Hide tools' : 'Edit & verify';
      toggle.setAttribute('aria-expanded', String(toolsExpanded));
    }
    else if (name === 'toggle-canvas') { canvasExpanded = !canvasExpanded; render(); }
    else if (name === 'zoom-in') {
      zoom = Math.min(1.6, Math.round((zoom + .1) * 10) / 10);
      present(design => { design.layout.zoom = zoom; });
    }
    else if (name === 'zoom-out') {
      zoom = Math.max(minimumZoom(), Math.round((zoom - .1) * 10) / 10);
      present(design => { design.layout.zoom = zoom; });
    }
    else if (name === 'fit') {
      const viewport = host.querySelector('.design-canvas-scroll');
      if (viewport) zoom = Math.max(minimumZoom(), Math.min(1, (viewport.clientWidth - 24) / graphSize.width,
        (viewport.clientHeight - 24) / graphSize.height));
      session.editPresentation(design => { design.layout.zoom = zoom; design.layout.pan = { x: 0, y: 0 }; });
      render();
      host.querySelector('.design-canvas-scroll')?.scrollTo?.({ left: 0, top: 0 });
      if (selectedNodeId || selectedEdgeId) revealSelectionInspector();
    }
    else if (name === 'select-all-references' || name === 'clear-references' || name === 'use-visible-references') {
      const item = model().allEdges.find(edge => edge.id === selectedEdgeId);
      if (!item) return;
      const visible = name === 'use-visible-references'
        ? [...host.querySelectorAll('.design-reference-row input[name="design-ref"]')].map(input => input.value)
        : [];
      const all = edgeReferenceValues(item);
      if (name === 'select-all-references' && all.length > MAX_EXPLICIT_REFERENCE_SELECTION)
        return options.onNotice?.(`Choose a narrower search or page. A single change can select at most ${MAX_EXPLICIT_REFERENCE_SELECTION} references.`);
      const next = name === 'select-all-references' ? all
        : name === 'use-visible-references' ? visible : [];
      referenceSelections.set(item.id, new Set(next));
      render();
      revealSelectionInspector();
    }
    else if (name === 'add-module') showForm('module');
    else if (name === 'insert-module') {
      const item = model().allEdges.find(edge => edge.id === selectedEdgeId);
      const refIds = checkedRefs();
      if (!item || !refIds.length) return options.onNotice?.('Select at least one operation to route through the new module.');
      if (!confirmHiddenReferenceSelection()) return;
      if (!preflightReferenceSelection(refIds, { parallel: true, change: { kind: 'insert-module' } })) return;
      const selected = refIds.map(id => originalRef(catalog, session.doc, id)).filter(Boolean);
      const sourceIds = unique(selected.map(ref => ref.sourceId));
      const targetIds = unique(selected.map(ref => ref.targetId));
      if (sourceIds.length !== 1 || targetIds.length !== 1 || !targetIds[0])
        return options.onNotice?.('Insert a module on references that share one established source and target.');
      const affected = selected.map(ref => ref.operation || dependencyReferenceLabel(ref));
      const preserved = edgeReferenceValues(item).filter(id => !refIds.includes(id))
        .map(id => originalRef(catalog, session.doc, id))
        .filter(Boolean).map(ref => ref.operation || dependencyReferenceLabel(ref));
      showForm('insert-module', {
        refIds, sourceId: sourceIds[0], targetId: targetIds[0], affected, preserved,
      });
    }
    else if (name === 'combine-modules') showForm('combine-modules',{
      moduleIds:model().nodes.some(n=>n.id===selectedNodeId && isModuleBoundary(n)) ? [selectedNodeId] : [],
    });
    else if (name === 'retire-module') showForm('retire-module',{nodeId:selectedNodeId});
    else if (name === 'add-dependency') showForm('dependency');
    else if (name === 'cancel-form') {
      if (!closePopover()) return;
      if (selectedEdgeId) { render(); revealSelectionInspector(); }
    }
    else if (name === 'close-prompt') { prompt = ''; render(); }
    else if (name === 'redirect') {
      const item = model().allEdges.find(edge => edge.id === selectedEdgeId);
      const selectedRefIds = checkedRefs();
      if (!selectedRefIds.length) return options.onNotice?.('Select at least one reference to redirect.');
      if (!confirmHiddenReferenceSelection()) return;
      if (!preflightReferenceSelection(selectedRefIds, { parallel: true, change: { kind: 'redirect' } })) return;
      const refs = selectedRefIds.map(id => originalRef(catalog, session.doc, id)).filter(Boolean);
      const operations = unique(refs.map(ref => ref.operation).filter(Boolean));
      showForm('redirect', {
        ...(item ?? {}),
        refIds: selectedRefIds,
        operation: operations.length === 1 ? operations[0] : '',
      });
    } else if (name === 'preserve-references') {
      const refIds = checkedRefs();
      if (!refIds.length) options.onNotice?.('Select at least one reference to keep direct.');
      else if (confirmHiddenReferenceSelection() && preflightReferenceSelection(refIds,
        { change: { kind: 'preserve' } })) showForm('preserve', {refIds});
    } else if (name === 'remove-references') {
      const item = model().allEdges.find(edge => edge.id === selectedEdgeId);
      const refIds = checkedRefs();
      if (!item || !refIds.length) options.onNotice?.('Select at least one reference to remove.');
      else if (confirmHiddenReferenceSelection() && preflightReferenceSelection(refIds,
        { parallel: true, change: { kind: 'remove' } })) showForm('remove', {
        refIds,
        description: 'Remove selected ' + words(item.type) + (refIds.length === 1 ? ' reference' : ' references'),
      });
    } else if (name === 'remove-module') {
      showForm('discard-module',{nodeId:selectedNodeId});
    } else if (name === 'change-responsibility') showForm('responsibility', { sourceId: selectedNodeId });
    else if (name === 'rescan') {
      requireClosedChangeForm();
      commitPendingEditorFields();
      if (options.rescan) await options.rescan();
      if (dead) return;
      catalog = await (options.loadCatalog
        ? options.loadCatalog(focus?.id ?? 'repository', hierarchy, showAllAreas, session.doc, projectionLimit,
          undefined, selectionPinId)
        : options.request('design-catalog'));
      await verifyActiveDesign(true);
    } else if (name === 'review-changes') {
      requireClosedChangeForm();
      commitPendingEditorFields();
      if (options.reviewDesign) await options.reviewDesign(
        session.doc,
        confirmedComparisons.has(comparisonKey(session.doc)),
      );
      else await verifyActiveDesign();
    } else if (name === 'overview-areas') {
      showAllAreas = !showAllAreas;
      await extendCatalog();
      render();
    } else if (name === 'confirm-repository') {
      checkDocument(session.doc);
      await verifyActiveDesign();
    } else if (name === 'prompt' || name === 'follow-up') {
      requireClosedChangeForm();
      if (name === 'follow-up') purpose = 'follow-up';
      commitPendingEditorFields();
      const requested = session.doc;
      checkDocument(requested);
      const response = await options.request('design-prompt', { design: requested, purpose, filename: session.dirty ? '' : session.filename,
        confirmRepository: confirmedComparisons.has(comparisonKey(requested)) });
      if (dead || session.doc !== requested) return;
      prompt = response.prompt;
      agentRequest = response.agentRequest ?? '';
      render();
      host.querySelector('.design-prompt textarea')?.focus();
    } else if (name === 'checkpoint') {
      if (!report || report.reconciliation?.compatible === false) throw new Error('Verify this design against its intended checkout first.');
      session.edit(design => { design.verification = verificationCheckpoint(design, report); });
      render();
    } else if (name === 'copy-prompt') {
      if (!prompt) return;
      await navigator.clipboard.writeText(prompt);
      options.onNotice?.('Implementation prompt copied.');
    } else if (name === 'copy-agent-request') {
      if (!agentRequest) return;
      await navigator.clipboard.writeText(agentRequest);
      options.onNotice?.('Prompt-refinement request copied.');
    }
  }

  const onClick = event => keepKeyboardFocus(event, host, () => activate(event))
    .catch(error => options.onNotice?.(error.message));
  const activate = async event => {
    selectionGeneration++;
    const planCommand = event.target.closest('[data-plan-command]');
    if (planCommand) {
      const item = model().allEdges.find(edge => edge.id === selectedEdgeId);
      if (!item) return;
      const selected = new Set([planCommand.dataset.refId]);
      referenceSelections.set(item.id, selected);
      for (const box of host.querySelectorAll('input[name="design-ref"]'))
        box.checked = selected.has(box.value);
      return action(planCommand.dataset.planCommand === 'preserve' ? 'preserve-references' : 'redirect');
    }
    const operation = event.target.closest('[data-plan-id]');
    if (operation) {
      const item = model().allEdges.find(edge => edge.id === selectedEdgeId);
      if (!item) return;
      const boxes = [...host.querySelectorAll('input[name="design-ref"]')];
      const selected = boxes.find(box => box.value === operation.dataset.planId);
      if (!selected) return;
      referenceSelections.set(item.id, new Set([selected.value]));
      for (const box of boxes) box.checked = box === selected;
      selected.dispatchEvent(new Event('change', { bubbles: true }));
      selected.focus();
      return;
    }
    const reconciliationPage = event.target.closest('[data-design-reconciliation-page]');
    if (reconciliationPage) {
      const id = reconciliationPage.closest('[data-design-reconciliation-pages]')?.dataset.designReconciliationPages;
      const input = id && host.querySelector('[data-design-reconciliation-search="' + CSS.escape(id) + '"]');
      if (input) await updateReconciliationSearch(input, reconciliationPage.dataset.designReconciliationPage);
      return;
    }
    const page = event.target.closest('[data-endpoint-page]');
    if (page) {
      const field = page.closest('[data-endpoint-pages]').dataset.endpointPages;
      const input = host.querySelector('[data-design-endpoint-search="' + CSS.escape(field) + '"]');
      await updateEndpointSearch(input, page.dataset.endpointPage);
      return;
    }
    const referenceGroup = event.target.closest('[data-design-reference-group-kind]');
    if (referenceGroup && !referenceGroup.disabled) {
      const item = model().allEdges.find(edge => edge.id === selectedEdgeId);
      if (!item) return;
      const groups = designReferenceGroups(item, designReferenceEntries(item, catalog, session.doc));
      const file = groups.find(group => group.key === referenceGroup.dataset.designReferenceGroupFile ||
        (referenceGroup.dataset.designReferenceGroupKind === 'file' &&
          group.key === referenceGroup.dataset.designReferenceGroupKey));
      const ids = referenceGroup.dataset.designReferenceGroupKind === 'file'
        ? file?.referenceIds ?? []
        : file?.statements.find(statement => statement.key === referenceGroup.dataset.designReferenceGroupKey)?.referenceIds ?? [];
      const selected = referenceSelectionFor(item);
      const combined = new Set([...selected, ...ids]);
      if (combined.size > MAX_EXPLICIT_REFERENCE_SELECTION)
        return options.onNotice?.(`This group would select ${combined.size} editable occurrences. Choose individual rows or a smaller group.`);
      referenceSelections.set(item.id, combined);
      render();
      revealSelectionInspector();
      return;
    }
    const referencePage = event.target.closest('[data-design-reference-page]');
    if (referencePage) {
      const item = model().allEdges.find(edge => edge.id === selectedEdgeId);
      if (!item || referencePage.disabled) return;
      const current = referenceViews.get(item.id) ?? { query: '', page: 0 };
      referenceViews.set(item.id, {
        ...current,
        page: Math.max(0, (Number(current.page) || 0) +
          (referencePage.dataset.designReferencePage === 'next' ? 1 : -1)),
      });
      render();
      host.querySelector('[data-design-reference-filter]')?.focus({ preventScroll: true });
      return;
    }
    const source = event.target.closest('[data-design-source]');
    if (source) {
      try {
        await options.onSource?.(
          source.dataset.designSource,
          Number(source.dataset.line) || 1,
          Number(source.dataset.end) || Number(source.dataset.line) || 1,
        );
      } catch (error) { options.onNotice?.(error.message); }
      return;
    }
    if (event.target.closest('button') && !event.target.closest('.design-popover'))
      commitPendingEditorFields();
    const trigger = event.target.closest('[data-design-action]');
    if (trigger) {
      try { await action(trigger.dataset.designAction); }
      catch (error) { options.onNotice?.(error.message); }
      return;
    }
    const modeButton = event.target.closest('[data-design-mode]');
    if (modeButton) {
      mode = modeButton.dataset.designMode;
      selectedNodeId = selectedEdgeId = '';
      present(design => { design.layout.mode = mode; });
      return;
    }
    const hierarchyButton = event.target.closest('[data-design-hierarchy]');
    if (hierarchyButton) {
      hierarchy = hierarchyButton.dataset.designHierarchy;
      selectedNodeId = selectedEdgeId = '';
      try { await extendCatalog(); }
      catch (error) { options.onNotice?.(error.message); }
      render();
      return;
    }
    const focusButton = event.target.closest('[data-design-focus]');
    if (focusButton) {
      const next = options.idx?.getAny?.(focusButton.dataset.designFocus);
      if (next) focus = next;
      selectedNodeId = selectedEdgeId = '';
      present(design => { design.layout.focusId = focus?.id ?? 'repository'; });
      try { await extendCatalog(); render(); }
      catch (error) { options.onNotice?.(error.message); }
      return;
    }
    const node = event.target.closest('[data-design-select-node]');
    if (node) {
      selectedNodeId = node.dataset.designSelectNode;
      selectedEdgeId = '';
      if (!model().nodes.some(n => n.id === selectedNodeId) && node.closest('.design-change-list')) mode = 'changes';
      render();
      revealSelectionInspector();
      return;
    }
    const internal = event.target.closest('[data-design-show-internal]');
    if (internal) {
      const nodeId = internal.dataset.designShowInternal;
      let current = model();
      const currentNode = current.nodes.find(item => item.id === nodeId);
      const referenceIds = currentNode?.internalReferenceIds ?? [];
      let internalEdge = findInternalReferenceEdge(current, nodeId, referenceIds, catalog);
      if (!internalEdge) {
        const next = options.idx?.getAny?.(nodeId);
        if (next) {
          focus = next;
          selectedNodeId = selectedEdgeId = '';
          present(design => { design.layout.focusId = focus.id; });
          try {
            await extendCatalog();
            current = model();
            internalEdge = findInternalReferenceEdge(current, nodeId, referenceIds, catalog);
          } catch (error) { options.onNotice?.(error.message); }
        }
      }
      if (internalEdge) {
        selectedEdgeId = internalEdge.id;
        selectedNodeId = '';
        render();
        revealSelectionInspector();
      } else options.onNotice?.('No internal reference detail is available in this area yet.');
      return;
    }
    const item = event.target.closest('[data-design-edge]');
    if (item) {
      selectedEdgeId = item.dataset.designEdge;
      selectedNodeId = '';
      render();
      revealSelectionInspector();
      return;
    }
    const browsedEdge = event.target.closest('[data-design-browse-edge]');
    if (browsedEdge) {
      selectedEdgeId = browsedEdge.dataset.designBrowseEdge;
      selectedNodeId = '';
      render();
      revealSelectionInspector();
      return;
    }
    const changeButton = event.target.closest('[data-design-select-change]');
    if (changeButton) {
      const id = changeButton.dataset.designSelectChange;
      const change = session.doc.changes.find(item => item.id === id);
      mode = 'changes';
      const current = model();
      selectedEdgeId = current.edges.find(edge => edge.changes?.some(item => item.id === id))?.id ?? '';
      selectedNodeId = selectedEdgeId ? '' : change?.nodeId ?? change?.sourceId ?? change?.targetId ?? '';
      render();
      if (isModuleChange(change)) showForm(change.kind,change);
      else if (change?.kind === 'remove' || change?.kind === 'preserve') showForm('edit-' + change.kind, change);
      else if (change?.kind === 'responsibility') showForm('edit-responsibility', change);
      else if (change) showForm('edit-change', change);
      return;
    }
    const explore = event.target.closest('[data-design-explore]');
    if (explore) {
      options.onExplore?.(explore.dataset.designExplore);
      return;
    }
    const revert = event.target.closest('[data-design-revert]');
    if (revert) mutate(design => {
      design.changes = design.changes.filter(change => change.id !== revert.dataset.designRevert);
    });
    const evidenceLink = event.target.closest('[data-result-evidence]');
    if (evidenceLink) {
      const result = host.querySelector('[data-design-result="' + CSS.escape(evidenceLink.dataset.resultEvidence) + '"]');
      const target = result?.closest('li')?.querySelector('[data-design-source]') ?? result;
      target?.focus();
      target?.scrollIntoView({ block: 'center' });
      return;
    }
    const referenceResult = event.target.closest('[data-design-reference-result]');
    if (referenceResult?.dataset.designReferenceResult) {
      host.querySelector('[data-design-result="' + CSS.escape(referenceResult.dataset.designReferenceResult) + '"]')?.click();
      return;
    }
    const resultButton = event.target.closest('[data-design-result]');
    if (resultButton) {
      const id = resultButton.dataset.designResult;
      if (id.startsWith('intent:')) {
        selectedNodeId = selectedEdgeId = '';
        render();
        const field = host.querySelector('[name="' + CSS.escape(id.slice('intent:'.length)) + '"]');
        field?.scrollIntoView?.({ block: 'center' });
        field?.focus?.();
        return;
      }
      const change = session.doc.changes.find(item => item.id === id);
      selectedNodeId = session.doc.modules.some(item => item.id === id)
        ? id
        : change?.nodeId ?? change?.sourceId ?? change?.targetId ?? originalRef(catalog, session.doc, change?.refIds?.[0])?.sourceId ?? '';
      selectedEdgeId = '';
      render();
      revealSelectionInspector();
    }
    const removeResult = event.target.closest('[data-design-remove-result]');
    if (removeResult && window.confirm('Remove this saved agent result from the design?')) {
      const resultId = removeResult.dataset.designRemoveResult;
      mutate(design => {
        design.agentResults = design.agentResults.filter(item => item.id !== resultId);
        design.verification = { implementedIds: [], results: [] };
      }, false);
      await verifyActiveDesign();
    }
    const removeCheck = event.target.closest('[data-design-remove-check]');
    if (removeCheck) {
      mutate(design => {
        design.acceptanceChecks = design.acceptanceChecks.filter(item =>
          item.id !== removeCheck.dataset.designRemoveCheck);
      });
      await verifyActiveDesign();
    }
    const removeRecovery = event.target.closest('[data-design-remove-recovery]');
    if (removeRecovery && window.confirm('Delete this browser recovery copy? Saved or downloaded files are not affected.')) {
      if (session.removeRecoveryCopy(removeRecovery.dataset.designRemoveRecovery)) render();
      else options.onNotice?.(session.recoveryWarning ?? 'The recovery copy could not be removed.');
    }
    const replaceCheck = event.target.closest('[data-design-replace-check]');
    if (replaceCheck) {
      const check = session.doc.acceptanceChecks.find(item => item.id === replaceCheck.dataset.designReplaceCheck);
      const form = host.querySelector('form[data-design-form="acceptance"]');
      if (check && form) {
        form.elements.namedItem('checkId').value = check.id;
        form.elements.namedItem('requirementId').value = check.requirementId;
        form.elements.namedItem('title').value = check.title;
        form.elements.namedItem('evidenceKind').value = check.evidenceKind ?? 'behavior';
        form.elements.namedItem('required').checked = check.level === 'required';
        selectLinkedEvidence(form.elements.namedItem('execution'), check,
          report.acceptanceChecks.find(item => item.id === check.id));
        form.querySelector('[data-design-acceptance-submit]').textContent = 'Replace linked evidence';
        form.querySelector('[data-design-cancel-replace]').hidden = false;
        form.scrollIntoView?.({ block: 'nearest' });
        form.elements.namedItem('execution').focus?.();
      }
    }
    const cancelReplace = event.target.closest('[data-design-cancel-replace]');
    if (cancelReplace) {
      const form = cancelReplace.closest('form');
      form.reset();
      form.elements.namedItem('checkId').value = '';
      form.querySelector('[data-design-acceptance-submit]').textContent = 'Add acceptance check';
      cancelReplace.hidden = true;
    }
  };
  const onDoubleClick = async event => {
    const node = event.target.closest('[data-design-select-node]');
    if (!node) return;
    commitPendingEditorFields();
    const next = options.idx?.getAny?.(node.dataset.designSelectNode);
    if (!next) return;
    focus = next;
    selectedNodeId = selectedEdgeId = '';
    present(design => { design.layout.focusId = focus.id; });
    try { await extendCatalog(); render(); }
    catch (error) { options.onNotice?.(error.message); }
  };

  const value = (form, name) => form.elements.namedItem(name)?.value?.trim?.() ?? '';
  const onSubmit = event => {
    const form = event.target.closest('[data-design-form]');
    if (!form) return;
    event.preventDefault();
    if (form.dataset.designForm === 'history') return;
    const wasDialog = form.matches('.design-popover');
    form.querySelector('.design-form-error')?.remove();
    try {
      const kind = form.dataset.designForm;
      const formRefIds = () => [...form.querySelectorAll('[name="refId"]:checked')].map(input => input.value);
      if (form.querySelector('[name="refId"]') && !formRefIds().length)
        throw new Error('Select at least one reference.');
      if (kind === 'governance') {
      mutate(design => applyDesignGovernance(design, form, catalog));
    } else if (kind === 'intent') {
      mutate(design => {
        design.status = value(form, 'status');
        for (const name of ['objective', 'reasoning', 'constraints', 'preserve', 'questions', 'scope', 'notes'])
          design.intent[name] = value(form, name);
        if (design.lineage) design.lineage.rationale = value(form, 'lineageRationale');
      });
    } else if (kind === 'acceptance') {
      const selectedEvidence = value(form, 'execution');
      const [executionId, testCaseId] = selectedEvidence
        ? selectedEvidence.split('/').map(decodeURIComponent)
        : [];
      const checkId = value(form, 'checkId');
      const requirementId = value(form, 'requirementId');
      const requirementFingerprint = report?.results?.find(item => item.id === requirementId)?.requirementFingerprint;
      mutate(design => {
        const next = {
          id: checkId || uid('acceptance'),
          requirementId,
          title: value(form, 'title'),
          level: form.elements.namedItem('required')?.checked ? 'required' : 'advisory',
          evidenceKind: value(form, 'evidenceKind') || 'behavior',
          ...(requirementFingerprint ? { requirementFingerprint } : {}),
          ...(executionId ? { executionId } : {}),
          ...(testCaseId ? { testCaseId } : {}),
        };
        const index = design.acceptanceChecks.findIndex(item => item.id === checkId);
        if (index >= 0) design.acceptanceChecks[index] = next;
        else design.acceptanceChecks.push(next);
      });
      verifyActiveDesign().catch(error => options.onNotice?.(error.message));
    } else if (kind === 'discard-module') {
      mutate(design=>discardDraftModule(design,value(form,'nodeId')));
      selectedNodeId = '';
    } else if (kind === 'combine-modules' || kind === 'retire-module') {
      const change = {
        id:value(form,'id') || uid('change'), kind, refIds:[],
        description:value(form,'description'),preserve:value(form,'preserve'),
      };
      let created;
      if (kind === 'combine-modules') {
        change.moduleIds = [...form.querySelectorAll('[name="moduleId"]:checked')].map(box=>box.value);
        if (change.moduleIds.length<2) throw new Error('Choose at least two modules to combine.');
        change.targetId = value(form,'targetId');
        change.responsibility = value(form,'responsibility');
        if (change.targetId === '__new__') {
          change.targetId = uid('proposed');
          if (!value(form,'name')) throw new Error('Name the combined module.');
          created = {
            id: change.targetId,
            name: value(form, 'name'),
            responsibility: change.responsibility,
            notes: '',
          };
          if (value(form,'path')) created.path = value(form,'path');
        }
      } else change.nodeId = value(form,'nodeId');
      const position = created ? nextDesignPosition(model().nodes,session.doc.layout.positions) : undefined;
      const keepFormerTarget = Boolean(form.elements.namedItem('keepFormerTarget')?.checked);
      mutate(design=>saveModulePlan(design,catalog,change,created,position,{keepFormerTarget}));
      selectedNodeId = change.targetId || '';
      mode = 'proposed';
      render();
    } else if (kind === 'insert-module') {
      const refIds = formRefIds();
      const refs = refIds.map(id => originalRef(catalog, session.doc, id)).filter(Boolean);
      const sourceId = value(form, 'sourceId'), targetId = value(form, 'targetId');
      const id = uid('proposed');
      const module = {
        id, name: value(form, 'name'), responsibility: value(form, 'responsibility'), notes: '',
        ...(value(form, 'path') ? { path: value(form, 'path') } : {}),
      };
      const operations = unique(refs.map(ref => ref.operation).filter(Boolean));
      const position = nextDesignPosition(model().nodes, session.doc.layout.positions);
      ensureAvailable(session.doc, refIds);
      mutate(design => {
        captureBaseline(design, catalog, [...refIds, sourceId, targetId], { parallel: true });
        insertModuleOnRoute(design, {
          module, position, refIds, sourceId, targetId,
          operation: operations.length === 1 ? operations[0] : '',
          description: value(form, 'description'),
        });
      });
      selectedNodeId = id;
      mode = 'proposed';
      render();
    } else if (kind === 'new-module') {
      const id = uid('proposed');
      const position = nextDesignPosition(model().nodes, session.doc.layout.positions);
      selectedNodeId = id;
      mode = 'proposed';
      mutate(design => {
        design.modules.push({
          id, name: value(form, 'name'),
          ...(value(form, 'path') ? { path: value(form, 'path') } : {}),
          ...(value(form, 'parentId') ? { parentId: value(form, 'parentId') } : {}),
          responsibility: value(form, 'responsibility'), notes: value(form, 'notes'),
        });
        if (value(form, 'parentId')) captureBaseline(design, catalog, [value(form, 'parentId')]);
        design.layout.positions[id] = position;
        design.layout.mode = 'proposed';
      });
      form.remove();
    } else if (kind === 'module') {
      mutate(design => {
        const item = design.modules.find(module => module.id === value(form, 'id'));
        if (item) {
          item.name = value(form, 'name');
          item.responsibility = value(form, 'responsibility');
          item.notes = value(form, 'notes');
          if (value(form, 'parentId')) {
            item.parentId = value(form, 'parentId');
            captureBaseline(design, catalog, [item.parentId]);
          } else delete item.parentId;
          if (value(form, 'path')) item.path = value(form, 'path');
          else delete item.path;
        }
      });
    } else if (kind === 'edit-responsibility') {
      mutate(design => {
        const change = design.changes.find(item => item.id === value(form, 'id'));
        if (!change) throw new Error('This architectural change no longer exists.');
        change.sourceId = value(form, 'sourceId') || null;
        delete change.nodeId;
        change.description = value(form, 'description');
        if (change.sourceId) captureBaseline(design, catalog, [change.sourceId]);
      });
    } else if (kind === 'responsibility') {
      addChange({ kind, sourceId: value(form, 'sourceId'), refIds: [], description: value(form, 'description') });
      form.remove();
    } else if (kind === 'edit-remove' || kind === 'edit-preserve') {
      mutate(design => {
        const change = design.changes.find(item => item.id === value(form, 'id'));
        if (!change) throw new Error('This architectural change no longer exists.');
        change.refIds = formRefIds();
        ensureAvailable(design, change.refIds, change.id);
        change.description = value(form, 'description');
        change.constraints = value(form, 'constraints');
        change.preserve = value(form, 'preserve');
        captureBaseline(design, catalog, change.refIds);
      });
    } else if (kind === 'remove' || kind === 'preserve') {
      const refIds = formRefIds();
      addChange({
        kind, refIds,
        description: value(form, 'description'),
        constraints: value(form, 'constraints'),
        preserve: value(form, 'preserve'),
      });
      form.remove();
    } else if (kind === 'edit-change') {
      const source = value(form, 'sourceId');
      const target = value(form, 'targetId');
      const editing = session.doc.changes.find(item => item.id === value(form, 'id'));
      const selectedRefIds = editing?.kind === 'redirect' ? formRefIds() : [];
      const selectedRefs = selectedRefIds.map(id => originalRef(catalog, session.doc, id)).filter(Boolean);
      if (editing?.kind === 'redirect' && !redirectChangesRoute(null, selectedRefs, source, target))
        throw new Error('This route matches the original dependency. Revert the redirect, or choose a different source or target.');
      mutate(design => {
        const change = design.changes.find(item => item.id === value(form, 'id'));
        if (!change) throw new Error('This architectural change no longer exists.');
        change.type = value(form, 'type') || 'unknown';
        change.description = value(form, 'description');
        change.inputs = value(form, 'inputs');
        change.outputs = value(form, 'outputs');
        change.effects = value(form, 'effects');
        change.errors = value(form, 'errors');
        change.constraints = value(form, 'constraints');
        change.preserve = value(form, 'preserve');
        if (change.kind === 'redirect' && source === '__keep__') delete change.sourceId;
        else change.sourceId = source || null;
        if (change.kind === 'redirect' && target === '__keep__') delete change.targetId;
        else change.targetId = target || null;
        if (value(form, 'operation')) change.operation = value(form, 'operation');
        else delete change.operation;
        if (change.kind === 'redirect') {
          ensureAvailable(design, selectedRefIds, change.id);
          change.refIds = selectedRefIds;
        }
        captureBaseline(design, catalog, unique([...(change.refIds ?? []), change.sourceId, change.targetId]));
      });
    } else {
      const item = model().allEdges.find(edge => edge.id === selectedEdgeId);
      const source = value(form, 'sourceId');
      const target = value(form, 'targetId');
      const redirectRefIds = kind === 'redirect' ? formRefIds() : [];
      const redirectRefs = redirectRefIds.map(id => originalRef(catalog, session.doc, id)).filter(Boolean);
      if (kind === 'redirect' && !redirectChangesRoute(item, redirectRefs, source, target))
        throw new Error('Choose a different source or target. To document unchanged behavior, use Keep selected direct.');
      const change = {
        kind: kind === 'redirect' ? 'redirect' : 'add',
        type: value(form, 'type') || item?.type || 'unknown',
        description: value(form, 'description'),
        inputs: value(form, 'inputs'),
        outputs: value(form, 'outputs'),
        effects: value(form, 'effects'),
        errors: value(form, 'errors'),
        constraints: value(form, 'constraints'),
        preserve: value(form, 'preserve'),
        refIds: redirectRefIds,
      };
      if (kind !== 'redirect' || source !== '__keep__') change.sourceId = source || null;
      if (kind !== 'redirect' || target !== '__keep__') change.targetId = target || null;
      if (value(form, 'operation')) change.operation = value(form, 'operation');
      addChange(change);
      form.remove();
      }
      if (wasDialog) restoreDialogFocus();
    } catch (error) {
      form.insertAdjacentHTML('afterbegin', '<p class="design-form-error" role="alert">' + esc(error.message) + '</p>');
      options.onNotice?.(error.message);
    }
  };

  const onChange = async event => {
    if (event.target.matches('input[name="design-ref"]')) {
      const item = model().allEdges.find(edge => edge.id === selectedEdgeId);
      if (item) {
        const selected = referenceSelectionFor(item);
        if (event.target.checked) selected.add(event.target.value);
        else selected.delete(event.target.value);
      }
      updateReferenceSelectionControls(event.target.closest('fieldset'));
    } else if (event.target.matches('[data-design-form="intent"] select[name=status]')) {
      if (commitPendingEditorFields()) {
        render();
        host.querySelector('[data-design-form="intent"] select[name=status]')?.focus({ preventScroll: true });
      }
    } else if (event.target.matches('[data-design-form="module"] select, [data-design-form="governance"] input[type="checkbox"], [data-design-form="governance"] input[type="date"]')) {
      if (commitPendingEditorFields([event.target.form?.dataset.designForm, event.target.name || event.target.dataset.exceptionRule || 'field'].join(':')))
        updateFileControls();
    } else if (event.target.matches('[data-design-filter]')) {
      filter = event.target.value;
      searchPage = null;
      const generation = ++searchGeneration;
      try { await extendSearch(filter, 0, generation); }
      catch (error) { options.onNotice?.('Repository search unavailable: ' + error.message); }
      render();
    }
    else if (event.target.matches('[data-design-edge-filter]')) {
      edgeFilter = event.target.value;
      edgeLimit = 30;
      render();
    }
    else if (event.target.matches('[data-design-purpose]')) {
      purpose = event.target.value;
      if (prompt) { prompt = ''; agentRequest = ''; render(); }
    }
    else if (event.target.matches('[data-design-binding]') && event.target.value) {
      const from = event.target.dataset.designBinding;
      const to = event.target.value;
      mutate(design => {
        const reference = catalogIndex(catalog).refById.get(to);
        if (reference && design.baseline.refs[from]) approveReferenceBinding(design, from, reference);
        else design.bindings[from] = to;
      });
      verifyActiveDesign().catch(error => options.onNotice?.(error.message));
    }
  };
  const onInput = event => {
    if (event.target.matches('[data-design-reference-filter]')) {
      const item = model().allEdges.find(edge => edge.id === selectedEdgeId);
      if (!item) return;
      const restoreFilterFocus = document.activeElement === event.target;
      referenceViews.set(item.id, { query: event.target.value, page: 0 });
      render();
      if (restoreFilterFocus) {
        const input = host.querySelector('[data-design-reference-filter]');
        input?.focus({ preventScroll: true });
        if (input) input.setSelectionRange(input.value.length, input.value.length);
      } else revealSelectionInspector();
    } else if (event.target.matches('[data-design-edge-filter]')) {
      const restoreFilterFocus = document.activeElement === event.target;
      edgeFilter = event.target.value;
      edgeLimit = 30;
      render();
      if (restoreFilterFocus) {
        const input = host.querySelector('[data-design-edge-filter]');
        input?.focus({ preventScroll: true });
        if (input) input.setSelectionRange(input.value.length, input.value.length);
      }
    } else if (event.target.matches('[data-design-reconciliation-search]'))
      updateReconciliationSearch(event.target).catch(error => options.onNotice?.(error.message));
    else if (event.target.matches('[data-design-endpoint-search]'))
      updateEndpointSearch(event.target).catch(error => options.onNotice?.(error.message));
    else if (event.target.matches('[data-design-field="name"], [data-design-form="intent"] textarea, ' +
      '[data-design-form="module"] input, [data-design-form="module"] textarea, ' +
      '[data-design-form="governance"] textarea, [data-design-form="governance"] input:not([type="checkbox"]):not([type="date"])')) {
      try {
        const group = [event.target.form?.dataset.designForm, selectedNodeId, event.target.name || 'name'].join(':');
        commitPendingEditorFields(group);
      } catch (error) { options.onNotice?.(error.message); }
    }
  };
  function cancelKeyboardConnector(restoreFocus = false) {
    if (!connector?.keyboard) return false;
    const prior = connector;
    connector = null;
    const port = host.querySelector('[data-design-port="' + CSS.escape(prior.end) + '"][data-node-id="' +
      CSS.escape(prior.nodeId) + '"]');
    port?.classList.remove('connecting');
    port?.setAttribute('aria-pressed', 'false');
    if (restoreFocus) port?.focus?.();
    options.onNotice?.(restoreFocus ? 'Connection selection cancelled.' : '');
    return true;
  }
  function activateKeyboardPort(port) {
    const nodeId = port.dataset.nodeId;
    const end = port.dataset.designPort;
    if (!connector?.keyboard) {
      connector = { kind: 'add', end, nodeId, keyboard: true };
      port.classList.add('connecting');
      port.setAttribute('aria-pressed', 'true');
      options.onNotice?.('Connection start selected. Activate a port on the other module, or press Escape to cancel.');
      return;
    }
    const start = connector;
    cancelKeyboardConnector(false);
    if (start.nodeId === nodeId) {
      options.onNotice?.('Choose a different module for the connection.');
      port.focus?.();
      return;
    }
    addChange({
      kind: 'add',
      sourceId: start.end === 'source' ? start.nodeId : nodeId,
      targetId: start.end === 'target' ? start.nodeId : nodeId,
      type: 'unknown', refIds: [],
    });
    host.querySelector('[data-design-node="' + CSS.escape(nodeId) + '"] .design-node-main')?.focus?.();
  }
  const onKeyDown = event => {
    const dialog = host.querySelector('.design-popover');
    if (event.key === 'Escape') {
      if (dialog) {
        event.preventDefault();
        closePopover();
      } else if (cancelKeyboardConnector(true)) event.preventDefault();
      return;
    }
    const canvas = event.target.closest?.('.design-canvas-scroll');
    const panDelta = ({ArrowLeft:[-64, 0], ArrowRight:[64, 0], ArrowUp:[0, -64], ArrowDown:[0, 64]})[event.key];
    if (canvas && panDelta) {
      event.preventDefault();
      canvas.scrollBy({ left: panDelta[0], top: panDelta[1] });
      return;
    }
    if (dialog && event.key === 'Tab') {
      const focusable = [...dialog.querySelectorAll('button,input,select,textarea,[tabindex]:not([tabindex="-1"])')]
        .filter(element => !element.disabled && element.getClientRects().length);
      if (!focusable.length) return;
      const first = focusable[0], last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
      return;
    }
    const port = event.target.closest?.('[data-design-port]');
    if (port && !event.repeat && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      activateKeyboardPort(port);
    }
  };
  const onScroll = event => {
    if (!event.target.matches?.('.design-canvas-scroll') || !session.doc) return;
    const { scrollLeft: x, scrollTop: y } = event.target;
    const activeId = session.doc.id;
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      if (session.doc?.id !== activeId) return;
      present(design => { design.layout.pan = { x, y }; }, false);
    }, 120);
  };
  const onBeforeUnload = event => {
    if (!popoverModified()) return;
    event.preventDefault();
    event.returnValue = '';
  };

  const onPointerDown = event => {
    cancelKeyboardConnector(false);
    const endpoint = event.target.closest('[data-design-endpoint]');
    const port = event.target.closest('[data-design-port]');
    if (endpoint) {
      const refIds = checkedRefs();
      if (!refIds.length) return options.onNotice?.('Select at least one reference to redirect.');
      if (!confirmHiddenReferenceSelection()) return;
      connector = {
        kind: 'redirect', end: endpoint.dataset.designEndpoint,
        item: model().edges.find(edge => edge.id === endpoint.dataset.edgeId),
        refIds,
      };
      return;
    }
    if (port) {
      connector = { kind: 'add', end: port.dataset.designPort, nodeId: port.dataset.nodeId };
      return;
    }
    const node = event.target.closest('.design-node');
    if (!node) {
      const area = event.target.closest('.design-canvas-scroll');
      if (area && event.pointerType !== 'touch' && event.button === 0 && !event.target.closest('.design-edge')) {
        pan = {area, x:event.clientX, y:event.clientY, left:area.scrollLeft, top:area.scrollTop};
        area.setPointerCapture(event.pointerId);
      }
      return;
    }
    const position = defaultDesignPositions(model().nodes, session.doc.layout.positions)[node.dataset.designNode];
    drag = {
      id: node.dataset.designNode, x: event.clientX, y: event.clientY, left: position.x, top: position.y, moved: false,
    };
    node.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = event => {
    if (pan) {
      pan.area.scrollTo(pan.left + pan.x - event.clientX, pan.top + pan.y - event.clientY);
      return;
    }
    if (!drag) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
    drag.moved = true;
    const node = host.querySelector('[data-design-node="' + CSS.escape(drag.id) + '"]');
    if (!node) return;
    node.style.left = Math.max(0, drag.left + (event.clientX - drag.x) / zoom) + 'px';
    node.style.top = Math.max(0, drag.top + (event.clientY - drag.y) / zoom) + 'px';
  };
  const onPointerUp = event => {
    if (pan) { pan = null; return; }
    if (drag) {
      const value = drag;
      drag = null;
      const moved = value.moved || Math.hypot(event.clientX - value.x, event.clientY - value.y) >= 5;
      if (!moved) return;
      const nextX = Math.max(0, value.left + (event.clientX - value.x) / zoom);
      const nextY = Math.max(0, value.top + (event.clientY - value.y) / zoom);
      present(design => {
        design.layout.positions[value.id] = {
          x: nextX,
          y: nextY,
        };
      });
      return;
    }
    if (!connector) return;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest?.('[data-design-node]')?.dataset.designNode;
    if (target && connector.kind === 'add') {
      addChange({
        kind: 'add',
        sourceId: connector.end === 'source' ? connector.nodeId : target,
        targetId: connector.end === 'target' ? connector.nodeId : target,
        type: 'unknown', refIds: [],
      });
    } else if (target && connector.item && connector.refIds.length) {
      const currentEndpoint = connector.end === 'source' ? connector.item.sourceId : connector.item.targetId;
      if (target === currentEndpoint) {
        options.onNotice?.('Choose a different endpoint. The selected dependency already uses this route.');
        connector = null;
        return;
      }
      const refs = connector.refIds.map(id => originalRef(catalog, session.doc, id)).filter(Boolean);
      const operations = unique(refs.map(ref => ref.operation).filter(Boolean));
      const change = {
        kind: 'redirect', refIds: connector.refIds, type: connector.item.type,
      };
      if (operations.length === 1) change.operation = operations[0];
      change[connector.end === 'source' ? 'sourceId' : 'targetId'] = target;
      addChange(change);
    } else if (target && connector.item) {
      const proposed = connector.item.changes?.find(change => change.kind === 'add');
      if (proposed) mutate(design => {
        const change = design.changes.find(item => item.id === proposed.id);
        if (change) change[connector.end === 'source' ? 'sourceId' : 'targetId'] = target;
      });
    }
    connector = null;
  };

  host.addEventListener('click', onClick);
  host.addEventListener('dblclick', onDoubleClick);
  host.addEventListener('submit', onSubmit);
  host.addEventListener('change', onChange);
  host.addEventListener('input', onInput);
  host.addEventListener('keydown', onKeyDown);
  host.addEventListener('pointerdown', onPointerDown);
  host.addEventListener('pointermove', onPointerMove);
  host.addEventListener('pointerup', onPointerUp);
  host.addEventListener('scroll', onScroll, true);
  window.addEventListener('beforeunload', onBeforeUnload);
  let resizeFrame = 0;
  const onResize = () => {
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      if (!dead && zoom < minimumZoom()) {
        zoom = minimumZoom();
        render();
      }
    });
  };
  window.addEventListener('resize', onResize);
  const cancelPointer = () => { drag = pan = connector = null; };
  host.addEventListener('pointercancel', cancelPointer);
  selectExternalItem(options.selected);
  render();
  if (session.doc && (options.revealVerification || session.doc.modules.length || session.doc.changes.length || session.doc.intent.objective ||
      session.doc.baseline.snapshotRevision !== catalog.snapshotRevision))
    verifyActiveDesign(options.revealVerification).catch(error => options.onNotice?.(error.message));
  return {
    destroy() {
      commitPendingEditorFields();
      dead = true;
      host.removeEventListener('click', onClick);
      host.removeEventListener('dblclick', onDoubleClick);
      host.removeEventListener('submit', onSubmit);
      host.removeEventListener('change', onChange);
      host.removeEventListener('input', onInput);
      host.removeEventListener('keydown', onKeyDown);
      host.removeEventListener('pointerdown', onPointerDown);
      host.removeEventListener('pointermove', onPointerMove);
      host.removeEventListener('pointerup', onPointerUp);
      host.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('resize', onResize);
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      host.removeEventListener('pointercancel', cancelPointer);
      clearTimeout(scrollTimer);
      if (!options.filesFor) session.dispose();
    },
    setFocus(area, mapMode = 'structural', selection = '') {
      const generation = ++selectionGeneration;
      commitPendingEditorFields();
      focus = options.idx?.getAny?.(area) ?? { id: area };
      hierarchy = mapMode;
      selectedNodeId = selectedEdgeId = '';
      selectionPinId = typeof selection === 'string' ? selection : selection?.id ?? selection?.record?.id ?? '';
      if (session.doc) present(design => { design.layout.focusId = focus.id; });
      else render();
      extendCatalog().then(() => {
        if (dead || generation !== selectionGeneration) return;
        selectExternalItem(typeof selection === 'string' ? { id: selection } : selection);
        render();
      }).catch(error => {
        if (!dead && generation === selectionGeneration) options.onNotice?.(error.message);
      });
    },
    hasUnsavedChanges: () => session.dirty || popoverModified(),
    dismissForm: () => closePopover(false),
    commitFields: () => commitPendingEditorFields(),
    getDesign: () => clone(session.doc),
    importFile(file, confirmed) {
      if (confirmed) confirmedComparisons.add(comparisonKey(confirmed));
      return openDocument(false, file);
    },
    getComparisonPlan: () => session.doc ? { design: session.doc, comparisonReport: report } : null,
    startModule(initial = {}) {
      if (!session.doc)
        session.replace(newDesign(catalog, (catalog.repository?.name ?? 'Repository') + ' architecture'), '', false);
      showForm('module', initial);
    },
    refresh() { commitPendingEditorFields(); render(); },
  };
}
