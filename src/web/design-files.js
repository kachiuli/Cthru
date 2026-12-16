import {
  designFileText,
  MAX_DESIGN_BYTES,
  serializeForValidation,
  validateDesign,
  validateSerializedDesign,
} from '../design/document.js';
import {
  diagramDesignText,
  validateDiagramDesign,
} from '../design/diagram-document.js';
import {diagramCompatibility} from '../design/diagram-identity.js';

const architectureAdapter = {
  description:'Cthru architecture design',
  extension:'.cthru.json',
  prefix:'cthru.design.recovery.v2:',
  oldPrefix:'cthru.design.recovery.v1:',
  validate:validateDesign,
  validateSerialized:validateSerializedDesign,
  serialize:serializeForValidation,
  text:designFileText,
  maxBytes:MAX_DESIGN_BYTES,
  intentChanged(next, current) {
    const fields = [
      'name','status','intent','modules','changes','acceptanceChecks','bindings','referenceApprovals','governance','lineage',
    ];
    return fields.some(field => JSON.stringify(next[field]) !== JSON.stringify(current[field]));
  },
  fork(doc, saveAs = false) {
    const now = new Date().toISOString();
    const parentDesignId = doc.id, parentRevision = doc.revision;
    return { ...structuredClone(doc), id: 'design:' + crypto.randomUUID(), revision: 1, createdAt: now, updatedAt: now,
      lineage: { parentDesignId, parentRevision, rationale: '' },
      agentResults: [], verification: { implementedIds: [], results: [] },
      status:saveAs && doc.status === 'ready' ? 'ready' : 'draft' };
  },
};
const diagramAdapter = {
  description:'Cthru intended diagram',
  extension:'.diagram.cthru.json',
  prefix:'cthru.diagram.recovery.v1:',
  oldPrefix:null,
  validate:validateDiagramDesign,
  validateSerialized(raw) {
    let value;
    try { value = JSON.parse(raw); }
    catch { throw new Error('The diagram file must contain valid JSON.'); }
    return validateDiagramDesign(value);
  },
  serialize(value) { return JSON.stringify(validateDiagramDesign(value)); },
  text:diagramDesignText,
  maxBytes:MAX_DESIGN_BYTES,
  intentChanged(next, current) {
    return ['name','objective','preserve','intended'].some(field =>
      JSON.stringify(next[field]) !== JSON.stringify(current[field]));
  },
  protect(next, current) {
    const immutable = ['format','schemaVersion','id','createdAt','updatedAt','revision','repository','existing'];
    if (immutable.some(field => JSON.stringify(next[field]) !== JSON.stringify(current[field])))
      throw new Error('The observed diagram, document identity and repository baseline cannot be edited.');
  },
  fork(doc) {
    const now = new Date().toISOString();
    return {...structuredClone(doc), id:'diagram-design:' + crypto.randomUUID(), revision:1,
      createdAt:now, updatedAt:now};
  },
};

const suggestedName = (name, extension) => {
  let safe = String(name || 'Architecture').normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/[ .]+$/g, '')
    .trim() || 'Architecture';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(safe)) safe = '_' + safe;
  return Array.from(safe).slice(0, 90).join('') + extension;
};

function download(text, name) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function upload(env) {
  return new Promise(resolve => {
    const input = env.document.createElement('input');
    input.type = 'file';
    input.accept = '.cthru.json,.json';
    input.hidden = true;
    env.document.body.append(input);
    let completed = false;
    const finish = value => {
      if (completed) return;
      completed = true;
      env.removeEventListener?.('focus', returnedFromPicker);
      input.remove();
      resolve(value);
    };
    // `cancel` on file inputs is newer than the input itself. Older browsers
    // return focus to the page without firing either `change` or `cancel`.
    // Yield once because Chromium dispatches focus before change when a file
    // was selected.
    const returnedFromPicker = () => setTimeout(() => {
      if (!input.files?.length) finish(null);
    }, 0);
    input.onchange = () => finish(input.files[0] || null);
    input.oncancel = () => finish(null);
    env.addEventListener?.('focus', returnedFromPicker);
    input.click();
  });
}

// Inspect recovery slots only when the user asks to see other projects.
export function pendingDrafts(storage) {
  const drafts = new Map();
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith('cthru.design.recovery.')) continue;
    try {
      const { doc, dirty } = JSON.parse(storage.getItem(key));
      if (!dirty || !doc?.baseline?.repository?.name) continue;
      const id = JSON.stringify([doc.baseline.repository.name, doc.id, doc.revision, doc.updatedAt]);
      drafts.set(id, { project: doc.baseline.repository.name, name: doc.name, updated: doc.updatedAt });
    } catch { /* A damaged recovery slot must not hide other projects. */ }
  }
  return [...drafts.values()].sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
}

export async function readDesignFile(file) {
  if (file.size > MAX_DESIGN_BYTES) throw new Error('A design file must fit within 2 MiB.');
  const raw = await file.text();
  return { raw, design: validateSerializedDesign(raw.replace(/^\uFEFF/, '')) };
}

export function createDesignFiles(repositoryKey, options = {}) {
  const env = options.platform || window;
  const adapter = options.documentAdapter ?? architectureAdapter;
  // The native file picker has conservative extension-length limits. JSON is
  // the transport, while save validation still requires Cthru's full suffix.
  const fileTypes = [{description:adapter.description,accept:{'application/json':['.json']}}];
  const maxBytes = adapter.maxBytes;
  const downloadFile = options.download ?? ((text, name) => download(text, name));
  const prefix = adapter.prefix + encodeURIComponent(repositoryKey) + ':';
  const oldKey = adapter.oldPrefix ? adapter.oldPrefix + repositoryKey : null;
  let key = prefix + crypto.randomUUID();
  let uncheckedReloadRecovery = false;
  try {
    // Duplicated tabs can inherit sessionStorage. Only an actual page reload
    // continues writing the old slot; another tab always writes its own copy.
    const priorKey = env.sessionStorage?.getItem(prefix);
    if (priorKey?.startsWith(prefix) && env.performance?.getEntriesByType('navigation')[0]?.type === 'reload') {
      key = priorKey;
      uncheckedReloadRecovery = true;
    }
    env.sessionStorage?.setItem(prefix, key);
  } catch { /* Local recovery still works when session storage is unavailable. */ }
  const legacyKeys = adapter.oldPrefix ? [...new Set(options.legacyRecoveryKeys ?? [])]
    .filter(value => value && value !== repositoryKey)
    .map(value => adapter.oldPrefix + value) : [];
  const confirm = msg => env.confirm(msg);
  const backward = [], forward = [];
  let doc = null, filename = '', handle = null, diskText = null, dirty = false;
  let fileDisposition = 'local';
  let recoveryError = null;
  let corruptKey = null;
  let lastEditGroup = null;
  let lastEditTime = 0;
  let recoveryWarning = null;
  let busy = false, checker = options.checkDocument;
  function check(value, validate = adapter.validate) {
    const valid = validate(value);
    checker?.(valid);
    return valid;
  }
  function recoverable(serializedDoc = null) {
    try {
      if (doc && (dirty || filename)) {
        const saved = `{"doc":${serializedDoc ?? JSON.stringify(doc)},"filename":${JSON.stringify(filename)},` +
          `"dirty":${JSON.stringify(dirty)},"fileDisposition":${JSON.stringify(fileDisposition)}}`;
        env.localStorage.setItem(key, saved);
      }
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
  function rotateRecoverySlot() {
    key = prefix + crypto.randomUUID();
    try { env.sessionStorage?.setItem(prefix, key); } catch { /* Recovery still uses the new local slot. */ }
  }
  function preserveUncheckedRecovery() {
    if (!uncheckedReloadRecovery) return;
    uncheckedReloadRecovery = false;
    try {
      // The caller may deliberately start a new plan before the editor asks
      // about the previous crash copy. Give it a fresh slot first.
      if (env.localStorage.getItem(key)) rotateRecoverySlot();
    } catch { /* The normal recovery warning handles unavailable storage. */ }
  }
  const permitSwitch = () => !dirty || confirm('Discard the unsaved edits to this design?');
  function recoveryCopies() {
    try {
      const storage = env.localStorage;
      return Array.from({ length: storage.length }, (_, index) => storage.key(index))
        .filter(candidate => candidate?.startsWith(prefix))
        .flatMap(candidate => {
          try {
            const saved = JSON.parse(storage.getItem(candidate));
            return saved?.doc ? [{
              key: candidate,
              name: saved.doc.name,
              updatedAt: saved.doc.updatedAt,
              filename: saved.filename || '',
              fileDisposition: saved.fileDisposition || '',
              current: candidate === key,
            }] : [];
          } catch { return []; }
        })
        .sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)));
    } catch { return []; }
  }
  function install(value, name, fileHandle = null, original = null, edited = true, disposition = null, recovering = false) {
    if (!recovering) preserveUncheckedRecovery();
    doc = value; filename = name || ''; handle = fileHandle; diskText = original; dirty = edited;
    fileDisposition = disposition ?? (fileHandle ? 'native' : name ? 'opened' : 'local');
    recoveryError = null;
    backward.length = forward.length = 0;
    lastEditGroup = null;
    if (recoverable() && oldKey && corruptKey === oldKey) env.localStorage.removeItem(oldKey);
    corruptKey = null;
    return true;
  }
  async function open(native, file) {
    let nextHandle;
    if (native && env.showOpenFilePicker) {
      [nextHandle] = await env.showOpenFilePicker({ types: fileTypes });
      file = await nextHandle.getFile();
    } else if (!file) file = await upload(env);
    if (!file) return false;
    if (file.size > maxBytes) throw new Error('A design file must fit within 2 MiB.');
    const raw = await file.text();
    const value = adapter.validateSerialized(raw.replace(/^\uFEFF/, ''));
    const checkResult = checker?.(value);
    if (!permitSwitch()) return false;
    // A document created in another checkout is imported as a copy. A later
    // save must not overwrite the original file without Save As.
    const openAsCopy = checkResult?.openAsCopy === true;
    return install(value, file.name, openAsCopy ? null : nextHandle || null,
      !openAsCopy && nextHandle ? raw : null, false,
      !openAsCopy && nextHandle ? 'native' : 'opened');
  }
  async function save(asNew) {
    if (!doc) return false;
    const original = doc;
    const next = asNew ? adapter.fork(doc,true) : structuredClone(doc);
    const proposedName = asNew ? suggestedName((doc.name || 'Design') + ' alternative',adapter.extension) :
      filename || suggestedName(doc.name,adapter.extension);
    let target = asNew ? null : handle;
    if (!target && env.showSaveFilePicker) target = await env.showSaveFilePicker({ suggestedName: proposedName, types: fileTypes });
    const text = adapter.text(next);
    if (target) {
      if (!target.name.toLowerCase().endsWith(adapter.extension))
        throw new Error('Save this document with the ' + adapter.extension + ' extension.');
      const existing = await target.getFile();
      const sameHandle = handle && (target === handle || await target.isSameEntry?.(handle));
      if (asNew && sameHandle) throw new Error('Choose a different file for this alternative.');
      if (sameHandle && (existing.size > maxBytes || await existing.text() !== diskText))
        throw new Error('The saved file changed outside Cthru. Open that version or use Save As.');
      if (!sameHandle && existing.size && !confirm('Replace the existing design file ' + existing.name + '?')) return false;
      const writer = await target.createWritable();
      await writer.write(text);
      await writer.close();
    } else downloadFile(text, proposedName);
    // A native picker can outlive a browser event. Never discard edits made while it was open.
    if (doc !== original) return true;
    if (asNew) {
      if (!target) rotateRecoverySlot();
      const installed = install(next, target?.name || proposedName, target, target ? text : null, false,
        target ? 'native' : 'download');
      if (!target && recoveryWarning) dirty = true;
      if (!target) rotateRecoverySlot();
      return installed;
    }
    handle = target; filename = target?.name || proposedName; diskText = target ? text : null; dirty = false;
    fileDisposition = target ? 'native' : 'download';
    lastEditGroup = null;
    if (!recoverable() && !target) dirty = true;
    if (!target) rotateRecoverySlot();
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
    get saveLabel() {
      if (dirty) return 'Unsaved changes';
      if (fileDisposition === 'native' && filename) return 'Saved · ' + filename;
      if (fileDisposition === 'download' && filename) return 'Download requested · ' + filename + ' · Check your downloads';
      if (fileDisposition === 'opened' && filename) return 'Opened copy · ' + filename;
      return 'Local draft';
    },
    get recoveryError() { return recoveryError; },
    get recoveryWarning() { return recoveryWarning; },
    get recoveryCopies() { return recoveryCopies(); },
    get canUndo() { return !!backward.length; }, get canRedo() { return !!forward.length; },
    setChecker(fn) { checker = fn; },
    replace(value, name, edited = true) { const next = check(value); return permitSwitch() && install(next, name, null, null, edited); },
    recover() {
      uncheckedReloadRecovery = false;
      let storage, slots;
      try {
        storage = env.localStorage;
        slots = Array.from({length: storage.length}, (_, i) => storage.key(i))
          .filter(candidate => candidate?.startsWith(prefix) && candidate !== key)
          .map(candidate => {
            let updated = 0;
            try { updated = Date.parse(JSON.parse(storage.getItem(candidate))?.doc?.updatedAt) || 0; }
            catch { /* A damaged sibling slot must not block other drafts. */ }
            return { candidate, updated };
          })
          .sort((a, b) => b.updated - a.updated || a.candidate.localeCompare(b.candidate))
          .map(entry => entry.candidate);
      } catch {
        recoveryWarning = 'Browser recovery is unavailable. Save your design to a file.';
        return false;
      }
      for (const candidateKey of [key, ...slots, ...(oldKey ? [oldKey] : []), ...legacyKeys]) {
        let raw;
        try { raw = storage.getItem(candidateKey); }
        catch {
          recoveryWarning = 'Browser recovery is unavailable. Save your design to a file.';
          return false;
        }
        if (!raw) continue;
        let saved, next;
        try {
          saved = JSON.parse(raw);
          next = check(saved.doc);
        } catch (error) {
          if (candidateKey !== key && candidateKey !== oldKey) continue;
          corruptKey = candidateKey;
          recoveryError = 'The locally recovered design could not be opened: ' + (error?.message ?? 'invalid data');
          return false;
        }
        if (legacyKeys.includes(candidateKey) &&
            (!options.acceptLegacyRecovery || !options.acceptLegacyRecovery(next))) continue;
        if (!confirm('Continue the locally recovered design “' + next.name + '”?\n' +
          (saved.filename || 'Local draft') + ' · ' + next.updatedAt)) {
          // Starting another design must leave a declined draft available for later.
          if (candidateKey === key) {
            key = prefix + crypto.randomUUID();
            try { env.sessionStorage?.setItem(prefix, key); } catch { /* The new slot still works. */ }
          }
          continue;
        }
        // Other tabs retain their original copy even after this copy is closed.
        const recovered = install(next, saved.filename, null, null, Boolean(saved.dirty),
          saved.fileDisposition || null, true);
        if (candidateKey === oldKey && !recoveryWarning && storage.getItem(oldKey) === raw)
          storage.removeItem(oldKey);
        return recovered;
      }
      return false;
    },
    discardRecovery() {
      try {
        env.localStorage.removeItem(corruptKey ?? key);
        corruptKey = null;
        recoveryError = null;
        recoveryWarning = null;
        return true;
      } catch {
        recoveryWarning = 'Automatic browser recovery could not be removed. Browser storage may be unavailable.';
        return false;
      }
    },
    removeRecoveryCopy(copyKey) {
      if (!String(copyKey ?? '').startsWith(prefix)) return false;
      try { env.localStorage.removeItem(copyKey); return true; }
      catch {
        recoveryWarning = 'The recovery copy could not be removed. Browser storage may be unavailable.';
        return false;
      }
    },
    edit(mutator, group = null) {
      if (!doc) throw new Error('Open or create a design first.');
      const next = structuredClone(doc);
      mutator(next);
      adapter.protect?.(next,doc);
      const changedIntent = adapter.intentChanged(next,doc);
      if (!changedIntent && JSON.stringify(next) === JSON.stringify(doc)) return false;
      if (changedIntent) next.revision++;
      next.updatedAt = new Date().toISOString();
      const serialized = adapter.serialize(next);
      const valid = adapter.validateSerialized(serialized);
      const now = Date.now();
      if (!group || lastEditGroup !== group || now - lastEditTime > 1000) {
        backward.push(doc); if (backward.length > 40) backward.shift();
      }
      lastEditGroup = group;
      lastEditTime = now;
      forward.length = 0; doc = valid; dirty = true; recoverable(serialized); return true;
    },
    editPresentation(mutator) {
      if (!doc) throw new Error('Open or create a design first.');
      if (!Object.hasOwn(doc,'layout')) return false;
      // A gesture only changes layout. Keep each revision's module positions
      // without cloning or revalidating its entire baseline on every pan.
      const updatedAt = new Date().toISOString();
      const apply = value => {
        const layout = structuredClone(value.layout);
        mutator({ layout });
        return { ...value, layout, updatedAt };
      };
      const next = apply(doc);
      if (JSON.stringify(next.layout) === JSON.stringify(doc.layout)) return false;
      const serialized = serializeForValidation(next);
      const valid = validateSerializedDesign(serialized);
      // Presentation follows the user across semantic history. It is deliberately
      // excluded from the undo stack so panning cannot evict an architectural edit.
      doc = valid;
      for (let index = 0; index < backward.length; index++) backward[index] = apply(backward[index]);
      for (let index = 0; index < forward.length; index++) forward[index] = apply(forward[index]);
      dirty = true;
      recoverable(serialized);
      return true;
    },
    undo() { if (!backward.length) return false; lastEditGroup = null; forward.push(doc); doc = backward.pop(); dirty = true; recoverable(); return true; },
    redo() { if (!forward.length) return false; lastEditGroup = null; backward.push(doc); doc = forward.pop(); dirty = true; recoverable(); return true; },
    open: () => fileOperation(() => open(true)), importFile: file => fileOperation(() => open(false, file)),
    save: (asNew = false) => fileOperation(() => save(asNew)),
    duplicate() {
      if (!doc || !permitSwitch()) return false;
      const next = adapter.fork(doc); next.name += ' (alternative)'; return install(check(next), '');
    },
    exportFile() {
      if (!doc) return false;
      downloadFile(adapter.text(doc), filename || suggestedName(doc.name,adapter.extension));
      return true;
    },
    close() { return permitSwitch() && install(null, '', null, null, false); },
    ensureRecovery: () => !busy && recoverable(),
    dispose() { env.removeEventListener('beforeunload', warnOnExit); },
  };
}

export function createDiagramFiles(repositoryKey, options = {}) {
  const userCheck = options.checkDocument;
  const approved = new Set();
  const currentRepository = () => typeof options.currentRepository === 'function'
    ? options.currentRepository() : options.currentRepository;
  // Save As changes the design ID, but keeps the confirmed source checkout.
  const approvalKey = ({repository},active) => JSON.stringify([
    repository.id,repository.localId,repository.remote,repository.snapshotRevision,repository.anchor,active?.id,active?.anchor,
  ]);
  const checkDocument = value => {
    const current = currentRepository();
    const active = current ?? {id:repositoryKey,name:value.repository.name,
      snapshotRevision:value.repository.id === repositoryKey ? value.repository.snapshotRevision : ''};
    const approval = approvalKey(value,active);
    let match = diagramCompatibility(value.repository,active,approved.has(approval));
    if (match.confirmable) {
      const message = match.detail + '\n\nOpen this intended diagram in “' + active.name + '”?';
      if (typeof (options.platform || window).confirm === 'function' &&
          (options.platform || window).confirm(message)) {
        approved.add(approval);
        match = diagramCompatibility(value.repository,active,true);
      }
    }
    if (!match.compatible) throw new Error('This intended diagram belongs to another repository. ' + match.detail);
    userCheck?.(value);
    return {openAsCopy:Boolean(value.repository.id !== active.id)};
  };
  const files = createDesignFiles(repositoryKey,{...options,documentAdapter:diagramAdapter,checkDocument});
  Object.defineProperty(files,'repoConfirmed',{enumerable:true,get:() => {
    const active = currentRepository();
    return Boolean(files.doc && active && approved.has(approvalKey(files.doc,active)));
  }});
  return files;
}
