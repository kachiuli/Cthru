import { esc } from './items.js';
import { captureBaseline } from '../design/document.js';

const moduleKinds = new Set(['file', 'directory', 'component', 'package', 'group', 'proposed-module']);
export const isModuleBoundary = (node) => moduleKinds.has(node?.kind);
export const isModuleChange = (change) => ['retire-module', 'combine-modules'].includes(change?.kind);

export function moduleChangeTitle(change, title) {
  if (change.kind === 'retire-module') return 'Retire ' + title(change.nodeId);
  const sources = (change.moduleIds ?? []).map(title).join(' + ') || 'Undecided modules';
  return 'Combine ' + sources + ' into ' + title(change.targetId);
}

function note(label, name, value) {
  return (
    '<label>' + label + '<textarea name="' + name + '" rows="2">' + esc(value ?? '') + '</textarea></label>'
  );
}

export function moduleActionFields(kind, initial, title, design) {
  const hidden = '<input type="hidden" name="id" value="' + esc(initial.id ?? '') + '">';
  if (kind === 'discard-module') {
    const id = initial.nodeId;
    const connections = design.changes.filter((c) => c.sourceId === id || c.targetId === id).length;
    const checks = (design.acceptanceChecks ?? []).filter((c) => c.requirementId === id).length;
    return (
      '<input type="hidden" name="nodeId" value="' +
      esc(id) +
      '"><p>Delete <strong>' +
      esc(title(id)) +
      '</strong> from this proposal? Children move to its parent. ' +
      connections +
      ' connected changes will need an endpoint and ' +
      checks +
      ' linked acceptance checks will be removed. Undo restores this edit.</p>'
    );
  }
  const notes =
    note('Reason for the change', 'description', initial.description) +
    note('Behavior to preserve', 'preserve', initial.preserve);
  if (kind === 'retire-module')
    return (
      hidden +
      '<input type="hidden" name="nodeId" value="' +
      esc(initial.nodeId) +
      '"><p>Plan to remove <strong>' +
      esc(title(initial.nodeId)) +
      '</strong> as a separate module. Its current source and connections stay available in Current.</p>' +
      notes
    );
  return (
    hidden +
    '<label>Find modules in the loaded areas<input type="search" data-module-search></label>' +
    '<fieldset class="design-reference-list design-module-choices"><legend>Choose at least two modules</legend><div data-module-list></div>' +
    '<small data-module-count></small> <button type="button" class="subtle-button" data-more-modules>Show more</button></fieldset>' +
    '<button type="button" class="subtle-button" data-search-module-repo hidden>Search entire repository</button><small data-module-coverage role="status"></small>' +
    '<label>Combined module<select name="targetId"></select></label>' +
    '<section data-new-destination><label>New module name<input name="name" maxlength="2000"></label>' +
    '<label>Expected repository path<input name="path" placeholder="packages/orders"></label></section>' +
    note('Combined responsibility', 'responsibility', initial.responsibility) +
    notes +
    '<p class="design-help">Choose a new boundary or keep one of the selected modules. Review individual contracts before redirecting a dependency.</p>'
  );
}

// Keep checked items visible across searches; limit the initial DOM on large checkouts.
export function bindModulePicker(form, nodes, initial, title, lookup) {
  const chosen = new Set(initial.moduleIds ?? []);
  const candidates = [...new Map(nodes.filter(isModuleBoundary).map((node) => [node.id, node])).values()];
  const search = form.querySelector('[data-module-search]');
  const list = form.querySelector('[data-module-list]');
  const target = form.elements.namedItem('targetId');
  const wider = form.querySelector('[data-search-module-repo]');
  const status = form.querySelector('[data-module-coverage]');
  let count = 30;
  let next = 0,
    sequence = 0;
  function fields() {
    const create = target.value === '__new__';
    form.querySelector('[data-new-destination]').hidden = !create;
    form.elements.namedItem('name').required = create;
  }
  function destinations(preferred = target.value) {
    const ids = new Set(chosen);
    if (initial.targetId) ids.add(initial.targetId);
    target.innerHTML =
      '<option value="__new__">Create a new module</option>' +
      [...ids].map((id) => '<option value="' + esc(id) + '">Keep ' + esc(title(id)) + '</option>').join('');
    if (ids.has(preferred)) target.value = preferred;
    fields();
  }
  function render() {
    const term = search.value.toLowerCase().trim();
    const matching = candidates.filter(
      (n) => !chosen.has(n.id) && [n.name, n.path, n.id].some((v) => v?.toLowerCase().includes(term))
    );
    const shown = [...chosen, ...matching.slice(0, count).map((n) => n.id)];
    list.innerHTML = shown
      .map(
        (id) =>
          '<label><input type="checkbox" name="moduleId" value="' +
          esc(id) +
          '"' +
          (chosen.has(id) ? ' checked' : '') +
          '><span>' +
          esc(title(id)) +
          '</span></label>'
      )
      .join('');
    form.querySelector('[data-module-count]').textContent =
      chosen.size +
      ' selected · ' +
      Math.min(count, matching.length) +
      ' of ' +
      matching.length +
      ' other matches';
    form.querySelector('[data-more-modules]').hidden = matching.length <= count;
  }
  list.addEventListener('change', (e) => {
    const box = e.target;
    if (box.checked) chosen.add(box.value);
    else chosen.delete(box.value);
    destinations();
    render();
    [...list.querySelectorAll('input')].find((input) => input.value === box.value)?.focus();
  });
  target.addEventListener('change', fields);
  search.addEventListener('input', () => {
    count = 30;
    next = 0;
    sequence++;
    status.textContent = '';
    wider.hidden = !lookup;
    wider.disabled = false;
    wider.textContent = 'Search entire repository';
    render();
  });
  wider.hidden = !lookup;
  wider.addEventListener('click', async () => {
    const turn = ++sequence;
    wider.disabled = true;
    try {
      const page = await lookup(search.value.trim(), next);
      if (sequence !== turn || !form.isConnected) return;
      const known = new Set(candidates.map((n) => n.id));
      candidates.push(...page.nodes.filter((n) => isModuleBoundary(n) && !known.has(n.id)));
      count += page.nodes.length;
      status.textContent = next + page.nodes.length + ' of ' + page.total + ' repository matches loaded.';
      next = page.nextOffset;
      wider.hidden = next === null;
      wider.textContent = 'Load more repository matches';
      render();
    } catch (error) {
      if (sequence === turn) status.textContent = error.message;
    } finally {
      if (sequence === turn) wider.disabled = false;
    }
  });
  form.querySelector('[data-more-modules]').addEventListener('click', () => {
    count += 30;
    render();
  });
  render();
  destinations(initial.targetId);
}

export function discardDraftModule(design, id) {
  if (
    design.changes.some(
      (c) => isModuleChange(c) && (c.moduleIds?.includes(id) || c.targetId === id || c.nodeId === id)
    )
  )
    throw new Error(
      'Revert the module combination or retirement that uses this module, then delete the draft.'
    );
  const parent = design.modules.find((module) => module.id === id)?.parentId;
  design.modules = design.modules.filter((module) => module.id !== id);
  for (const module of design.modules)
    if (module.parentId === id) {
      if (parent) module.parentId = parent;
      else delete module.parentId;
    }
  for (const c of design.changes) {
    if (c.sourceId === id) c.sourceId = null;
    if (c.targetId === id) c.targetId = null;
    if (c.nodeId === id) delete c.nodeId;
  }
  design.acceptanceChecks = (design.acceptanceChecks ?? []).filter((c) => c.requirementId !== id);
  delete design.layout.positions[id];
  delete design.bindings[id];
}

export function saveModulePlan(design, catalog, change, created, position) {
  if (created) {
    design.modules.push(created);
    design.layout.positions[created.id] = position;
  }
  captureBaseline(
    design,
    catalog,
    [change.nodeId, change.targetId, ...(change.moduleIds ?? [])].filter(Boolean)
  );
  const index = design.changes.findIndex((c) => c.id === change.id);
  if (index < 0) design.changes.push(change);
  else design.changes[index] = { ...design.changes[index], ...change };
}
