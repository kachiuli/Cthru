import { repositoryCompatibility } from '../design/document.js';

const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).filter(key => key !== 'layout').sort()
      .map(key => [key, canonical(value[key])]));
  return value;
};

const records = values => new Map((values ?? []).map(value => [value.id, value]));
const bindingRecords = bindings => Object.entries(bindings ?? {}).map(([id, targetId]) => ({
  id, targetId, name: `${id} → ${targetId}`,
}));
const approvalRecords = approvals => Object.entries(approvals ?? {}).map(([baselineId, approval]) => ({
  ...approval,
  id: baselineId,
  approvedReferenceId: approval.id,
  name: `${baselineId} → ${approval.id}`,
}));
const ruleRecords = ruleIds => (ruleIds ?? []).map(id => ({ id, name: id }));
const exceptionRecords = exceptions => (exceptions ?? []).map(item => ({
  ...item, id: item.ruleId, name: `${item.ruleId} · ${item.reason}`,
}));

export function createProjectionGuard(emptyValue) {
  let lastValue = emptyValue;
  return {
    run(project) {
      try {
        lastValue = project();
        return { value: lastValue, error: null };
      } catch (error) {
        return { value: lastValue, error };
      }
    },
  };
}

export function compareDesignAlternatives(current, alternative, { confirmRepository = false } = {}) {
  const match = repositoryCompatibility(
    current.baseline?.repository ?? {}, alternative.baseline?.repository ?? {},
    Boolean(current.baseline?.snapshotRevision &&
      current.baseline.snapshotRevision === alternative.baseline?.snapshotRevision),
    confirmRepository,
  );
  if (!match.compatible)
    throw new Error(match.confirmable
      ? 'The two designs have the same package layout, but their repository identity needs confirmation.'
      : 'The two designs concern different repositories. ' + match.detail);
  const result = { left: current.name, right: alternative.name, sections: [] };
  const compared = [
    ['modules', 'modules', current.modules, alternative.modules],
    ['changes', 'architecture changes', current.changes, alternative.changes],
    ['acceptanceChecks', 'acceptance checks', current.acceptanceChecks, alternative.acceptanceChecks],
    ['bindings', 'manual matches', bindingRecords(current.bindings), bindingRecords(alternative.bindings)],
    ['referenceApprovals', 'approved dependency signatures', approvalRecords(current.referenceApprovals),
      approvalRecords(alternative.referenceApprovals)],
    ['governanceRules', 'governance rules', ruleRecords(current.governance?.ruleIds),
      ruleRecords(alternative.governance?.ruleIds)],
    ['governanceExceptions', 'governance exceptions', exceptionRecords(current.governance?.exceptions),
      exceptionRecords(alternative.governance?.exceptions)],
  ];
  for (const [key, label, currentValues, alternativeValues] of compared) {
    const before = records(currentValues), after = records(alternativeValues);
    const added = [...after.values()].filter(item => !before.has(item.id));
    const removed = [...before.values()].filter(item => !after.has(item.id));
    const changed = [...after.values()].filter(item => before.has(item.id) &&
      JSON.stringify(canonical(item)) !== JSON.stringify(canonical(before.get(item.id))));
    if (added.length || removed.length || changed.length)
      result.sections.push({ key, label, added, removed, changed });
  }
  result.intentChanged = JSON.stringify(canonical(current.intent)) !== JSON.stringify(canonical(alternative.intent));
  result.identical = !result.sections.length && !result.intentChanged;
  return result;
}

export function insertModuleOnRoute(design, {
  module, position, refIds, sourceId, targetId, operation = '', description = '',
}) {
  if (!module?.id || !module.name?.trim()) throw new Error('Name the module to insert.');
  if (!refIds?.length || !sourceId || !targetId) throw new Error('Select one complete route to insert the module into.');
  design.modules.push(module);
  design.layout.positions[module.id] = position;
  design.layout.mode = 'proposed';
  design.changes.push({
    id: module.id + ':redirect', kind: 'redirect', refIds: [...refIds],
    targetId: module.id, operation,
    description: description || 'Route ' + (operation || 'the selected operation') + ' through ' + module.name + '.',
  }, {
    id: module.id + ':forward', kind: 'add', refIds: [], sourceId: module.id, targetId,
    type: 'unknown', operation,
    description: 'Continue ' + (operation || 'the selected operation') + ' from ' + module.name +
      '. Confirm the communication mechanism and contract during implementation.',
    inputs: '', outputs: '', effects: '', errors: '', constraints: '', preserve: '',
  });
  return design;
}
