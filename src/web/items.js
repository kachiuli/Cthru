import { createFilesForNode } from '../selection.js';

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
  'Architecture design': 'Propose changes, save a design file and compare it with the implementation.',
  'Architecture map': 'Explore components, source files, and the connections between them.',
  'Needs investigation': 'Find dependencies, features, and rules that still need evidence.',
  Rules: 'Inspect requirements, preview their scope, and review structural findings.',
  Codebase: 'Inspect source structure and requirements attached to the code.',
  'Static analysis': 'Trace extracted imports and review structural check results.',
  Verification: 'Find test files and check which results have been recorded.',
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

const directoryId = (path) => `directory:${encodeURIComponent(path)}`;
const parentPath = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.');
const fileDirectory = (path) => parentPath(path);

function displayPriority(kind, path) {
  if (kind === 'package') {
    if (path.startsWith('apps/')) return 100;
    if (path.startsWith('packages/')) return 80;
    return 70;
  }
  const top = path.split('/')[0].toLowerCase();
  if (['docs', 'test', 'tests', 'fixtures', 'evals', '.github', '.claude'].includes(top)) return 5;
  if (['tools', 'scripts', 'infra', 'maintenance', 'agent'].includes(top)) return 35;
  if (kind === 'file' && /lock\.(ya?ml|json)$|\.lock$/i.test(path)) return 5;
  if (kind === 'file' && proseFile(path)) return 30;
  return 50;
}

function physicalTree(snapshot) {
  const packageByPath = new Map(
    (snapshot.packages ?? []).filter((pkg) => pkg.path !== '.').map((pkg) => [pkg.path, pkg])
  );
  const descendantFiles = new Map();
  const directFiles = new Map();
  const addFile = (map, key, fileId) => {
    const ids = map.get(key) ?? [];
    ids.push(fileId);
    map.set(key, ids);
  };
  for (const file of snapshot.files) {
    const direct = fileDirectory(file.path);
    addFile(directFiles, direct, file.id);
    for (let directory = direct; directory !== '.'; directory = parentPath(directory))
      addFile(descendantFiles, directory, file.id);
  }

  const directories = new Map();
  for (const [path, fileIds] of descendantFiles) {
    if (packageByPath.has(path)) continue;
    const parent = parentPath(path);
    const parentPackage = packageByPath.get(parent);
    directories.set(directoryId(path), {
      id: directoryId(path),
      name: basename(path),
      path,
      fileIds,
      directFileIds: directFiles.get(path) ?? [],
      parentKind: parentPackage ? 'package' : parent === '.' ? 'repository' : 'directory',
      parentId: parentPackage ? parentPackage.id : parent === '.' ? 'repository' : directoryId(parent),
      childIds: [],
      displayPriority: displayPriority('directory', path),
    });
  }

  const packages = new Map();
  for (const pkg of snapshot.packages ?? [])
    packages.set(pkg.id, {
      ...pkg,
      directFileIds: directFiles.get(pkg.path) ?? [],
      parentKind: 'repository',
      parentId: 'repository',
      childIds: [],
      displayPriority: displayPriority('package', pkg.path),
    });

  for (const directory of directories.values()) {
    const parent =
      directory.parentKind === 'package'
        ? packages.get(directory.parentId)
        : directory.parentKind === 'directory'
          ? directories.get(directory.parentId)
          : null;
    parent?.childIds.push(directory.id);
  }
  for (const pkg of packages.values()) {
    if (pkg.path === '.') continue;
    const physicalParent = directories.get(directoryId(parentPath(pkg.path)));
    physicalParent?.childIds.push(pkg.id);
  }
  for (const directory of directories.values()) directory.childIds.push(...directory.directFileIds);
  for (const pkg of packages.values()) pkg.childIds.push(...pkg.directFileIds);

  const rootFileIds = directFiles.get('.') ?? [];
  const rootDirectories = [...directories.values()].filter(
    (directory) => directory.parentKind === 'repository'
  );
  const sourceRoots = new Set(['src', 'app', 'lib', 'server', 'client']);
  const rootDirectoryIds = rootDirectories.flatMap((directory) => {
    if (['apps', 'packages'].includes(directory.path))
      return directory.childIds.filter((id) => !id.startsWith('package:'));
    return sourceRoots.has(directory.path) ? directory.childIds : [directory.id];
  });
  const rootPackageIds = [...packages.values()]
    .filter((pkg) => pkg.path !== '.')
    .map((pkg) => pkg.id);
  const fileParents = new Map();
  for (const file of snapshot.files) {
    const directory = fileDirectory(file.path);
    const pkg = packageByPath.get(directory);
    fileParents.set(file.id, {
      parentKind: pkg ? 'package' : directory === '.' ? 'repository' : 'directory',
      parentId: pkg ? pkg.id : directory === '.' ? 'repository' : directoryId(directory),
      displayPriority: displayPriority('file', file.path),
    });
  }
  return {
    directories,
    descendantFiles,
    packages,
    fileParents,
    rootChildIds: [...rootPackageIds, ...rootDirectoryIds, ...rootFileIds],
    packageByPath,
  };
}

export function buildIndex(s, analysis = {}) {
  const items = new Map();
  const byId = new Map();
  const nestedDeclarations = new Map();
  const files = new Map(s.files.map((file) => [file.id, file]));
  const physical = physicalTree(s);
  const add = (kind, id, title, subtitle, glyph, color, record, file, extra = {}) => {
    const item = { kind, id, title, subtitle, icon: glyph, color, record, file, ...extra };
    items.set(kind + ':' + id, item);
    byId.set(id, item);
    return item;
  };
  add('repository', 'repository', s.name, s.components.length + ' components', 'layers', 'violet', s);
  for (const pkg of s.packages ?? []) {
    const record = physical.packages.get(pkg.id) ?? pkg;
    add(
      'package',
      pkg.id,
      pkg.name,
      pkg.fileIds.length + (pkg.fileIds.length === 1 ? ' file' : ' files'),
      'package',
      'violet',
      record,
      undefined,
      { displayPriority: record.displayPriority }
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
  for (const directory of physical.directories.values()) {
    const tone = testFile(directory.path)
      ? ['folder-check', 'amber']
      : /(^|\/)(doc[s]?|example[s]?)(\/|$)/i.test(directory.path)
        ? ['folder-open', 'teal']
        : ['folder-tree', 'blue'];
    add(
      'directory',
      directory.id,
      directory.name,
      `${directory.fileIds.length} ${directory.fileIds.length === 1 ? 'file' : 'files'}`,
      ...tone,
      directory,
      undefined,
      { displayPriority: directory.displayPriority }
    );
  }
  // A package path is also a valid directory endpoint for agent records and search.
  for (const pkg of physical.packages.values()) {
    if (pkg.path === '.') continue;
    const id = directoryId(pkg.path);
    const fileIds = physical.descendantFiles.get(pkg.path) ?? [];
    add('directory', id, basename(pkg.path), `${fileIds.length} files`, 'folder-tree', 'blue',
      { ...pkg, id, fileIds, parentId: pkg.id, parentKind: 'package' });
  }
  for (const f of s.files) {
    const parent = physical.fileParents.get(f.id);
    add(
      'file',
      f.id,
      basename(f.path),
      f.supported ? words(f.language) : 'Inventory only',
      f.supported ? 'file-code-2' : 'file-text',
      f.supported ? 'blue' : 'slate',
      f,
      f,
      parent
    );
    for (const sym of f.symbols) {
      const item = add('symbol', sym.id, sym.name, words(sym.kind), 'braces', 'teal', sym, f);
      if (sym.parentId) {
        if (!nestedDeclarations.has(sym.parentId)) nestedDeclarations.set(sym.parentId, []);
        nestedDeclarations.get(sym.parentId).push(item);
      }
    }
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
  for (const item of items.values()) {
    const role = roles.get(item.id);
    if (role) item.role = role;
  }
  const get = (kind, id) => items.get(kind + ':' + id);
  const getAny = (id) => byId.get(id);
  const addSymbols = (fileId, symbols) => {
    const file = files.get(fileId);
    if (!file) return [];
    file.symbols = symbols;
    const added = [];
    for (const sym of symbols) {
      let item = get('symbol', sym.id);
      if (item) Object.assign(item.record, sym);
      else item = add('symbol', sym.id, sym.name, words(sym.kind), 'braces', 'teal', sym, file);
      if (sym.parentId) {
        if (!nestedDeclarations.has(sym.parentId)) nestedDeclarations.set(sym.parentId, []);
        const children = nestedDeclarations.get(sym.parentId);
        if (!children.some((child) => child.id === item.id)) children.push(item);
      }
      added.push(item);
    }
    return added;
  };
  const physicalChildren = (item) => {
    const ids = item.kind === 'repository' ? physical.rootChildIds : item.record?.childIds ?? [];
    return ids.map(getAny).filter(Boolean);
  };
  const physicalForPath = (path) => {
    if (!path || path === '.') return get('repository', 'repository');
    const pkg = physical.packageByPath.get(path);
    return pkg ? get('package', pkg.id) : get('directory', directoryId(path));
  };
  return {
    items,
    files,
    directories: physical.directories,
    roles,
    get,
    getAny,
    addSymbols,
    declarationChildren: (id) => nestedDeclarations.get(id) ?? [],
    filesForNode: createFilesForNode(s, analysis),
    physicalChildren,
    physicalForPath,
    root: get('repository', 'repository'),
  };
}

export function edgeLabel(e) {
  const syntax = ({
    're-export': 're-export',
    'dynamic-import': 'dynamic import',
    require: 'require',
    import: 'import',
  }[e.kind] ?? e.kind);
  if (e.moduleLoad === 'erased') return `Erased ${e.typeOnly ? 'type ' : ''}${syntax}`;
  if (e.moduleLoad === 'uncertain') return `Runtime status uncertain · ${e.typeOnly ? 'type ' : ''}${syntax}`;
  if (e.moduleLoad === 'runtime') return `Runtime ${syntax}`;
  return `${e.typeOnly ? 'Type-only ' : ''}${syntax}`;
}

export function moduleLoadLabel(edge) {
  return ({
    runtime: 'Runtime load',
    erased: 'No runtime load',
    uncertain: 'Runtime load uncertain',
  })[edge.moduleLoad] ?? (edge.typeOnly ? 'No runtime load' : 'Runtime load');
}
export function childrenOf(item, idx, snapshot) {
  if (['repository', 'package', 'directory'].includes(item.kind)) return idx.physicalChildren(item);
  if (item.kind === 'group') return item.record.fileIds.map((id) => idx.get('file', id));
  if (item.kind === 'component') {
    const physical = idx.physicalForPath(item.record.path);
    return physical?.kind === 'repository'
      ? idx.physicalChildren(physical)
      : physical
        ? idx.physicalChildren(physical)
        : item.record.fileIds.map((id) => idx.get('file', id));
  }
  if (item.kind === 'file') return item.record.symbols.map((s) => idx.get('symbol', s.id));
  if (item.kind === 'symbol') return idx.declarationChildren(item.id);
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
  if (item.kind === 'directory') {
    const chain = [];
    let current = item;
    while (current && current.kind === 'directory') {
      chain.unshift(current);
      current =
        current.record.parentKind === 'repository'
          ? null
          : idx.get(current.record.parentKind, current.record.parentId);
    }
    if (current?.kind === 'package') chain.unshift(current);
    return [...result, ...chain];
  }
  if (item.kind === 'component') return [...result, item];
  if (item.file) {
    const fileItem = idx.get('file', item.file.id);
    const chain = [];
    let current =
      fileItem.parentKind === 'repository'
        ? null
        : idx.get(fileItem.parentKind, fileItem.parentId);
    while (current && ['directory', 'package'].includes(current.kind)) {
      chain.unshift(current);
      current =
        current.record.parentKind === 'repository'
          ? null
          : idx.get(current.record.parentKind, current.record.parentId);
    }
    result.push(...chain, fileItem);
    if (item.kind === 'symbol') {
      const parents = [];
      const seen = new Set();
      let declaration = item;
      while (declaration && !seen.has(declaration.id) && declaration.file.id === item.file.id) {
        parents.unshift(declaration);
        seen.add(declaration.id);
        declaration = idx.get('symbol', declaration.record.parentId);
      }
      result.push(...parents);
    } else if (item.kind !== 'file') result.push(item);
  }
  return result.filter(Boolean);
}
export function prefersSemanticMode(item, idx) {
  if (!item) return false;
  if (item.kind === 'group') return true;
  const endpointIds =
    item.kind === 'relationship'
      ? [item.record?.sourceId, item.record?.targetId]
      : item.kind === 'connection'
        ? [item.record?.source, item.record?.target]
        : [];
  return endpointIds.some((id) => idx.getAny(id)?.kind === 'group');
}

export function applyBrowserDetail(detail, item, idx) {
  if (detail.kind === 'file') {
    const file = idx.files.get(detail.id);
    if (file) {
      const symbols = detail.file.symbols ?? file.symbols;
      Object.assign(file, detail.file, { symbols });
      idx.addSymbols(detail.id, symbols);
    }
    return idx.get('file', detail.id) ?? item;
  }
  if (detail.kind === 'symbol') {
    let symbol = idx.get('symbol', detail.id);
    if (!symbol && detail.fileId) [symbol] = idx.addSymbols(detail.fileId, [detail.symbol]);
    if (symbol) Object.assign(symbol.record, detail.symbol);
    return symbol ?? item;
  }
  if (detail.kind === 'edge') {
    const edge = idx.get('edge', detail.id);
    if (edge) Object.assign(edge.record, detail.edge);
    if (item?.record && item.record !== edge?.record) Object.assign(item.record, detail.edge);
    return item?.kind === 'edge' ? edge ?? item : item;
  }
  return item;
}
export function memberIds(item, snapshot) {
  if (item.kind === 'repository') return snapshot.files.map((f) => f.id);
  if (['component', 'package', 'directory', 'group'].includes(item.kind)) return item.record.fileIds;
  return item.file ? [item.file.id] : [];
}
export function itemLink(item, label = item?.title) {
  if (!item) return '';
  return `<button class="text-link" ${action('locate', item.id, item.kind)}>${esc(label)}</button>`;
}
