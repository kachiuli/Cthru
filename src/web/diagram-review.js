import { badge, esc, revision } from './items.js';

const statuses = {
  matched:['Source match','green'], partial:['Partial','amber'], outstanding:['Outstanding','amber'],
  conflicting:['Conflict','red'], review:['Needs review','violet'],
};

export function reviewDiagram(report, {view,showDialog,onSource,onNotice,preserve}, locate, followUp) {
  const {summary,rows} = report;
  const files = new Map(view.snapshot.files.map(file => [file.path,file.id]));
  const limit = 20;
  let pending = summary.remaining > 0;
  let offset = 0;
  function show() {
    const results = pending ? rows.filter(row => row.status !== 'matched') : rows;
    const page = results.slice(offset,offset+limit);
    const sources = [];
    function citation(ref) {
      const fileId = files.get(ref.path);
      const label = esc(ref.path) + ' · L' + Number(ref.startLine);
      if (!fileId) return '<small>' + label + ' · unavailable</small>';
      return '<button type="button" class="dg-cite" data-proof="' +
        (sources.push({...ref,fileId})-1) + '">' + label + '</button>';
    }
    showDialog('Verify against code', `<div class="dialog-pad dg-results">
      <strong>${!summary.total ? 'No automatic checks available' : summary.review === summary.total ?
        'Agent review needed' : summary.matched + ' of ' + summary.total + ' structural checks match'}</strong>
      <p>${summary.requested} requested ${summary.requested === 1 ? 'change' : 'changes'} · ${summary.preserved} preservation ${summary.preserved === 1 ? 'check' : 'checks'} · snapshot ${esc(revision(report.snapshotRevision))}</p>
      <p>These checks compare source structure. Review responsibilities and test the behavior you want to preserve separately.</p>
      ${preserve ? '<p><strong>Check separately</strong> · ' + esc(preserve) + '</p>' : ''}
      <div class="dg-line">
        ${summary.remaining ? '<button class="button primary" data-follow>Follow-up prompt</button>' : ''}
        ${summary.remaining && summary.matched ? '<button class="button" data-filter>' +
          (pending ? 'Show all (' + rows.length + ')' : 'Needs attention (' + summary.remaining + ')') + '</button>' : ''}
        ${results.length > limit ? `<button class="button" data-prev ${offset ? '' : 'disabled'}>Previous</button>
          ${offset+1}–${offset+page.length} of ${results.length}
          <button class="button" data-next ${offset+page.length === results.length ? 'disabled' : ''}>Next</button>` : ''}
      </div>
      ${page.map((row,i) => `<article>${badge(...statuses[row.status])}
        <strong>${esc(row.summary)}</strong>
        <p>${esc(row.reason)}</p>
        ${row.type !== 'diagram' ? '<button class="button" data-locate="' + i + '">Show on ' +
          (row.action === 'removed' ? 'Existing' : 'Intended') + '</button>' : ''}
        ${row.evidence.slice(0,3).map(citation).join('')}
        ${row.evidence.length > 3 ? '<details><summary>More source examples (' + (row.evidence.length-3) +
          ')</summary>' + row.evidence.slice(3).map(citation).join('') + '</details>' : ''}
      </article>`).join('')}
    </div>`,true);
    const panel = document.querySelector('dialog[open] .dg-results');
    panel.closest('dialog').scrollTop = 0;
    panel.onclick = async event => {
      const button = event.target.closest('button');
      if (!button) return;
      const data = button.dataset;
      if ('follow' in data) return followUp();
      if ('proof' in data) {
        const {fileId,startLine,endLine} = sources[Number(data.proof)];
        try { await onSource(fileId,startLine,endLine); } catch (error) { onNotice(error.message); }
        return;
      }
      if ('locate' in data) {
        panel.closest('dialog').close();
        return locate(page[Number(data.locate)]);
      }
      if ('filter' in data) { pending = !pending; offset = 0; }
      if ('prev' in data) offset -= limit;
      if ('next' in data) offset += limit;
      show();
    };
  }
  show();
}
