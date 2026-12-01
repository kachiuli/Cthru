export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
export const icon = (name, size = 16) =>
  `<i aria-hidden="true" class="icon" style="--icon:url('/icons/${esc(name)}.svg');--size:${size}px"></i>`;
export const action = (name, id = '', kind = '') =>
  `data-action="${esc(name)}" data-id="${esc(id)}" data-kind="${esc(kind)}"`;
export const button = (label, act, glyph, cls = 'button', id = '', kind = '') =>
  `<button type="button" class="${cls}" ${action(act, id, kind)}${label ? '' : ' aria-label="' + esc(words(act)) + '"'}>${glyph ? icon(glyph) : ''}${esc(label)}</button>`;
export const badge = (text, color = '') => `<span class="badge ${color}">${esc(text)}</span>`;
export const cats = ['Codebase', 'Static analysis', 'Verification', 'Prose'];
export const catIcons = ['layers', 'scan-line', 'list-checks', 'book-open'];
export const descriptions = {
  'Architecture map': 'Explore components, source files, and the connections between them.',
  Rules: 'Inspect requirements, preview their scope, and review structural findings.',
  Codebase: 'Inspect source structure and requirements attached to the code.',
  'Static analysis': 'Trace extracted imports and review structural check results.',
  Verification: 'Find test files and review verification requirements in the repository.',
  Prose: 'Read repository documentation, guidance, and prose requirements.',
};
export const words = (value) =>
  String(value || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[-_]/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());
export const basename = (value) => value.split('/').at(-1);
export const revision = (value) => value?.replace(/^sha256:/, '').slice(0, 9);
export const testFile = (path) => /(^|\/)(__tests__|tests?|spec)(\/|$)|\.(test|spec)\.[^/]+$/i.test(path);
export const proseFile = (path) =>
  /\.(md|mdx|rst|txt|ya?ml)$/i.test(path) || /(^|\/)(LICENSE|README|AGENTS)$/i.test(path);

export function buildIndex(s, analysis = {}) {
  const items = new Map();
  const files = new Map(s.files.map((file) => [file.id, file]));
  const add = (kind, id, title, subtitle, glyph, color, record, file) =>
    items.set(kind + ':' + id, { kind, id, title, subtitle, icon: glyph, color, record, file });
  add('repository', 'repository', s.name, s.components.length + ' components', 'layers', 'violet', s);
  for (const pkg of s.packages ?? []) {
    add(
      'package',
      pkg.id,
      pkg.name,
      pkg.fileIds.length + (pkg.fileIds.length === 1 ? ' file' : ' files'),
      'package',
      'violet',
      pkg
    );
  }
  for (const c of s.components) {
    const folder = c.path && c.path !== '.' ? c.path : 'Repository root';
    const tone = testFile(c.path)
      ? ['flask-conical', 'amber']
      : /(^|\/)(doc[s]?|example[s]?)(\/|$)/i.test(c.path)
        ? ['book-open', 'teal']
        : ['folder', 'blue'];
    add(
      'component',
      c.id,
      folder,
      c.fileIds.length + (c.fileIds.length === 1 ? ' file' : ' files'),
      ...tone,
      c
    );
  }
  for (const f of s.files) {
    add(
      'file',
      f.id,
      basename(f.path),
      f.supported ? words(f.language) : 'Inventory only',
      f.supported ? 'file-code-2' : 'file-text',
      f.supported ? 'blue' : 'slate',
      f,
      f
    );
    for (const sym of f.symbols) add('symbol', sym.id, sym.name, words(sym.kind), 'braces', 'teal', sym, f);
  }
  for (const e of s.edges)
    add('edge', e.id, e.specifier, edgeLabel(e), 'git-pull-request', 'violet', e, files.get(e.sourceId));
  for (const group of analysis.groups ?? [])
    add(
      'group',
      group.id,
      group.title,
      group.fileIds.length + (group.fileIds.length === 1 ? ' file' : ' files'),
      'shapes',
      group.stale ? 'slate' : 'teal',
      group
    );
  for (const relationship of analysis.relationships ?? [])
    add(
      'relationship',
      relationship.id,
      relationship.operation || words(relationship.type),
      `${words(relationship.basis)} ${words(relationship.type)}`,
      'arrow-right-left',
      relationship.stale ? 'slate' : 'teal',
      relationship,
      files.get(relationship.evidence?.[0]?.fileId)
    );
  const roles = new Map((analysis.roles ?? []).map((role) => [role.nodeId, role]));
  for (const [key, item] of items) {
    const role = roles.get(item.id);
    if (role) items.set(key, { ...item, role });
  }
  const get = (kind, id) => items.get(kind + ':' + id);
  const getAny = (id) => [...items.values()].find((item) => item.id === id);
  return { items, files, roles, get, getAny, root: get('repository', 'repository') };
}

export function edgeLabel(e) {
  return (
    (e.typeOnly ? 'Type-only ' : '') +
    ({ 're-export': 're-export', 'dynamic-import': 'dynamic import', require: 'require', import: 'import' }[
      e.kind
    ] ?? e.kind)
  );
}
export function childrenOf(item, idx, snapshot) {
  if (item.kind === 'repository') return snapshot.components.map((c) => idx.get('component', c.id));
  if (item.kind === 'package') return item.record.fileIds.map((id) => idx.get('file', id));
  if (item.kind === 'group') return item.record.fileIds.map((id) => idx.get('file', id));
  if (item.kind === 'component') return item.record.fileIds.map((id) => idx.get('file', id));
  if (item.kind === 'file') return item.record.symbols.map((s) => idx.get('symbol', s.id));
  return [];
}
export function ancestry(item, idx) {
  const result = [idx.root];
  if (item.kind === 'group') {
    const chain = [];
    let current = item;
    while (current?.kind === 'group') {
      chain.unshift(current);
      current = current.record.parentId === 'repository' ? null : idx.get('group', current.record.parentId);
    }
    return [...result, ...chain];
  }
  if (item.kind === 'package') return [...result, item];
  if (item.kind === 'component') return [...result, item];
  if (item.file) {
    result.push(idx.get('component', item.file.componentId), idx.get('file', item.file.id));
    if (item.kind !== 'file') result.push(item);
  }
  return result.filter(Boolean);
}
export function memberIds(item, snapshot) {
  if (item.kind === 'repository') return snapshot.files.map((f) => f.id);
  if (['component', 'package', 'group'].includes(item.kind)) return item.record.fileIds;
  return item.file ? [item.file.id] : [];
}
export function itemLink(item, label = item?.title) {
  if (!item) return '';
  return `<button class="text-link" ${action('locate', item.id, item.kind)}>${esc(label)}</button>`;
}
