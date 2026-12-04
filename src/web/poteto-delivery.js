import { esc } from './items.js';

const taskNames = { implement: 'Implementation', review: 'Code review', test: 'Testing' };

export function renderDeliveryResult(result, task) {
  const configuredAgents = result.configuredAgents ?? result.agents ?? [];
  const taskGuidance = result.taskGuidance ?? result.instruction ?? null;
  const conflicts = result.conflicts ?? [];
  return `<h3>${esc(result.scopeLabel)}</h3><p>${esc(result.reason)}</p><dl class="kv">
    <div><dt>Rule scope</dt><dd>${result.governed ? 'This path is governed.' : esc(result.scopeLabel)}</dd></div>
    <div><dt>${esc(taskNames[result.task ?? task])} guidance</dt><dd>${esc(taskGuidance || 'No extra guidance is configured for this task. The rule scope and supported checks still apply.')}</dd></div>
    <div><dt>Configured coding-agent adapters</dt><dd>${esc(configuredAgents.join(', ') || (result.localPreview ? 'Local workspace preview' : 'None configured'))}</dd></div>
    <div><dt>Static analysis</dt><dd>${esc(result.checkDescription)}</dd></div>
    <div><dt>CI policy</dt><dd>${esc(result.ciDescription)}</dd></div>
    <div><dt>Authority sources</dt><dd>${result.authority.length ? result.authority.map(item => `<code>${esc(item)}</code>`).join('<br>') : 'None declared'}</dd></div></dl>
    ${conflicts.length ? `<div class="notice delivery-conflicts"><strong>${conflicts.every(conflict => conflict.status === 'potential') ? 'Potential conflicts for future files' : 'Conflicting requirements'}</strong>${conflicts.map(conflict => `<p>${esc(conflict.message)}</p>`).join('')}</div>` : ''}
    ${result.sync ? `<p class="quiet">${esc(result.sync)}</p>` : ''}`;
}

export function openDeliveryPreview({ view, entry, dialog, showDialog, request }) {
  const first = entry.evaluation.scope.find(item => item.status === 'applies') ?? entry.evaluation.scope[0];
  const defaultPath = view.snapshot.files.find(file => file.id === first?.fileId)?.path ?? '';
  showDialog('Who receives this rule?', `<div class="dialog-pad"><h3>${esc(entry.rule.title)}</h3>
    <form class="delivery-form"><label class="field">Repository-relative path<input name="path" required placeholder="src/new-file.ts" value="${esc(defaultPath)}"></label>
    <label class="field">Agent task<select name="task">${Object.entries(taskNames).map(([value,label]) =>
      `<option value="${value}">${label}</option>`).join('')}</select></label>
    <button class="button primary" type="submit">Preview delivery</button></form>
    <div class="delivery-result" aria-live="polite"></div></div>`, true);
  const form = dialog.querySelector('.delivery-form');
  const output = dialog.querySelector('.delivery-result');
  let generation = 0;
  async function preview() {
    const requested = ++generation;
    const path = form.elements.path.value.trim();
    if (!path) return;
    output.textContent = 'Checking scope…';
    try {
      const result = await request('poteto-delivery', { path, task: form.elements.task.value,
        ruleId: entry.rule.id, stateRevision: view.stateRevision });
      if (requested !== generation) return;
      output.innerHTML = renderDeliveryResult(result, form.elements.task.value);
    } catch (error) {
      if (requested === generation) output.textContent = error.message;
    }
  }
  form.addEventListener('submit', event => { event.preventDefault(); void preview(); });
  form.elements.task.addEventListener('change', preview);
  form.elements.path.addEventListener('input', () => { generation++; output.textContent = 'Preview the new path to see its recipients.'; });
  return preview();
}
