import { repositoryCompatibility } from '../design/document.js';
import { MAX_FILES, MAX_FILE_LIMIT } from '../scan-options.js';
import { button, esc, icon, revision } from './items.js';
import { pendingDrafts, readDesignFile } from './design-files.js';
import { permitCheckoutChange } from './design-host.js';

async function checkedOpen(request, body, reuse) {
  const { design } = body;
  const confirmLayout = () => confirm('Only the package layout matches “' + design.name + '”. Is ' + body.path + ' the intended checkout?');
  if (reuse) {
    const catalog = await request('design-catalog', { scope: { nodeIds: [], refIds: [] } });
    const match = repositoryCompatibility(design.baseline.repository, catalog.repository,
      design.baseline.snapshotRevision === catalog.snapshotRevision);
    if (match.compatible) return {};
    if (!match.confirmable) throw new Error(match.detail);
    return confirmLayout() ? { confirmed: design } : null;
  }
  try {
    return { next: await request('open?overview=1', body) };
  } catch (error) {
    if (error.code === 'SCAN_BUDGET_REVIEW') {
      const suggested = error.details[0];
      const full = suggested <= 512 && confirm(error.message + ' Use ' + suggested + ' MiB for this scan?');
      if (!full && !confirm('Continue with limited coverage? Cancel to adjust the scope.')) return null;
      return checkedOpen(request, {...body, reviewBudget:false,
        ...(full && {scanSettings:{...body.scanSettings, budgetMiB:suggested}})}, false);
    }
    if (error.code !== 'DESIGN_REPOSITORY_CONFIRMATION_REQUIRED') throw error;
    if (!confirmLayout()) return null;
    return { next: await request('open?overview=1', { ...body, confirmRepository: true }), confirmed: design };
  }
}

export function openRepository({ withDesign, task, view, showDialog, request, allowWorkspaceChange, opened }) {
  const settings = { budgetMiB: 30, maxFiles: MAX_FILES, scope: ['**'] };
  showDialog(
    withDesign ? 'Open design' : 'Open repository',
    `<form id="open-form" class="dialog-pad"><p>Enter a directory on the machine running Cthru. The scanner reads its files without running the application.</p>${withDesign ? '<label class="field">Design file<input type="file" name="design" required accept=".cthru.json,.json"></label><p data-design-summary></p><p>Choose the checkout this design belongs to. You’ll edit a copy and keep the original file.</p>' : button('Try Checkout · Sample', 'open-sample', 'route', 'subtle-button', task)}<label class="field">Local repository path<input name="path" required autofocus value="${esc(view?.snapshot?.root ?? '')}" placeholder="C:\\dev\\my-project"></label><details class="scan-settings"><summary>Scan settings · use this repository’s defaults</summary><label><input type="checkbox" name="override"> Override saved or project settings for this scan</label><fieldset disabled><p>Scope controls which JavaScript and TypeScript files are parsed. Other files remain in the inventory.</p><label class="field">Parsing budget (MiB)<input name="budget" type="number" min="1" max="512" value="${Number(settings.budgetMiB) || 30}"></label><label class="field">Inventory file limit<input name="maxFiles" type="number" min="1" max="${MAX_FILE_LIMIT}" value="${Number(settings.maxFiles) || MAX_FILES}"><small>Caps all inventoried files independently of the parsing budget.</small></label><label class="field">Source scopes · one repository-relative glob per line<textarea name="scope" rows="4">${esc((settings.scope ?? ['**']).join('\n'))}</textarea></label></fieldset></details><div class="form-error" role="alert"></div><div class="dialog-actions">${button('Cancel', 'close', null)}<button type="submit" class="button primary">${icon('folder-open')}${withDesign ? 'Open design' : 'Open repository'}</button></div></form>`
  );
  const form = document.querySelector('#open-form');
  const recovery = document.createElement('details');
  recovery.innerHTML = '<summary>Unsaved designs in this browser</summary><div></div>';
  recovery.ontoggle = () => {
    if (!recovery.open) return;
    const content = recovery.querySelector('div');
    try {
      const drafts = pendingDrafts(window.localStorage);
      content.innerHTML = drafts.length ? '<p>Open the matching local project and choose Architecture design to recover a draft.</p>' +
        drafts.map(d => '<p><strong>' + esc(d.project) + '</strong> · ' + esc(d.name) + ' · ' +
          esc(new Date(d.updated).toLocaleString()) + '</p>').join('') : '<p>No unsaved drafts found.</p>';
    } catch { content.textContent = 'Browser storage is unavailable.'; }
  };
  form.querySelector('.scan-settings').after(recovery);
  if (withDesign && view.snapshot) form.elements.design.focus();
  else form.elements.path.select();
  form.elements.override.onchange = () => { form.querySelector('fieldset').disabled = !form.elements.override.checked; };
  const error = form.querySelector('.form-error');
  const picker = form.elements.design;
  let preview;
  if (picker) picker.onchange = () => {
    const file = picker.files[0];
    const summary = form.querySelector('[data-design-summary]');
    error.textContent = summary.textContent = '';
    preview = file && readDesignFile(file);
    preview?.then(({ design }) => {
      if (picker.files[0] === file) summary.textContent = [
        design.name, design.baseline.repository.name, revision(design.baseline.snapshotRevision),
        design.intent.objective,
      ].filter(Boolean).join(' · ');
    }).catch(e => { if (picker.files[0] === file) error.textContent = e.message; });
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]');
    if (submit.disabled) return;
    const file = picker?.files[0];
    const path = form.elements.path.value;
    const override = form.elements.override.checked;
    const scope = form.elements.scope.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    const dialog = form.closest('dialog');
    const preventClose = event => event.preventDefault();
    dialog.addEventListener('cancel', preventClose);
    const controls = dialog.querySelectorAll('button:enabled, input:enabled, textarea:enabled');
    for (const control of controls) control.disabled = true;
    submit.textContent = 'Checking…';
    try {
      const { design, raw } = file ? await (preview ?? readDesignFile(file)) : {};
      if (!allowWorkspaceChange() || !await permitCheckoutChange(view, path)) return;
      submit.textContent = 'Opening…';
      const result = await checkedOpen(request, {
        reviewBudget:true,
        path, design, stateRevision: view.stateRevision,
        ...(override && { scanSettings: { budgetMiB: Number(form.elements.budget.value),
          maxFiles: Number(form.elements.maxFiles.value), scope } }),
      }, file && !override && path === view.snapshot?.root);
      if (!result) return;
      form.closest('dialog')?.close();
      await opened(result, file && new File([raw], file.name));
    } catch (e) {
      error.textContent = e.message;
    } finally {
      dialog.removeEventListener('cancel', preventClose);
      for (const control of controls) control.disabled = false;
      submit.textContent = withDesign ? 'Open design' : 'Open repository';
    }
  };
}
