import { esc } from './items.js';
import { reviewMarkdown, reviewRow, reviewSectionTitles } from '../change-review-text.js';
import { selectionFragment } from '../viewer-link.js';
import { agentWorkspaceInstructions, isWindowsRepository, shellLiteral } from './agent-request.js';
import './change-review.css';

function saveReport(report) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([reviewMarkdown(report)], { type: 'text/markdown;charset=utf-8' }));
  a.download = 'cthru-change-review.md';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function openChangeReview({
  selectionId = 'repository',
  memberIds,
  design,
  request,
  showDialog,
  dialog,
  select,
  view,
  viewer,
  refresh,
  confirmRepository = false,
  requestId,
}) {
  let offset = 0,
    depth = 1,
    excerpts = false,
    report,
    sequence = 0,
    message = '';
  showDialog(
    'Review change',
    '<div class="dialog-pad change-review" aria-busy="true">Loading the current evidence…</div>',
    true,
  );
  const host = dialog.querySelector('.change-review');
  const anchor = memberIds?.length ? memberIds[0] : selectionId;
  function link(id, title) {
    return (
      '<button type="button" class="subtle-button" data-review-locate="' +
      esc(id) +
      '">' +
      esc(title) +
      '</button>'
    );
  }
  function requestText(item) {
    const quote = (v) => shellLiteral(v, isWindowsRepository(view.snapshot.root));
    const fragment = selectionFragment(report.repositoryId, item.selectionId, {
      view: 'review',
      request: item.id,
    });
    return (
      'Investigate ' +
      item.question +
      '\n' +
      agentWorkspaceInstructions(view.snapshot.root, viewer ?? view) +
      '\nRead cthru context ' +
      quote(item.selectionId) +
      '. Submit any supported interpretations through cthru submit. ' +
      'Read cthru review for current repositoryId, snapshotRevision and stateRevision. Include those fields in an action JSON file alongside ' +
      JSON.stringify({
        action: 'answer',
        id: item.id,
        outcome: 'partial',
        recordIds: [],
        answer: 'Replace with the conclusion, evidence limits and remaining questions.',
      }) +
      '. Use outcome supported, partial, or no-supported-connection; list the actual submitted record IDs. Run cthru review-save FILE.\nReturn to ' +
      location.origin +
      '/' +
      fragment
    );
  }
  const filePaths = new Map(view.snapshot.files.map(file => [file.id,file.path]));
  function citations(refs = []) {
    if (!refs.length) return '';
    return `<small>${refs.slice(0, 8).map(ref => `<button type="button" class="subtle-button"
      data-review-source="${esc(ref.fileId)}" data-line="${esc(ref.startLine)}" data-end="${esc(ref.endLine)}">
      ${esc(filePaths.get(ref.fileId) || ref.fileId)} · ${esc(ref.startLine)}–${esc(ref.endLine)}</button>`).join(' ')}
      ${refs.length > 8 ? 'Showing 8 of '+refs.length+' citations.' : ''}</small>`;
  }

  function row(item, section) {
    const {title, detail} = reviewRow(item);
    const locate = ['dependencies','changes','interpretations','tests'].includes(section) && item.id && item.status !== 'retracted';
    let html = `<strong>${locate ? link(item.locateId || item.id,title) : esc(title)}</strong><div>${esc(detail)}</div>`;
    for (const key of ['inputs','outputs','effects','errors']) {
      if (item[key]?.length) html += `<p>${key} · ${esc([item[key]].flat().join(', '))}</p>`;
    }
    for (const [side, observation] of Object.entries(item.contractSides ?? {}))
      html += `<p>${side === 'source' ? 'Sending side' : 'Receiving side'} · ${esc(observation.summary)}</p>`;
    html += citations(item.evidence);
    if (section === 'tests') {
      html += item.outcomes.length
        ? '<ul>'+item.outcomes.map(result => '<li>'+esc(result.title)+' · '+esc(result.status)+' · '+esc(result.runId)+(result.stale?' · Needs refresh':'')+'</li>').join('')+'</ul>'
        : '<p>No recorded outcome for '+esc(item.testCase)+'.</p>';
      if (item.outcomeCount > item.outcomes.length) html += '<small>Showing the latest '+item.outcomes.length+' of '+item.outcomeCount+' outcomes.</small>';
    }

    if (section === 'interpretations') html += `<details><summary>Review this interpretation</summary>
      <form data-endorse="${esc(item.id)}"><label>Your name<input name="reviewer" required maxlength="100"></label>
      <label>Decision<select name="decision"><option>endorsed</option><option>disputed</option></select></label>
      <label>Reason<input name="reason" required maxlength="1500"></label><button class="button">Save review</button></form></details>`;
    if (section === 'workflows') html += `<ol>${item.steps.map(s =>
      `<li>${s.status === 'missing' ? esc(s.title) : link(s.id,s.title)} · ${esc(s.status)}
       <div>${esc(s.description)}</div></li>`).join('')}</ol>
      <p>Reader-selected steps. Execution order requires its own evidence.</p>
      ${item.gaps.map(g => `<div>Open question · ${esc(g)}</div>`).join('')}
      <button class="subtle-button" data-remove-workflow="${esc(item.id)}">Remove saved workflow</button>`;
    if (section === 'requests') html += `<details ${item.id===requestId?'open':''}><summary>Agent handoff and results</summary>
      <textarea aria-label="Request for coding agent" readonly>${esc(requestText(item))}</textarea>
      ${item.results.map(r => `<div>${esc(r.title)} · ${esc(r.status)}</div>`).join('')}
      ${item.outcome==='open'?'':`<button class="subtle-button" data-archive="${esc(item.id)}">Archive request</button>`}</details>`;
    return `<li>${html}</li>`;
  }

  function section(name) {
    const p = report.sections[name];
    const open = (['changes','findings'].includes(name) && p.total) || (name==='dependencies' && selectionId!=='repository') ||
      (name==='requests' && requestId);
    return `<details ${open?'open':''}><summary>${esc(reviewSectionTitles[name])} · ${p.total}</summary>
      ${p.items.length ? `<ul>${p.items.map(item=>row(item,name)).join('')}</ul>` :
        `<p>${p.total?'No items on this page.':'No matching records.'}</p>`}
      ${p.total>p.items.length ? `<small>${p.items.length} displayed · ${p.total} total</small>` : ''}</details>`;
  }

  function designResults(design) {
    if (!design) return '';
    return `<section><h3>Design verification</h3><strong>${esc(design.evidenceVerdict?.status || 'Needs review')}</strong>
      · ${design.summary.implemented} of ${design.summary.total} requirements implemented
      <ul>${[...design.results,...(design.acceptanceChecks ?? [])].map(r =>
        `<li>${esc(r.title||r.id)} · ${esc(r.status)}<div>${esc(r.reason)}</div>
        ${citations(r.evidence?.citations ?? r.assessment?.evidence)}</li>`).join('')}</ul></section>`;
  }

  function render() {
    const coverage = report.coverage;
    host.removeAttribute('aria-busy');
    host.innerHTML = `<h3>${esc(report.selection.title)}</h3><p>${esc(report.repositoryName)} · ${esc(report.snapshotRevision.slice(0,20))}</p>
      <p>${report.baseline ? 'Compared with the scan marked reviewed on '+esc(new Date(report.baseline.at).toLocaleString())+'.'
        : 'Mark this repository scan reviewed to compare future changes. The baseline covers the entire checkout.'}
        ${report.baseline?.settingsChanged ? 'Scan scope or budget changed. Check coverage before interpreting differences.' : ''}</p>
      <div class="review-actions"><button class="button" data-mark>Mark reviewed</button>
      <button class="button" data-depth>${depth===1?'Include one more dependency hop':'Show direct impact'}</button>
      <button class="button" data-download>Download Markdown</button>
      <label><input type="checkbox" data-excerpts ${excerpts?'checked':''}> Include source excerpts</label></div>
      <p role="status" data-review-status>${esc(message)}</p>
      ${designResults(report.design)}${Object.keys(reviewSectionTitles).map(section).join('')}
      <div class="review-actions"><button class="button" data-prev ${offset?'':'disabled'}>Previous page</button>
      <button class="button" data-next ${Object.values(report.sections).some(p=>p.nextOffset!==null)?'':'disabled'}>Next page</button></div>
      <details><summary>Coverage and evidence limits</summary><p>${coverage.parsedFiles} files parsed · ${coverage.unresolvedInternal}
      unresolved internal references · ${coverage.unresolvedConfig} with incomplete configuration · ${coverage.computedReferences} computed.
      A dependency or a nearby test alone does not establish behavior.</p></details>
      <form data-ask><label>Question for my coding agent<input name="question" required maxlength="2000" placeholder="What could change for receipt retrieval?"></label>
      <button class="button">Prepare investigation</button></form>`;
  }
  async function load() {
    const token = ++sequence;
    try {
      const result = await request('change-review', {
        selectionId,
        memberIds,
        design,
        confirmRepository,
        requestId,
        depth,
        offset,
        excerpts,
      });
      if (token === sequence && host.isConnected) {
        report = result;
        render();
      }
    } catch (err) {
      if (token === sequence && host.isConnected) host.textContent = err.message;
    }
  }
  async function mutate(action) {
    const result = await request('review-action', {
      ...action,
      repositoryId: report.repositoryId,
      revision: report.snapshotRevision,
      stateRevision: report.stateRevision,
    });
    await refresh?.();
    requestId = result.requestId || requestId;
    offset = 0;
    message = result.requestId
      ? 'Investigation saved. Copy the request under Investigations.'
      : 'Saved to this checkout.';
    await load();
  }
  const error = (e) => {
    const status = host.querySelector('[data-review-status]');
    if (status) status.textContent = e.message;
  };
  host.addEventListener('click', async (event) => {
    const b = event.target.closest('button');
    if (!b) return;
    try {
      if (
        b.hasAttribute('data-mark') &&
        (!report.baseline || confirm('Replace the saved comparison baseline with this scan?'))
      )
        await mutate({ action: 'mark-reviewed' });
      else if (b.hasAttribute('data-depth')) {
        depth = depth === 1 ? 2 : 1;
        offset = 0;
        await load();
      } else if (b.hasAttribute('data-next') || b.hasAttribute('data-prev')) {
        offset += b.hasAttribute('data-next') ? 30 : -30;
        await load();
      } else if (b.hasAttribute('data-download')) saveReport(report);
      else if (b.dataset.removeWorkflow && confirm('Remove this saved workflow?'))
        await mutate({ action: 'remove-workflow', id: b.dataset.removeWorkflow });
      else if (b.dataset.archive) await mutate({ action: 'archive-request', id: b.dataset.archive });
      else if (b.dataset.reviewSource) {
        const src = await request('source', {
          fileId: b.dataset.reviewSource,
          startLine: Number(b.dataset.line),
          endLine: Math.min(Number(b.dataset.end), Number(b.dataset.line) + 39),
        });
        const pre = document.createElement('pre');
        pre.textContent = src.text;
        b.parentElement.after(pre);
      } else if (b.dataset.reviewLocate) {
        dialog.close();
        await select?.(b.dataset.reviewLocate);
      }
    } catch (e) {
      error(e);
    }
  });
  host.addEventListener('change', async (e) => {
    if (e.target.hasAttribute('data-excerpts')) {
      excerpts = e.target.checked;
      await load();
    }
  });
  host.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target,
      fields = Object.fromEntries(new FormData(form));
    try {
      if (form.hasAttribute('data-ask')) await mutate({ action: 'ask', selectionId: anchor, ...fields });
      else if (form.dataset.endorse) await mutate({ action: 'endorse', id: form.dataset.endorse, ...fields });
    } catch (err) {
      error(err);
    }
  });
  await load();
}
