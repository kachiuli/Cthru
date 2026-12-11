import { MAX_DESIGN_BYTES, validateDesign } from '../design/document.js';

const fileTypes = [{ description: 'Cthru architecture design', accept: { 'application/json': ['.json'] } }];
const maxBytes = MAX_DESIGN_BYTES;
const suggestedName = name => (name || 'Architecture').replace(/[^\w .-]/g, '-').slice(0, 90) + '.cthru.json';
const fork = (doc, status = 'draft') => {
  const now = new Date().toISOString();
  return { ...structuredClone(doc), id: 'design:' + crypto.randomUUID(), revision: 1, createdAt: now, updatedAt: now,
    agentResults: [], verification: { implementedIds: [], results: [] }, status };
};

function download(doc, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2) + '\n'], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function upload() {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.cthru.json,.json';
    input.hidden = true;
    document.body.append(input);
    const finish = value => { input.remove(); resolve(value); };
    input.onchange = () => finish(input.files[0] || null);
    input.oncancel = () => finish(null);
    input.click();
  });
}

export function createDesignFiles(repositoryKey, options = {}) {
  const key = 'cthru.design.recovery.v1:' + repositoryKey;
  const legacyKeys = [...new Set(options.legacyRecoveryKeys ?? [])]
    .filter(value => value && value !== repositoryKey)
    .map(value => 'cthru.design.recovery.v1:' + value);
  const env = options.platform || window;
  const confirm = msg => env.confirm(msg);
  const backward = [], forward = [];
  let doc = null, filename = '', handle = null, diskText = null, dirty = false;
  let recoveryError = null;
  let recoveryWarning = null;
  let busy = false, checker = options.checkDocument;
  function check(value) {
    const valid = validateDesign(value);
    checker?.(valid);
    return valid;
  }
  function recoverable() {
    try {
      if (doc) env.localStorage.setItem(key, JSON.stringify({ doc, filename, dirty }));
      else env.localStorage.removeItem(key);
      recoveryWarning = null;
      return true;
    } catch {
      // File saving remains available when browser storage is full or disabled,
      // but the editor must not imply that crash recovery is still protected.
      recoveryWarning = 'Automatic browser recovery could not be updated. Save or export this design after making changes.';
      return false;
    }
  }
  const permitSwitch = () => !dirty || confirm('Discard the unsaved edits to this design?');
  function install(value, name, fileHandle = null, original = null, edited = true) {
    doc = value; filename = name || ''; handle = fileHandle; diskText = original; dirty = edited;
    recoveryError = null;
    backward.length = forward.length = 0;
    recoverable();
    return true;
  }
  async function open(native) {
    let nextHandle, file;
    if (native && env.showOpenFilePicker) {
      [nextHandle] = await env.showOpenFilePicker({ types: fileTypes });
      file = await nextHandle.getFile();
    } else file = await upload();
    if (!file) return false;
    if (file.size > maxBytes) throw new Error('A design file must fit within 2 MiB.');
    const raw = await file.text();
    const value = check(JSON.parse(raw.replace(/^\uFEFF/, '')));
    if (!permitSwitch()) return false;
    return install(value, file.name, nextHandle || null, nextHandle ? raw : null, false);
  }
  async function save(asNew) {
    if (!doc) return false;
    const original = doc;
    const next = asNew ? fork(doc, doc.status === 'ready' ? 'ready' : 'draft') : structuredClone(doc);
    const proposedName = asNew ? suggestedName((doc.name || 'Design') + ' alternative') : filename || suggestedName(doc.name);
    let target = asNew ? null : handle;
    if (!target && env.showSaveFilePicker) target = await env.showSaveFilePicker({ suggestedName: proposedName, types: fileTypes });
    const text = JSON.stringify(validateDesign(next), null, 2) + '\n';
    if (new TextEncoder().encode(text).length > maxBytes) throw new Error('The design exceeds the 2 MiB limit.');
    if (target) {
      if (!target.name.toLowerCase().endsWith('.cthru.json')) throw new Error('Save your design with the .cthru.json extension.');
      const existing = await target.getFile();
      const sameHandle = handle && (target === handle || await target.isSameEntry?.(handle));
      if (asNew && sameHandle) throw new Error('Choose a different file for this alternative.');
      if (sameHandle && (existing.size > maxBytes || await existing.text() !== diskText))
        throw new Error('The saved file changed outside Cthru. Open that version or use Save As.');
      if (!sameHandle && existing.size && !confirm('Replace the existing design file ' + existing.name + '?')) return false;
      const writer = await target.createWritable();
      await writer.write(text);
      await writer.close();
    } else download(next, proposedName);
    // A native picker can outlive a browser event. Never discard edits made while it was open.
    if (doc !== original) return true;
    if (asNew) return install(next, target?.name || proposedName, target, target ? text : null, false);
    handle = target; filename = target?.name || proposedName; diskText = target ? text : null; dirty = false;
    recoverable();
    return true;
  }
  async function fileOperation(fn) {
    if (busy) return false;
    busy = true;
    try { return await fn(); }
    catch (error) { if (error?.name === 'AbortError') return false; throw error; }
    finally { busy = false; }
  }
  function warnOnExit(event) {
    if (doc && dirty) { event.preventDefault(); event.returnValue = ''; }
  }
  env.addEventListener('beforeunload', warnOnExit);
  return {
    get doc() { return doc; }, get filename() { return filename; }, get dirty() { return dirty; },
    get recoveryError() { return recoveryError; },
    get recoveryWarning() { return recoveryWarning; },
    get canUndo() { return !!backward.length; }, get canRedo() { return !!forward.length; },
    setChecker(fn) { checker = fn; },
    replace(value, name, edited = true) { const next = check(value); return permitSwitch() && install(next, name, null, null, edited); },
    recover() {
      for (const candidateKey of [key, ...legacyKeys]) {
        const raw = env.localStorage.getItem(candidateKey);
        if (!raw) continue;
        let saved, next;
        try {
          saved = JSON.parse(raw);
          next = check(saved.doc);
        } catch (error) {
          if (candidateKey !== key) continue;
          recoveryError = 'The locally recovered design could not be opened: ' + (error?.message ?? 'invalid data');
          return false;
        }
        if (candidateKey !== key &&
            (!options.acceptLegacyRecovery || !options.acceptLegacyRecovery(next))) continue;
        if (!confirm('Continue the locally recovered design “' + next.name + '”?')) return false;
        // install writes the continuing draft under the repository-specific
        // key. The legacy draft stays available until explicitly replaced.
        return install(next, saved.filename, null, null, Boolean(saved.dirty));
      }
      return false;
    },
    discardRecovery() {
      try {
        env.localStorage.removeItem(key);
        recoveryError = null;
        recoveryWarning = null;
        return true;
      } catch {
        recoveryWarning = 'Automatic browser recovery could not be removed. Browser storage may be unavailable.';
        return false;
      }
    },
    edit(mutator) {
      if (!doc) throw new Error('Open or create a design first.');
      const next = structuredClone(doc);
      mutator(next);
      const intentFields = [
        'name','status','intent','modules','changes','bindings','referenceApprovals','governance',
      ];
      const changedIntent = intentFields.some(field => JSON.stringify(next[field]) !== JSON.stringify(doc[field]));
      if (JSON.stringify(next) === JSON.stringify(doc)) return false;
      if (changedIntent) next.revision++;
      next.updatedAt = new Date().toISOString();
      validateDesign(next);
      backward.push(doc); if (backward.length > 40) backward.shift();
      forward.length = 0; doc = next; dirty = true; recoverable(); return true;
    },
    undo() { if (!backward.length) return false; forward.push(doc); doc = backward.pop(); dirty = true; recoverable(); return true; },
    redo() { if (!forward.length) return false; backward.push(doc); doc = forward.pop(); dirty = true; recoverable(); return true; },
    open: () => fileOperation(() => open(true)), importFile: () => fileOperation(() => open(false)),
    save: (asNew = false) => fileOperation(() => save(asNew)),
    duplicate() {
      if (!doc || !permitSwitch()) return false;
      const next = fork(doc); next.name += ' (alternative)'; return install(check(next), '');
    },
    exportFile() { if (!doc) return false; download(check(doc), filename || suggestedName(doc.name)); return true; },
    close() { return permitSwitch() && install(null, '', null, null, false); },
    dispose() { env.removeEventListener('beforeunload', warnOnExit); },
  };
}
