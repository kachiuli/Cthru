import { esc, words } from './items.js';

export function designGovernance(design, catalog, selected, report) {
  const rules = catalog.rules || [];
  const known = new Map(rules.map(rule => [rule.id, rule]));
  const chosen = design.governance.ruleIds;
  if (!rules.length && !chosen.length) return '';
  const ids = [...new Set([...chosen, ...known.keys()])];
  const files = new Set(selected?.fileIds ?? (selected?.fileId ? [selected.fileId] : [selected?.id]));
  const assessments = report?.governance?.assessments || [];
  const plannedScopes = (report?.governance?.plannedScopes ?? []).filter(item => item.moduleId === selected?.id);
  const cards = ids.map(id => {
    const rule = known.get(id);
    const applies = rule?.evaluation?.includedFileIds?.some(fid => files.has(fid));
    const exception = design.governance.exceptions.find(item => item.ruleId === id) ?? {};
    const planned = plannedScopes.find(item => item.ruleId === id);
    const comparisons = assessments.filter(item => item.ruleId === id).map(item => {
      const change = design.changes.find(candidate => candidate.id === item.changeId);
      const label = change?.description || change?.operation || (change ? words(change.kind) : item.changeId);
      return '<li>' + esc(words(item.status)) + ' · ' + esc(label) + '</li>';
    }).join('');
    const scopeLabel = applies ? ' · applies to current files'
      : planned?.status === 'applies' && planned.scopeKind === 'exact-path' ? ' · will apply at planned path'
        : planned?.status === 'applies' ? ' · some planned files may be governed'
        : planned?.status === 'excluded' ? ' · planned path excluded'
          : planned?.status === 'uncertain' ? ' · planned path requires review' : '';
    return '<details><summary>' + esc(rule?.title || id) + scopeLabel + '</summary>' +
      '<p>' + esc(rule?.requirement || 'This saved rule reference is missing from the active workspace.') + '</p>' +
      (planned ? '<p>Planned path <code>' + esc(planned.path) + '</code>' +
        (planned.probePath !== planned.path ? ' · probe <code>' + esc(planned.probePath) + '</code>' : '') +
        ' · ' + esc(planned.reason) + '</p>' : '') +
      (rule ? '<p>' + esc(rule.categories.join(' · ')) + ' · ' + esc(words(rule.evaluation?.status)) + '</p>' : '') +
      (rule?.evaluation?.findingCount ? '<p>Across the rule scope, ' + rule.evaluation.violationCount +
        ' confirmed violation findings and ' + rule.evaluation.unresolvedCount + ' unresolved findings.</p>' : '') +
      (comparisons ? '<ul>' + comparisons + '</ul>' : '') +
      '<label><input type="checkbox" name="ruleId" value="' + esc(id) + '"' + (chosen.includes(id) ? ' checked' : '') +
      '> Link this requirement to the design</label>' +
      '<label>Reason for an intentional exception<textarea data-exception-rule="' + esc(id) +
      '" rows="2">' + esc(exception.reason ?? '') + '</textarea></label>' +
      '<label>Owner<input data-exception-owner="' + esc(id) + '" value="' + esc(exception.owner ?? '') + '"></label>' +
      '<label>Approved by<input data-exception-approver="' + esc(id) + '" value="' + esc(exception.approvedBy ?? '') + '"></label>' +
      '<label>Issue or decision link<input data-exception-issue="' + esc(id) + '" value="' + esc(exception.issue ?? '') + '"></label>' +
      '<label>Review after<input type="date" data-exception-review="' + esc(id) + '" value="' +
      esc(exception.reviewAfter?.slice(0, 10) ?? '') + '"></label></details>';
  }).join('');
  return '<details class="design-inspector-block design-governance"><summary>Poteto rules (' + ids.length +
    ')</summary><form data-design-form="governance">' + cards + '<button class="button">Save rule references</button></form></details>';
}

export function applyDesignGovernance(design, form, catalog) {
  const ruleIds = [...form.querySelectorAll('[name="ruleId"]:checked')].map(input => input.value);
  const exceptions = [...form.querySelectorAll('[data-exception-rule]')].filter(input => input.value.trim())
    .map(input => {
      const id = input.dataset.exceptionRule;
      const field = name => form.querySelector('[' + name + '="' + CSS.escape(id) + '"]')?.value.trim();
      const owner = field('data-exception-owner');
      const approvedBy = field('data-exception-approver');
      const issue = field('data-exception-issue');
      const reviewAfter = field('data-exception-review');
      return { ruleId: id, reason: input.value.trim(),
        ...(owner ? { owner } : {}), ...(approvedBy ? { approvedBy } : {}), ...(issue ? { issue } : {}),
        ...(reviewAfter ? { reviewAfter: reviewAfter + 'T00:00:00.000Z' } : {}) };
    });
  const linked = [...new Set([...ruleIds, ...exceptions.map(item => item.ruleId)])];
  const fingerprints = { ...design.governance.ruleFingerprints };
  for (const rule of catalog.rules) if (linked.includes(rule.id)) fingerprints[rule.id] = rule.fingerprint;
  design.governance = { ruleIds: linked, exceptions,
    ruleFingerprints: Object.fromEntries(Object.entries(fingerprints).filter(([id])=>linked.includes(id))) };
}
