import {
  dependencyOperation,
  dependencyReferenceLabel,
  dependencyRoute,
} from '../dependency-description.js';
import { esc, words } from './items.js';

const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

// A scanner ID can be reused by a different operation after a rescan.
// Keep the saved and current IDs in separate indexes, even when both exist.
function dependencyDecisions(design, additionalChanges, reconciliation) {
  const baseline = new Map();
  const current = new Map();
  const binding = id => {
    if (design.bindings?.[id]) return design.bindings[id];
    const match = reconciliation.refs?.[id];
    if (!match) return id;
    return match.status === 'matched' ? match.id : null;
  };
  function add(index, id, change) {
    if (!id) return;
    if (!index.has(id)) index.set(id, new Map());
    index.get(id).set(change.id ?? change, change);
  }
  for (const change of [...(design.changes ?? []), ...additionalChanges]) {
    if (!['remove', 'preserve', 'redirect'].includes(change.kind)) continue;
    for (const id of change.refIds ?? []) {
      add(baseline, id, change);
      add(current, binding(id), change);
    }
  }
  return { baseline, current, binding };
}

export function dependencyVerificationReferenceIds(result = {}) {
  const evidence = result.evidence ?? {};
  return [...new Set([
    ...(evidence.referenceIds ?? result.referenceIds ?? []),
    ...(evidence.baselineReferenceIds ?? []),
    ...(evidence.missingReferenceIds ?? []),
    ...(evidence.missingPreservedReferenceIds ?? []),
    ...(result.details ?? []).flatMap(detail => [
      detail.refId,
      ...(detail.originalIds ?? []),
      ...(detail.expectedIds ?? []),
    ]),
  ].filter(Boolean))];
}

function verificationIndex(results = []) {
  const byChange = new Map();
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
    const statuses = [...new Set(matches.map(result => result.status))];
    if (statuses.length > 1) {
      const labels = statuses.map(words);
      const summary = labels.length === 2 ? labels.join(' and ') : labels.join(', ');
      return {
        status: 'requires-review',
        label: 'Mixed verification',
        reason: `${matches.length} verification results apply: ${summary}.`,
      };
    }
    return {
      status: statuses[0],
      label: `${words(statuses[0])} · ${matches.length} results`,
      reason: `${matches.length} verification results independently apply to this dependency.`,
    };
  }
  const open = matches.filter(result => result.status !== 'implemented');
  const selected = open[0] ?? matches[0];
  return {
    status: selected.status,
    label: words(selected.status),
    reason: selected.reason ?? selected.detail,
    resultId: selected.id,
  };
}

/** Normalize dependency decisions before presentation. This function deliberately
 * does not infer calls, behavior or verification from an import. */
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
  const title = (id, fallback) => {
    const proposed = proposedNames.get(id);
    if (proposed) return proposed;
    const candidate = id ? titleOf(id, fallback) : '';
    return (candidate && candidate !== id ? candidate : fallback) || candidate || id;
  };
  return entries.map(entry => {
    const reference = entry.reference ?? entry.ref ?? entry;
    const selectionId = entry.selectionId ?? reference.id;
    const matching = entry.baselineSelection
      ? decisions.baseline.get(selectionId) : decisions.current.get(reference.id);
    const change = matching?.size === 1 ? matching.values().next().value : null;
    const bound = decisions.binding(selectionId);
    const ids = entry.baselineSelection ? [selectionId, bound].filter(Boolean)
      : bound === reference.id ? [reference.id] : [];
    const current = entry.currentLabel ?? dependencyRoute(reference, {
      source: title(reference.sourceId, reference.sourcePath || 'Unknown source'),
      target: title(reference.targetId, reference.targetPath || reference.specifier || 'Unresolved target'),
    });
    let proposed = noDecisionLabel;
    let status = 'not-planned';
    let preserve = Array.isArray(reference.preserve)
      ? reference.preserve.join(', ') : reference.preserve || '';
    if (matching?.size > 1) {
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
      const sourceId = hasOwn(change, 'sourceId') ? change.sourceId : reference.sourceId;
      const targetId = hasOwn(change, 'targetId') ? change.targetId : reference.targetId;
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
      verification: verificationFor(ids, change, verification, matching?.size > 1),
    };
  });
}

/** Render the same compact comparison in Explore, Design and verification.
 * Caller-owned callbacks provide navigation without coupling the model to a screen. */
export function renderDependencyComparison(rows, {
  caption = 'Dependency comparison',
  actionAttributes = () => null,
  evidenceHtml = () => '',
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
    return '<tr data-dependency-id="' + esc(row.id) + '"><th scope="row">' + operation +
      '<small>' + esc(row.detail) + '</small></th><td data-route="Current"><span>' + esc(row.current) +
      '</span>' + evidenceHtml(row) + '</td><td data-route="Proposed"><span class="design-change-state ' + esc(row.status) + '">' +
      esc(row.proposed) + '</span>' + (row.preserve ? '<small><strong>Keep</strong> ' + esc(row.preserve) + '</small>' : '') +
      verification + '</td></tr>';
  }).join('');
  return '<div class="dependency-comparison-wrap"><table class="dependency-comparison"><caption>' + esc(caption) +
    '</caption><thead><tr><th>Operation</th><th>Current route</th><th>Proposed route</th></tr></thead><tbody>' + body +
    '</tbody></table></div>';
}
