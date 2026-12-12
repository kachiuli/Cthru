import { esc } from './text.js';
import { executionEvidenceLabel, executionPage } from '../design/verification-presentation.js';

function evidenceId(run, item) {
  return encodeURIComponent(run) + (item ? '/' + encodeURIComponent(item) : '');
}

function optionsHtml({ items }) {
  function group(title, runs) {
    if (!runs.length) return '';
    return '<optgroup label="' + title + '">' + runs.map(run => {
      const whole = run.includeExecution
        ? '<option value="' + esc(evidenceId(run.id)) + '">' + esc(executionEvidenceLabel(run)) +
          ' · entire execution · ' + esc(run.id) + '</option>' : '';
      return whole + run.testCases.map(item =>
        '<option value="' + esc(evidenceId(run.id, item.id)) + '">' +
        esc(executionEvidenceLabel(run, item)) + ' · ' + esc(run.id) + ' · ' + esc(item.id) + '</option>'
      ).join('');
    }).join('') + '</optgroup>';
  }
  return '<option value="">Choose later</option>' +
    group('Current evidence', items.filter(run => !run.stale)) +
    group('History · older evidence', items.filter(run => run.stale));
}

function range({ offset, limit, total }) {
  if (!total) return 'No matching runs or cases';
  return (offset + 1) + '–' + Math.min(total, offset + limit) + ' of ' + total + ' choices';
}

function runDetails(page, revision) {
  return page.items.map(run => '<p>' + esc(executionEvidenceLabel(run)) +
    ' · ' + esc(run.id) +
    (run.snapshotRevision && run.snapshotRevision !== revision ? ' · Older source snapshot' : '') +
    (run.staleRuleIds?.length ? ' · Rule evidence needs review: ' + esc(run.staleRuleIds.join(', ')) : '') +
    '</p>').join('');
}

export function evidencePicker(report) {
  const page = report.evidencePage ?? executionPage(report.executions ?? []);
  const pages = page.total > page.limit;
  return (pages ? '<label>Find a run or case<input type="search" data-case-search maxlength="500" placeholder="Test name, command, file or ID"></label>' +
    '<div class="evidence-pages"><button type="button" data-case-back disabled>Previous</button>' +
    '<span role="status" data-case-count>' + range(page) + '</span><button type="button" data-case-next>Next</button></div>' : '') +
    '<label>Recorded evidence<select name="execution">' + optionsHtml(page) + '</select></label>' +
    (page.total ? '<details><summary>Recorded test executions (' + report.executions.length + ')' + (pages ? ' · this page' : '') +
      '</summary><div data-run-details>' + runDetails(page, report.snapshotRevision) + '</div></details>' : '');
}

// A search, page change or replacement must never silently clear an existing link.
function selectEvidence(select, value, label) {
  select.value = value;
  if (!value || select.value === value) return;
  const pinned = new Option('Selected · ' + label, value);
  select.add(pinned, 1);
  select.value = value;
}

export function selectLinkedEvidence(select, check, result) {
  const { executionId, testCaseId } = check;
  const label = result?.execution ? executionEvidenceLabel(result.execution, result.testCase) : 'Evidence unavailable';
  selectEvidence(select, executionId ? evidenceId(executionId, testCaseId) : '',
    [label, executionId, testCaseId].filter(Boolean).join(' · '));
}

export function connectEvidenceSearch(host, report, request) {
  const search = host.querySelector('[data-case-search]');
  if (!search) return;
  const form = search.form;
  const select = form.elements.namedItem('execution');
  const count = form.querySelector('[data-case-count]');
  const back = form.querySelector('[data-case-back]');
  const next = form.querySelector('[data-case-next]');
  const initial = report.evidencePage ?? executionPage(report.executions ?? []);
  let page = initial;
  let generation = 0, timer;
  function show(result, value = '') {
    page = result;
    const label = select.selectedOptions[0]?.textContent.replace(/^Selected · /, '');
    select.innerHTML = optionsHtml(page);
    selectEvidence(select, value, label);
    count.textContent = range(page);
    back.disabled = page.offset === 0;
    next.disabled = page.offset + page.limit >= page.total;
    form.querySelector('[data-run-details]').innerHTML = runDetails(page, report.snapshotRevision);
  }
  async function load(offset) {
    clearTimeout(timer);
    const key = ++generation;
    back.disabled = next.disabled = true;
    count.textContent = 'Finding evidence…';
    try {
      const result = await request('design-evidence', {
        revision: report.snapshotRevision, stateRevision: report.stateRevision,
        executionIds: report.executions.map(run => run.id), query: search.value, offset,
      });
      if (key !== generation || !search.isConnected) return;
      show(result, select.value);
    } catch (error) {
      if (key === generation && search.isConnected)
        count.textContent = 'Keeping previous choices. ' + error.message;
    }
  }
  search.oninput = () => {
    ++generation;
    clearTimeout(timer);
    back.disabled = next.disabled = true;
    timer = setTimeout(() => load(0), 180);
  };
  search.onkeydown = event => {
    if (event.key === 'Enter') { event.preventDefault(); load(0); }
  };
  back.onclick = () => load(Math.max(0, page.offset - page.limit));
  next.onclick = () => load(page.offset + page.limit);
  form.addEventListener('reset', () => {
    clearTimeout(timer);
    ++generation;
    show(initial);
  });
}
