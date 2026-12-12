import {
  dependencyOperation,
  dependencyReferenceLabel,
  dependencyRoute,
} from '../dependency-description.js';
import { esc, words } from './text.js';

/** @typedef {import('../verification.types.js').ComparableDependencyReference} ComparableDependencyReference */
/** @typedef {import('../verification.types.js').DependencyComparisonEntry} DependencyComparisonEntry */
/** @typedef {import('../verification.types.js').DependencyComparisonRow} DependencyComparisonRow */
/** @typedef {import('../verification.types.js').DependencyDesign} DependencyDesign */
/** @typedef {import('../verification.types.js').DependencyDesignChange} DependencyDesignChange */
/** @typedef {import('../verification.types.js').DependencyReconciliation} DependencyReconciliation */
/** @typedef {import('../verification.types.js').DependencyVerificationPresentation} DependencyVerificationPresentation */
/** @typedef {import('../verification.types.js').DesignVerificationResult} DesignVerificationResult */

/** @param {object} value @param {PropertyKey} key */
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

// A scanner ID can be reused by a different operation after a rescan.
// Keep the saved and current IDs in separate indexes, even when both exist.
/** @param {DependencyDesign} design @param {DependencyDesignChange[]} additionalChanges @param {DependencyReconciliation} reconciliation */
function dependencyDecisions(design, additionalChanges, reconciliation) {
  /** @type {Map<string, Map<unknown, DependencyDesignChange>>} */
  const baseline = new Map();
  /** @type {Map<string, Map<unknown, DependencyDesignChange>>} */
  const current = new Map();
  /** @param {string} id @returns {string | null} */
  const binding = id => {
    if (design.bindings?.[id]) return design.bindings[id];
    const match = reconciliation.refs?.[id];
    if (!match) return id;
    return match.status === 'matched' ? match.id ?? null : null;
  };
  /** @param {Map<string, Map<unknown, DependencyDesignChange>>} index @param {string | null} id @param {DependencyDesignChange} change */
  function add(index, id, change) {
    if (!id) return;
    const changes = index.get(id) ?? new Map();
    changes.set(change.id ?? change, change);
    index.set(id, changes);
  }
  for (const change of [...(design.changes ?? []), ...additionalChanges]) {
    if (!change.kind || !['remove', 'preserve', 'redirect'].includes(change.kind)) continue;
    for (const id of change.refIds ?? []) {
      add(baseline, id, change);
      add(current, binding(id), change);
    }
  }
  return { baseline, current, binding };
}

/** @param {DesignVerificationResult} [result] */
export function dependencyVerificationReferenceIds(result = {}) {
  const evidence = result.evidence ?? {};
  return /** @type {string[]} */ ([...new Set([
    ...(evidence.referenceIds ?? result.referenceIds ?? []),
    ...(evidence.baselineReferenceIds ?? []),
    ...(evidence.missingReferenceIds ?? []),
    ...(evidence.missingPreservedReferenceIds ?? []),
    ...(result.details ?? []).flatMap(detail => [
      detail.refId,
      ...(detail.originalIds ?? []),
      ...(detail.expectedIds ?? []),
    ]),
  ].filter(id => typeof id === 'string' && id.length > 0))]);
}

/** @param {DesignVerificationResult[]} [results] */
function verificationIndex(results = []) {
  /** @type {Map<string, DesignVerificationResult>} */
  const byChange = new Map();
  /** @type {Map<string, DesignVerificationResult[]>} */
  const byReference = new Map();
  for (const result of results) {
    if (result.id) byChange.set(result.id, result);
    for (const id of dependencyVerificationReferenceIds(result)) {
      const entries = byReference.get(id) ?? [];
      entries.push(result);
      byReference.set(id, entries);
    }
  }
  return { byChange, byReference };
}

/**
 * @param {string[]} ids
 * @param {DependencyDesignChange | null} change
 * @param {ReturnType<typeof verificationIndex>} index
 * @param {boolean} conflicting
 * @returns {DependencyVerificationPresentation}
 */
function verificationFor(ids, change, index, conflicting) {
  if (conflicting) return {
    status: 'requires-review',
    label: 'Requires review',
    reason: 'Several design decisions apply to this dependency.',
  };
  const direct = change?.id && index.byChange.get(change.id);
  const matches = direct ? [direct] : [...new Set(ids.flatMap(id => index.byReference.get(id) ?? []))];
  if (!matches.length) return { status: 'not-evaluated', label: 'Not evaluated' };
  if (!direct && matches.length > 1) {
    const statuses = [...new Set(matches.map(result => result.status ?? 'not-evaluated'))];
    if (statuses.length > 1) {
      const labels = statuses.map(words);
      const summary = labels.length === 2 ? labels.join(' and ') : labels.join(', ');
      return {
        status: 'requires-review',
        label: 'Mixed verification',
        reason: `${matches.length} verification results apply: ${summary}.`,
      };
    }
    const status = statuses[0] ?? 'not-evaluated';
    return {
      status,
      label: `${words(status)} · ${matches.length} results`,
      reason: `${matches.length} verification results independently apply to this dependency.`,
    };
  }
  const open = matches.filter(result => result.status !== 'implemented');
  const selected = open[0] ?? matches[0];
  if (!selected) return { status: 'not-evaluated', label: 'Not evaluated' };
  const status = selected.status ?? 'not-evaluated';
  return {
    status,
    label: words(status),
    reason: selected.reason ?? selected.detail,
    resultId: selected.id,
  };
}

/** Normalize dependency decisions before presentation. This function deliberately
 * does not infer calls, behavior or verification from an import.
 * @param {Array<DependencyComparisonEntry | ComparableDependencyReference>} entries
 * @param {{
 *   design?: DependencyDesign,
 *   additionalChanges?: DependencyDesignChange[],
 *   titleOf?: (id:string, fallback?:string) => string | undefined,
 *   verificationResults?: DesignVerificationResult[],
 *   reconciliation?: DependencyReconciliation,
 *   noDecisionLabel?: string,
 * }} [options]
 * @returns {DependencyComparisonRow[]}
 */
export function dependencyComparisonRows(entries, {
  design = {},
  additionalChanges = [],
  titleOf = id => id,
  verificationResults = [],
  reconciliation = {},
  noDecisionLabel = 'No change planned',
} = {}) {
  const decisions = dependencyDecisions(design, additionalChanges, reconciliation);
  const verification = verificationIndex(verificationResults);
  const proposedNames = new Map((design.modules ?? []).map(module => [module.id, module.name]));
  /** @param {string | null | undefined} id @param {string | undefined} fallback */
  const title = (id, fallback) => {
    const proposed = id ? proposedNames.get(id) : undefined;
    if (proposed) return proposed;
    const candidate = id ? titleOf(id, fallback) : '';
    return (candidate && candidate !== id ? candidate : fallback) || candidate || id || '';
  };
  return entries.map(entry => {
    const candidate = /** @type {DependencyComparisonEntry} */ (entry);
    const reference = /** @type {ComparableDependencyReference} */ (
      candidate.reference ?? candidate.ref ?? entry
    );
    const selectionId = candidate.selectionId ?? reference.id;
    const matching = candidate.baselineSelection
      ? decisions.baseline.get(selectionId) : decisions.current.get(reference.id);
    const change = matching?.size === 1 ? matching.values().next().value ?? null : null;
    const bound = decisions.binding(selectionId);
    const ids = candidate.baselineSelection
      ? /** @type {string[]} */ ([selectionId, bound].filter(id => typeof id === 'string'))
      : bound === reference.id ? [reference.id] : [];
    const current = candidate.currentLabel ?? dependencyRoute(reference, {
      source: title(reference.sourceId, reference.sourcePath || 'Unknown source'),
      target: title(reference.targetId, reference.targetPath || reference.specifier || 'Unresolved target'),
    });
    let proposed = noDecisionLabel;
    let status = 'not-planned';
    let preserve = Array.isArray(reference.preserve)
      ? reference.preserve.join(', ') : reference.preserve || '';
    if ((matching?.size ?? 0) > 1) {
      proposed = 'Conflicting decisions · review changes';
      status = 'conflicting';
    } else if (change?.kind === 'remove') {
      proposed = 'Removed';
      status = 'removed';
    } else if (change?.kind === 'preserve') {
      proposed = current;
      status = 'preserved';
      preserve = change.preserve || change.description || preserve || 'Keep this route unchanged';
    } else if (change?.kind === 'redirect') {
      const sourceId = (hasOwn(change, 'sourceId') ? change.sourceId : reference.sourceId) ?? undefined;
      const targetId = (hasOwn(change, 'targetId') ? change.targetId : reference.targetId) ?? undefined;
      proposed = dependencyRoute({ ...reference, sourceId, targetId }, {
        source: title(sourceId, sourceId === reference.sourceId
          ? reference.sourcePath || 'Unknown source' : 'Unknown source'),
        target: title(targetId, targetId === reference.targetId
          ? reference.targetPath || reference.specifier || 'Unresolved target' : 'Unresolved target'),
      });
      status = 'redirected';
      preserve = change.preserve || preserve;
    }
    return {
      id: selectionId,
      reference,
      operation: dependencyOperation(reference),
      detail: dependencyReferenceLabel(reference),
      current,
      proposed,
      status,
      preserve,
      changeId: change?.id ?? null,
      verification: verificationFor(ids, change, verification, (matching?.size ?? 0) > 1),
    };
  });
}

/** Render the same compact comparison in Explore, Design and verification.
 * Caller-owned callbacks provide navigation without coupling the model to a screen.
 * @param {DependencyComparisonRow[]} rows
 * @param {{
 *   caption?: string,
 *   actionAttributes?: (row:DependencyComparisonRow) => Record<string, unknown> | null,
 *   evidenceHtml?: (row:DependencyComparisonRow) => string,
 *   searchText?: (row:DependencyComparisonRow) => string,
 *   selectionControl?: (row:DependencyComparisonRow) => string,
 *   planAction?: (row:DependencyComparisonRow) => string,
 *   showVerification?: boolean,
 * }} [options]
 */
export function renderDependencyComparison(rows, {
  caption = 'Dependency comparison',
  actionAttributes = () => null,
  evidenceHtml = () => '',
  searchText,
  selectionControl = () => '',
  planAction = () => '',
  showVerification = false,
} = {}) {
  if (!rows.length) return '';
  const body = rows.map(row => {
    const attributes = actionAttributes(row);
    const action = attributes && Object.entries(attributes)
      .filter(([name]) => /^data-[a-z0-9-]+$/.test(name))
      .map(([name, value]) => name + '="' + esc(value) + '"').join(' ');
    const operation = action
      ? '<button type="button" class="dependency-operation text-link" ' + action +
        ' title="Inspect only ' + esc(row.detail) + '">' + esc(row.operation) + '</button>'
      : '<strong class="dependency-operation">' + esc(row.operation) + '</strong>';
    const verification = showVerification
      ? '<div class="dependency-verification"><span class="design-change-state ' + esc(row.verification.status) + '">' +
        esc(row.verification.label) + '</span>' + (row.verification.reason ? '<small>' + esc(row.verification.reason) + '</small>' : '') + '</div>'
      : '';
    const search = searchText ? ' class="design-reference-row" data-reference-search="' +
      esc(searchText(row).toLowerCase()) + '"' : '';
    const detail = row.detail.startsWith(row.operation + ' · ') ? row.detail.slice(row.operation.length + 3) : row.detail;
    return '<tr data-dependency-id="' + esc(row.id) + '"' + search + '><th scope="row">' + selectionControl(row) + operation +
      (detail === row.operation ? '' : '<small>' + esc(detail) + '</small>') + '</th><td data-route="Current"><span>' + esc(row.current) +
      '</span>' + evidenceHtml(row) + '</td><td data-route="Proposed"><span class="design-change-state ' + esc(row.status) + '">' +
      esc(row.proposed) + '</span>' + planAction(row) + (row.preserve ? '<small>' + esc(row.preserve) + '</small>' : '') +
      verification + '</td></tr>';
  }).join('');
  return '<div class="dependency-comparison-wrap"><table class="dependency-comparison"><caption>' + esc(caption) +
    '</caption><thead><tr><th>Operation</th><th>Current route</th><th>Proposed route</th></tr></thead><tbody>' + body +
    '</tbody></table></div>';
}
