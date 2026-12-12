import { esc } from './items.js';
import { reviewCoverageSummary, reviewMarkdown, reviewRow, reviewSectionTitles } from '../change-review-text.js';
import { selectionFragment } from '../viewer-link.js';
import { agentWorkspaceInstructions, cliCommand, isWindowsRepository, shellLiteral } from './agent-request.js';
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
  onRequest,
}) {
  let depth = 1,
    excerpts = false,
    includeArchived = false,
    designOffset = 0,
    draftQuestion = '',
    supersedes = '',
    report,
    sequence = 0,
    message = '';
  const offsets = {};
  const openSections = new Map();
  const drafts = new Map();
  const sources = new Map();
  const setDirty = () => { host.dataset.dirty = String(Boolean(draftQuestion || supersedes || drafts.size)); };
  showDialog(
    'Review change',
    '<div class="dialog-pad change-review" aria-busy="true">Loading the current evidence…</div>',
    true,
  );
  const host = dialog.querySelector('.change-review');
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
    const windows = isWindowsRepository(view.snapshot.root);
    const quote = (v) => shellLiteral(v, windows);
    const cli = cliCommand(viewer ?? view, windows);
    const fragment = selectionFragment(report.repositoryId, 'repository', {
      view: 'review',
      request: item.id,
    });
    const selectedMembers = item.memberIds?.length
      ? '\nInvestigate these selected connection members specifically: ' + item.memberIds.join(', ') + '. '
      : '\n';
    return (
      'Investigate ' +
      item.question +
      selectedMembers +
      agentWorkspaceInstructions(view.snapshot.root, viewer ?? view) +
      '\nRead ' + cli + ' review --request ' +
      quote(item.id) +
      '. Submit any supported interpretations through ' + cli + ' submit. ' +
      'Read ' + cli + ' review for current repositoryId, snapshotRevision and stateRevision. Include those fields in an action JSON file alongside ' +
      JSON.stringify({
        action: 'answer',
        id: item.id,
        outcome: 'partial',
        recordIds: [],
        answer: 'Replace with the conclusion, evidence limits and remaining questions.',
      }) +
      '. Use outcome supported, partial, or no-supported-connection; list the actual submitted record IDs. A negative conclusion needs a relevant unresolved record with citations for what was inspected. Run ' + cli + ' review-save FILE.\nReturn to ' +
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
    const locateId = item.locateId || item.fileId ||
      (['dependencies','changes','interpretations','tests'].includes(section) ? item.id : null);
    const locate = locateId && item.status !== 'retracted';
    let html = `<strong>${locate ? link(locateId,title) : esc(title)}</strong><div>${esc(detail)}</div>`;
    for (const key of ['inputs','outputs','effects','errors']) {
      if (item[key]?.length) html += `<p>${key} · ${esc([item[key]].flat().join(', '))}</p>`;
    }
    for (const [side, observation] of Object.entries(item.contractSides ?? {}))
      html += `<p>${side === 'source' ? 'Sending side' : 'Receiving side'} · ${esc(observation.summary)}</p>`;
    html += citations(item.evidence);
    if (section === 'tests') {
      html += item.outcomes.length
        ? '<ul>'+item.outcomes.map(result => '<li>'+esc(result.title)+' · '+esc(result.status)+' · '+esc(result.runId)+(result.nameOnly?' · File and title match only, assertion unconfirmed':'')+(result.stale?' · Needs refresh':'')+'</li>').join('')+'</ul>'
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
      ${item.supersedes ? '<p>Replaces investigation <code>' + esc(item.supersedes) + '</code></p>' : ''}
      ${item.archived ? '<p><strong>Archived</strong> · Copy this ID to link a replacement question on another selection.</p><code>' + esc(item.id) + '</code>' : ''}
      ${item.selectionStatus === 'needs review' ? '<p>Original selection needs review. Select a current dependency and open a new investigation.</p>' : ''}
      ${item.answerStatus === 'needs review' ? '<p><strong>Saved answer needs review.</strong> Its recorded outcome remains ' + esc(item.outcome) + ', but the current linked records no longer provide the required evidence.</p>' : ''}
${item.selectionStatus === 'needs review' || item.archived ? '' : `<textarea aria-label="Request for coding agent" readonly>${esc(requestText(item))}</textarea>
      <button type="button" class="subtle-button" data-copy-request="${esc(item.id)}">Copy request</button>`}
      ${item.results.map(r => `<div>${esc(r.title)} · evidence ${esc(r.evidenceStatus || 'unavailable')} · freshness ${esc(r.status)}</div>`).join('')}
      ${item.archived ? `<button class="subtle-button" data-restore="${esc(item.id)}">Restore request</button>` :
        `<button class="subtle-button" data-archive="${esc(item.id)}">Archive request</button>`}</details>`;
    return `<li>${html}</li>`;
  }

  function section(name) {
    const p = report.sections[name];
    const defaultOpen = (['changes','findings'].includes(name) && p.total) || (name==='dependencies' && selectionId!=='repository') ||
      (name==='requests' && requestId);
    const open = openSections.has(name) ? openSections.get(name) : defaultOpen;
    const currentOffset = p.offset ?? offsets[name] ?? 0;
    return `<details data-review-section="${esc(name)}" ${open?'open':''}><summary>${esc(reviewSectionTitles[name])} · ${p.total}</summary>
      ${p.items.length ? `<ul>${p.items.map(item=>row(item,name)).join('')}</ul>` :
        `<p>${p.total?'No items on this page.':'No matching records.'}</p>`}
      ${p.total>p.items.length ? `<div class="review-section-pager"><small>${currentOffset + 1}–${Math.min(currentOffset + p.items.length,p.total)} displayed · ${p.total} total</small>
      <button type="button" class="subtle-button" data-page-section="${esc(name)}" data-page-direction="previous" ${currentOffset?'':'disabled'}>Previous</button>
      <button type="button" class="subtle-button" data-page-section="${esc(name)}" data-page-direction="next" ${p.nextOffset===null?'disabled':''}>Next</button></div>` : ''}</details>`;
  }

  function designResults(design) {
    if (!design) return '';
    const results = [...design.results,...(design.acceptanceChecks ?? [])],
      shown = results.slice(designOffset,designOffset + 100);
    return `<section><h3>Design verification</h3><strong>${esc(design.evidenceVerdict?.status || 'Needs review')}</strong>
      · ${design.summary.implemented} of ${design.summary.total} requirements implemented
      <ul>${shown.map(r =>
        `<li>${esc(r.title||r.id)} · ${esc(r.status)}<div>${esc(r.reason)}</div>
        ${citations(r.evidence?.citations ?? r.assessment?.evidence)}</li>`).join('')}</ul>
      ${results.length > 100 ? `<div class="review-section-pager"><small>${designOffset + 1}–${Math.min(designOffset + shown.length,results.length)} displayed · ${results.length} total</small>
      <button type="button" class="subtle-button" data-design-page="previous" ${designOffset?'':'disabled'}>Previous</button>
      <button type="button" class="subtle-button" data-design-page="next" ${designOffset + shown.length < results.length?'':'disabled'}>Next</button></div>` : ''}</section>`;
  }

  function activeControl() {
    const active = document.activeElement;
    if (!active || !host.contains(active)) return null;
    if (active.dataset.pageSection) return {
      selector: `[data-page-section="${CSS.escape(active.dataset.pageSection)}"][data-page-direction="${CSS.escape(active.dataset.pageDirection)}"]`,
      fallback: `[data-page-section="${CSS.escape(active.dataset.pageSection)}"]:not([disabled])`,
    };
    if (active.dataset.designPage) return {
      selector: `[data-design-page="${CSS.escape(active.dataset.designPage)}"]`,
      fallback: '[data-design-page]:not([disabled])',
    };
    if (active.dataset.copyRequest)
      return { selector: `[data-copy-request="${CSS.escape(active.dataset.copyRequest)}"]` };
    for (const attribute of ['mark','depth','download','excerpts','archived'])
      if (active.hasAttribute('data-' + attribute)) return { selector: `[data-${attribute}]` };
    if (active.name) return { selector: `[name="${CSS.escape(active.name)}"]` };
    return null;
  }

  function render() {
    const coverage = report.coverage;
    const focusSelector = activeControl();
    const expanded = new Set([...host.querySelectorAll('details[open] > form[data-endorse]')].map(f => f.dataset.endorse));
    const available = Object.keys(reviewSectionTitles);
    const empty = available.filter(name => !report.sections[name].total);
    const partial = available.some(name => report.sections[name].items.length < report.sections[name].total);
    host.removeAttribute('aria-busy');
    host.innerHTML = `<h3>${esc(report.selection.title)}</h3><p>${esc(report.repositoryName)} · ${esc(report.snapshotRevision.slice(0,20))}</p>
      <p>${report.baseline ? 'Compared with the scan marked reviewed on '+esc(new Date(report.baseline.at).toLocaleString())+'.'
        : 'Mark this repository scan reviewed to compare future changes. The baseline covers the entire checkout.'}
        ${report.baseline?.settingsChanged ? 'Scan scope or budget changed. Check coverage before interpreting differences.' : ''}</p>
      <div class="review-actions"><button class="button" data-mark>${report.baseline ? 'Replace baseline' : 'Set comparison baseline'}</button>
      <button class="button" data-depth>${depth===1?'Include one more dependency hop':'Show direct impact'}</button>
      <button class="button" data-download>${partial ? 'Export displayed pages' : 'Download Markdown'}</button>
      ${partial ? '<button class="button" data-complete>Export all rows</button>' : ''}
      <label><input type="checkbox" data-excerpts ${excerpts?'checked':''}> Include source excerpts</label>
      <label><input type="checkbox" data-archived ${includeArchived?'checked':''}> Show archived investigations</label></div>
      <p role="status" data-review-status>${esc(report.selection.warning || message)}</p>
      ${designResults(report.design)}${available.filter(name=>!empty.includes(name)).map(section).join('')}
      ${empty.length ? '<details><summary>Other evidence · '+empty.length+' empty sections</summary><p>'+
        empty.map(name => name === 'changes' && !report.baseline ? 'Changes available after setting a baseline' : esc(reviewSectionTitles[name])).join(' · ')+'</p></details>' : ''}
      <details><summary>Coverage and evidence limits</summary><p>${esc(reviewCoverageSummary(coverage))}.
      A dependency or a nearby test alone does not establish behavior.</p></details>
      <form data-ask><label>Question for my coding agent<textarea name="question" rows="2" required maxlength="2000" placeholder="What could change for receipt retrieval?">${esc(draftQuestion)}</textarea></label>
      <details ${supersedes ? 'open' : ''}><summary>Replace an archived investigation</summary>
        <label>Previous investigation ID<input name="supersedes" value="${esc(supersedes)}" placeholder="request:…"></label></details>
      <button class="button">Prepare investigation</button></form>`;
    for (const form of host.querySelectorAll('[data-endorse]')) {
      if (expanded.has(form.dataset.endorse) || drafts.has(form.dataset.endorse)) form.closest('details').open = true;
      for (const [key,value] of Object.entries(drafts.get(form.dataset.endorse) ?? {})) form.elements[key].value = value;
    }
    for (const b of host.querySelectorAll('[data-review-source]')) {
      const text = sources.get(sourceKey(b));
      if (text) showSource(b,text);
    }
    setDirty();
    if (focusSelector) {
      const preferred = host.querySelector(focusSelector.selector);
      (preferred?.disabled ? host.querySelector(focusSelector.fallback) : preferred)?.focus();
    }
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
        offset: 0,
        offsets,
        excerpts,
        includeArchived,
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
    if (result.requestId) {
      draftQuestion = '';
      supersedes = '';
      openSections.set('requests', true);
      onRequest?.(requestId);
    }
    if (action.action === 'endorse') drafts.delete(action.id);
    for (const name of Object.keys(offsets)) offsets[name] = 0;
    message = result.requestId
      ? 'Investigation saved. Copy the request under Investigations.'
      : 'Saved to this checkout.';
    await load();
  }
  const error = (e) => {
    const status = host.querySelector('[data-review-status]');
    if (status) status.textContent = e.message;
  };
  const sourceKey = b => JSON.stringify([b.dataset.reviewSource,b.dataset.line,b.dataset.end]);
  function showSource(b,text) {
    const pre = document.createElement('pre');
    pre.textContent = text;
    b.after(pre);
    b.setAttribute('aria-expanded','true');
  }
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
        for (const name of Object.keys(offsets)) offsets[name] = 0;
        await load();
      } else if (b.dataset.pageSection) {
        const p = report.sections[b.dataset.pageSection];
        offsets[b.dataset.pageSection] = b.dataset.pageDirection === 'next'
          ? p.nextOffset
          : Math.max(0,(p.offset ?? offsets[b.dataset.pageSection] ?? 0) - 30);
        await load();
      } else if (b.dataset.designPage) {
        const count = report.design.results.length + (report.design.acceptanceChecks?.length ?? 0);
        designOffset = b.dataset.designPage === 'next'
          ? Math.min(designOffset + 100,Math.max(0,count - 1))
          : Math.max(0,designOffset - 100);
        render();
      } else if (b.hasAttribute('data-download')) saveReport(report);
      else if (b.hasAttribute('data-complete')) {
        b.disabled = true;
        try {
          const complete = await request('change-review', {
            selectionId, memberIds, design, confirmRepository, requestId, depth, excerpts, includeArchived,
            exportRows: true, stateRevision: report.stateRevision,
          });
          saveReport(complete);
        } finally { b.disabled = false; }
      }
      else if (b.dataset.copyRequest) {
        const item = Object.values(report.sections).flatMap((p) => p.items)
          .find((candidate) => candidate.id === b.dataset.copyRequest);
        if (item) {
          await navigator.clipboard.writeText(requestText(item));
          message = 'Coding-agent request copied.';
          const status = host.querySelector('[data-review-status]');
          if (status) status.textContent = message;
        }
      }
      else if (b.dataset.removeWorkflow && confirm('Remove this saved workflow?'))
        await mutate({ action: 'remove-workflow', id: b.dataset.removeWorkflow });
      else if (b.dataset.archive) await mutate({ action: 'archive-request', id: b.dataset.archive });
      else if (b.dataset.restore) await mutate({ action: 'restore-request', id: b.dataset.restore });
      else if (b.dataset.reviewSource) {
        const key = sourceKey(b);
        if (sources.delete(key)) {
          b.nextElementSibling?.remove();
          b.setAttribute('aria-expanded','false');
          return;
        }
        const src = await request('source', {
          fileId: b.dataset.reviewSource,
          startLine: Number(b.dataset.line),
          endLine: Math.min(Number(b.dataset.end), Number(b.dataset.line) + 39),
        });
        const text = src.text + (src.endLine < Number(b.dataset.end)
          ? '\n… Showing through line ' + src.endLine + '. Open the file to inspect the full citation.' : '');
        sources.set(key,text);
        showSource(b,text);
      } else if (b.dataset.reviewLocate) {
        if (host.dataset.dirty === 'true' && !confirm('Discard your unsaved review edits?')) return;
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
    } else if (e.target.hasAttribute('data-archived')) {
      includeArchived = e.target.checked;
      offsets.requests = 0;
      await load();
    }
  });
  host.addEventListener('input', (e) => {
    if (e.target.name === 'question') draftQuestion = e.target.value;
    if (e.target.name === 'supersedes') supersedes = e.target.value;
    const form = e.target.closest('[data-endorse]');
    if (form) drafts.set(form.dataset.endorse, Object.fromEntries(new FormData(form)));
    setDirty();
  });
  host.addEventListener('toggle', (e) => {
    const section = e.target.dataset.reviewSection;
    if (section) openSections.set(section,e.target.open);
  }, true);
  host.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target,
      fields = Object.fromEntries(new FormData(form));
    try {
      if (form.hasAttribute('data-ask')) await mutate({ action: 'ask', selectionId: report.selection.id,
        memberIds: report.selection.memberIds, ...fields });
      else if (form.dataset.endorse) await mutate({ action: 'endorse', id: form.dataset.endorse, ...fields });
    } catch (err) {
      error(err);
    }
  });
  await load();
}
