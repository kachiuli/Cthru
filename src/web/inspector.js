import {
  esc,
  icon,
  action,
  button,
  badge,
  words,
  revision,
  edgeLabel,
  itemLink,
  memberIds,
} from './items.js';

const section = (label, body) => `<section class="detail-section"><h4>${esc(label)}</h4>${body}</section>`;
const row = (key, value) => `<div class="kv"><span>${esc(key)}</span><strong>${esc(value)}</strong></div>`;
const list = (values) => `<ul class="plain-list">${values.map((v) => `<li>${esc(v)}</li>`).join('')}</ul>`;
const sourceButton = (fileId, line, end, label) =>
  `<button class="source-link" ${action('source', fileId)} data-line="${Number(line) || 1}" data-end="${Number(end) || 80}">${icon('code-xml', 14)}${esc(label)}${icon('arrow-up-right', 13)}</button>`;

function modelContent(entry, idx) {
  const r = entry.result;
  let html = `<div class="row spread">${badge(words(r.basis), 'violet')}${entry.stale ? badge('Needs refresh', 'amber') : ''}</div><h3>${esc(r.title)}</h3><p>${esc(r.role)}</p>`;
  for (const [key, label] of Object.entries({
    inputs: 'Inputs',
    outputs: 'Outputs',
    effects: 'Effects',
    dependencies: 'Dependencies',
    consumers: 'Consumers',
    disagreements: 'Documentation disagreements',
  })) {
    if (r[key]?.length) html += section(label, list(r[key]));
  }
  if (r.references?.length)
    html += section(
      'Supporting source',
      r.references
        .map((ref) =>
          sourceButton(
            ref.fileId,
            ref.startLine,
            ref.endLine,
            (idx.files.get(ref.fileId)?.path ?? ref.fileId) + ':' + ref.startLine
          )
        )
        .join('')
    );
  for (const group of r.groups ?? [])
    html += section(
      group.name,
      group.fileIds.map((id) => itemLink(idx.get('file', id), idx.files.get(id)?.path)).join(' ')
    );
  const endpoint = (id) => {
    const item = ['repository', 'component', 'file', 'symbol', 'edge']
      .map((k) => idx.get(k, id))
      .find(Boolean);
    return item ? itemLink(item) : esc(id);
  };
  const refs = (values) =>
    (values ?? [])
      .map((ref) =>
        sourceButton(
          ref.fileId,
          ref.startLine,
          ref.endLine,
          (idx.files.get(ref.fileId)?.path || ref.fileId) + ':' + ref.startLine
        )
      )
      .join('');
  for (const rel of r.relationships ?? []) {
    html += `<details class="relation"><summary>${esc(words(rel.kind))} connection</summary>${badge(rel.established ? 'Supported by model evidence' : 'Suggested', 'violet')}<p>${esc(rel.description)}</p>${endpoint(rel.sourceId)} → ${endpoint(rel.targetId)}${refs(rel.references)}</details>`;
  }
  for (const a of r.ruleAssociations ?? [])
    html += section(
      'Related requirement',
      button(a.ruleId, 'rule', 'notebook-tabs', 'text-link', a.ruleId) + `<p>${esc(a.reason)}</p>`
    );
  for (const e of r.evidence ?? [])
    html += section(
      e.category + ' evidence',
      badge(words(e.status), 'violet') + `<p>${esc(e.description)}</p>${refs(e.references)}`
    );
  return html;
}

export function inspector(view, item, idx) {
  const { snapshot: s, model, rules } = view;
  const file = item.file;
  const rec = item.record;
  const ids = new Set(memberIds(item, s));
  const incoming = s.edges.filter((e) => ids.has(e.targetId));
  const outgoing = s.edges.filter((e) => ids.has(e.sourceId));
  const key = JSON.stringify([item.kind, item.id]);
  const entry = view.explanations?.[key];
  const attempt = view.investigations?.[key];
  const failed =
    attempt?.status === 'failed'
      ? `<p class="form-error">Last investigation failed · ${esc(attempt.code)}</p>`
      : '';
  let facts = '';
  if (item.kind === 'repository') {
    facts += `<p class="intro">Local repository containing ${s.components.length} structural components across ${s.files.length} scanned files.</p>`;
    facts += section(
      'Snapshot',
      row('Fingerprint', revision(s.revision)) +
        row('Scanned', new Date(s.scannedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) +
        row('Language family', 'JavaScript / TypeScript')
    );
    facts += section(
      'Source directory',
      `<div class="path-box">${icon('folder-open', 15)}<code>${esc(s.root)}</code></div>`
    );
  }
  if (item.kind === 'component') {
    facts += `<p class="intro">Directory grouping of ${ids.size} ${ids.size === 1 ? 'file' : 'files'} in this snapshot.</p>`;
    facts += button('Explore files', 'drill', 'folder-open', 'button full', item.id, item.kind);
    facts += section(
      'Structure',
      row('Source files', s.files.filter((f) => f.supported && ids.has(f.id)).length) +
        row('Imports from here', outgoing.length) +
        row('Imports into here', incoming.length)
    );
  }
  if (item.kind === 'file') {
    facts += `<div class="path-box"><code>${esc(file.path)}</code></div>`;
    facts += section(
      'File structure',
      row('Analysis', file.supported ? 'Parsed source' : 'Inventory only') +
        row('Symbols', file.symbols.length) +
        row('Exports', file.exports.length)
    );
    if (file.symbols.length)
      facts += button('Explore declarations', 'drill', 'braces', 'button full', item.id, item.kind);
    if (file.exports.length)
      facts += section(
        'Exports',
        `<div class="chips">${file.exports.map((exp) => badge(exp.name ?? exp, 'blue')).join('')}</div>`
      );
    facts += section('Source', sourceButton(file.id, 1, 80, 'Open ' + item.title));
    if (/\.ya?ml$/i.test(file.path))
      facts += button('Use YAML as a rule', 'import-rule', 'file-input', 'button full', file.id);
  }
  if (item.kind === 'symbol') {
    const doc = rec.documentation;
    facts += `<p class="intro">${esc(doc || 'Purpose has not been established from documentation.')}</p>${badge(doc ? 'Documented' : 'Purpose unclear', doc ? 'teal' : 'slate')}`;
    facts += section(
      'Declaration',
      `<pre class="signature">${esc(rec.signature)}</pre>` + row('Technical name', rec.name)
    );
    const params = rec.parameters || [];
    facts += section(
      'Inputs',
      params.length
        ? params.map((p) => row(p.name, p.type || 'Type undeclared')).join('')
        : '<p>No declared parameters.</p>'
    );
    facts += section('Output', `<p>${esc(rec.returnType || 'Return type undeclared.')}</p>`);
    if (!entry || entry.stale)
      facts += section(
        'Effects & callers',
        '<p>Unverified from this declaration. File-level import references are available in the connection list.</p>'
      );
    facts += section(
      'Source',
      sourceButton(file.id, rec.startLine, rec.endLine, file.path + ':' + rec.startLine)
    );
  }
  if (item.kind === 'edge') {
    const target = idx.get('file', rec.targetId);
    facts += `<p class="intro">${rec.typeOnly ? 'The source module references types from this target.' : 'The source module references this target through ' + esc(edgeLabel(rec)) + ' syntax.'}</p>`;
    facts += section(
      'Connection',
      row('Kind', edgeLabel(rec)) +
        row('Resolution', rec.resolution) +
        `<p>From ${itemLink(idx.get('file', rec.sourceId), file?.path)}</p><p>To ${target ? itemLink(target, target.file.path) : esc(rec.specifier)}</p>`
    );
    facts += section(
      'Imported interface',
      rec.bindings?.length
        ? list(
            rec.bindings.map((b) =>
              typeof b === 'string'
                ? b
                : (b.imported || b.name || b.local || b.exported || 'binding') + (b.typeOnly ? ' (type)' : '')
            )
          )
        : '<p>No named bindings on this reference.</p>'
    );
    facts += `<p>Callers, call order, and runtime contracts require additional evidence.</p>`;
    facts += section('Source', sourceButton(file.id, rec.line, rec.line + 5, file.path + ':' + rec.line));
  }
  let applicable = '';
  for (const info of rules) {
    const matching = info.evaluation.scope.filter(
      (x) => ids.has(x.fileId) && (x.status === 'applies' || x.status === 'excluded')
    );
    if (!matching.length) continue;
    const applies = matching.filter((x) => x.status === 'applies').length;
    const evaluation = file && info.evaluation.evaluations.find((x) => x.fileId === file.id);
    const reasons = [...new Set(matching.map(match => match.reason))].join(' ');
    const count = file ? '' : `<small>${applies} included · ${matching.length - applies} excluded</small>`;
    applicable += `<div class="rule-ref">${button(info.rule.title,'rule','notebook-tabs','text-link',info.rule.id)}${count}<small>${esc(reasons)}</small>${evaluation ? `<small>${esc(info.stale ? 'Stale evidence' : evaluation.statusLabel)}</small>` : ''}</div>`;
  }
  facts += section('Applicable rules', applicable || '<p>No saved rule covers this selection.</p>');
  const modelButton = model.configured
    ? button(
        entry ? 'Refresh explanation' : 'Generate explanation',
        'explain',
        'sparkles',
        'button full',
        item.id,
        item.kind
      )
    : button('Configure model', 'model', 'settings-2', 'subtle-button');
  return `<aside class="inspector panel"><header class="panel-head"><span>${icon('panel-right')} Inspector</span></header>
    <div class="inspector-body"><div class="inspect-kind"><b class="tile ${item.color}">${icon(item.icon, 20)}</b><span>${esc(item.kind)}</span></div>
    <h2>${esc(item.kind === 'symbol' ? words(item.title.split('.').at(-1)) : item.title)}</h2>
    <div class="fact-label"><span></span> Extracted structure</div>${facts}
    <section class="detail-section interpret"><h4>${icon('sparkles', 14)} Model interpretation</h4>${failed}${entry ? modelContent(entry, idx) : `<p>${model.configured ? 'Generate a source-linked interpretation of this selection.' : 'Model enrichment is not configured.'}</p>`}${modelButton}</section></div></aside>`;
}
