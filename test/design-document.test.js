import assert from 'node:assert/strict';
import test from 'node:test';

import {
  approveReferenceBinding,
  captureBaseline,
  DesignDocumentError,
  designReadinessIssues,
  MAX_DESIGN_BYTES,
  newDesign,
  reconcileDesign,
  reconcileValidatedDesign,
  validateDesign,
  validateSerializedDesign,
} from '../src/design/document.js';
import { verificationCheckpoint } from '../src/design/checkpoint.js';

const catalog = {
  repository: { name: 'shop', remote: 'github.com/example/shop', anchor: 'sha256:shop', localId: 'local:shop' },
  snapshotRevision: 'sha256:one',
  nodes: [
    { id: 'component:checkout', kind: 'component', name: 'Checkout', path: 'src/checkout', hash: 'sha256:checkout' },
    { id: 'component:storage', kind: 'component', name: 'Storage', path: 'src/storage', hash: 'sha256:storage' },
  ],
  refs: [
    { id: 'edge:submit', sourceId: 'component:checkout', targetId: 'component:storage', type: 'call', operation: 'submitOrder', bindings: ['submitOrder'] },
    { id: 'edge:receipt', sourceId: 'component:checkout', targetId: 'component:storage', type: 'call', operation: 'getReceipt', bindings: ['getReceipt'] },
  ],
};

test('unfinished portable designs round-trip without losing open endpoints, notes, or layout', () => {
  const design = newDesign(catalog, 'Order service draft');
  assert.equal(design.baseline.repository.localId, 'local:shop');
  design.intent.objective = 'Route order submission through an order service.';
  design.intent.preserve = 'Receipt retrieval remains direct.';
  design.modules.push({
    id: 'proposed:order-service', name: 'Order Service',
    responsibility: 'Accept and coordinate order submission.', notes: 'Storage contract remains open.',
  });
  design.changes.push({
    id: 'change:redirect-submit', kind: 'redirect', sourceId: 'component:checkout',
    targetId: 'proposed:order-service', refIds: ['edge:submit'], description: 'Redirect only submission.',
  }, {
    id: 'change:incomplete-storage-hop', kind: 'add', sourceId: 'proposed:order-service',
    targetId: null, refIds: [], type: 'call', description: 'Destination still under investigation.',
  });
  design.layout.positions['proposed:order-service'] = { x: 380, y: 140 };
  captureBaseline(design, catalog, ['edge:submit', 'edge:receipt']);

  const reopened = validateDesign(JSON.parse(JSON.stringify(design)));
  assert.equal(reopened.changes[1].targetId, null);
  assert.equal(reopened.modules[0].notes, 'Storage contract remains open.');
  assert.deepEqual(reopened.layout.positions['proposed:order-service'], { x: 380, y: 140 });
  assert.deepEqual(Object.keys(reopened.baseline.refs).sort(), ['edge:receipt', 'edge:submit']);
  assert.deepEqual(reopened.baseline.refs['edge:submit'].bindings, ['submitOrder']);
});

test('module retirement and combination remain portable planning records', () => {
  const design = newDesign(catalog, 'Consolidate checkout boundaries');
  design.modules.push({
    id: 'proposed:commerce', name: 'Commerce', path: 'src/commerce',
    responsibility: 'Own checkout and storage coordination.', notes: 'Preserve both input responsibilities.',
  }, {
    id: 'proposed:pricing', name: 'Pricing draft', responsibility: 'Calculate order totals.',
    notes: 'This unfinished proposal is an input to the combined boundary.',
  });
  captureBaseline(design, catalog, ['component:checkout', 'component:storage']);
  design.changes.push({
    id: 'change:combine-commerce', kind: 'combine-modules', refIds: [],
    moduleIds: ['component:checkout', 'proposed:pricing'], targetId: 'proposed:commerce',
    description: 'Combine checkout and the pricing draft into Commerce.', preserve: 'Keep receipt behavior.',
  }, {
    id: 'change:retire-storage', kind: 'retire-module', refIds: [], nodeId: 'component:storage',
    description: 'Storage should no longer be an independent application boundary.',
  });
  const reopened = validateDesign(design);
  assert.deepEqual(reopened.changes[0].moduleIds, ['component:checkout', 'proposed:pricing']);
  assert.equal(reopened.modules.find(item => item.id === 'proposed:pricing').notes,
    'This unfinished proposal is an input to the combined boundary.');

  const unfinished = structuredClone(design);
  unfinished.changes[0].moduleIds = ['component:checkout'];
  delete unfinished.changes[0].targetId;
  assert.match(designReadinessIssues(validateDesign(unfinished)).join('\n'), /at least two input modules/);

  const unknown = structuredClone(design);
  unknown.changes[0].moduleIds.push('component:unknown');
  assert.throws(() => validateDesign(unknown), /unknown module/);

  const overlap = structuredClone(design);
  overlap.changes[1].nodeId = 'component:checkout';
  assert.throws(() => validateDesign(overlap), /also absorbed/,
    'one hand-edited document cannot both retire and absorb the same boundary');
  const retiredTarget = structuredClone(design);
  retiredTarget.changes[1].nodeId = 'proposed:commerce';
  assert.throws(() => validateDesign(retiredTarget), /destination|Remove that proposed module/,
    'a combined destination cannot simultaneously be retired');
  const duplicateInput = structuredClone(design);
  duplicateInput.changes[0].moduleIds.push('component:checkout');
  assert.throws(() => validateDesign(duplicateInput), /must not contain duplicates/);
  const retiredProposal = structuredClone(design);
  retiredProposal.changes[1].nodeId = 'proposed:pricing';
  assert.throws(() => validateDesign(retiredProposal), /Remove that proposed module instead/);
});

test('captured semantic modules preserve bounded repository-relative membership', () => {
  const semantic = {
    ...catalog,
    nodes: [
      ...catalog.nodes,
      { id: 'file:one', kind: 'file', name: 'one.ts', path: 'src/domain/one.ts' },
      { id: 'file:two', kind: 'file', name: 'two.ts', path: 'src/domain/two.ts' },
      { id: 'group:domain', kind: 'group', name: 'Domain',
        fileIds: ['file:two', 'file:one'], hash: 'sha256:members' },
    ],
  };
  const design = newDesign(semantic, 'Portable domain');
  captureBaseline(design, semantic, ['group:domain']);
  const saved = validateDesign(JSON.parse(JSON.stringify(design)));
  assert.deepEqual(saved.baseline.nodes['group:domain'].memberFileIds, ['file:one', 'file:two']);
  assert.deepEqual(saved.baseline.nodes['group:domain'].memberPaths,
    ['src/domain/one.ts', 'src/domain/two.ts']);
  assert.equal(saved.baseline.nodes['group:domain'].memberCount, 2);
});

test('older overlapping module combinations reopen with an explicit readiness warning', () => {
  const overlapping = {
    ...catalog,
    nodes: [
      ...catalog.nodes,
      { id: 'file:checkout-main', kind: 'file', name: 'main.ts', path: 'src/checkout/main.ts' },
      { id: 'component:app', kind: 'component', name: 'Application', path: 'src',
        fileIds: ['file:checkout-main'] },
      { id: 'directory:checkout', kind: 'directory', name: 'Checkout', path: 'src/checkout',
        fileIds: ['file:checkout-main'] },
    ],
  };
  const design = newDesign(overlapping, 'Invalid nested combination');
  design.modules.push({ id: 'proposed:combined', name: 'Combined' });
  captureBaseline(design, overlapping, ['component:app', 'directory:checkout']);
  design.changes.push({
    id: 'change:nested', kind: 'combine-modules', refIds: [],
    moduleIds: ['component:app', 'directory:checkout'], targetId: 'proposed:combined',
  });
  assert.doesNotThrow(() => validateDesign(design));
  assert.match(designReadinessIssues(design).join(' '), /distinct peer modules/i);
});

test('semantic membership drift requires review even when the group ID is stable', () => {
  const semantic = {
    ...catalog,
    nodes: [
      ...catalog.nodes,
      { id: 'file:one', kind: 'file', name: 'one.ts', path: 'src/domain/one.ts' },
      { id: 'group:domain', kind: 'group', name: 'Domain',
        fileIds: ['file:one'], hash: 'sha256:one-member' },
    ],
  };
  const design = newDesign(semantic, 'Watch domain membership');
  captureBaseline(design, semantic, ['group:domain']);
  const result = reconcileDesign(design, {
    ...semantic,
    snapshotRevision: 'sha256:new-members',
    nodes: [...semantic.nodes,
      { id: 'file:two', kind: 'file', name: 'two.ts', path: 'src/domain/two.ts' }]
      .map(node => node.id === 'group:domain'
        ? { ...node, fileIds: ['file:one', 'file:two'], hash: 'sha256:two-members' } : node),
  });
  assert.equal(result.nodes['group:domain'].status, 'requires-review');
  assert.match(result.nodes['group:domain'].detail, /changed from 1 to 2 files/i);
});

test('large semantic membership uses a membership-only fingerprint', () => {
  const ids = Array.from({length:501},(_,index)=>`file:member-${index}`);
  const large = {
    ...catalog,
    nodes:[...catalog.nodes,{id:'component:large',kind:'component',name:'Large',path:'src/large',
      fileIds:ids,hash:'sha256:content-one',membershipFingerprint:'sha256:members'}],
  };
  const design = newDesign(large,'Large membership');
  captureBaseline(design,large,['component:large']);
  assert.equal(design.baseline.nodes['component:large'].membersOmitted,1);
  const contentChanged = {...large,snapshotRevision:'sha256:content-two',nodes:large.nodes.map(node =>
    node.id === 'component:large' ? {...node,hash:'sha256:content-two'} : node)};
  assert.equal(reconcileDesign(design,contentChanged).nodes['component:large'].status,'matched');
  const membershipChanged = {...contentChanged,nodes:contentChanged.nodes.map(node =>
    node.id === 'component:large' ? {...node,membershipFingerprint:'sha256:different-members'} : node)};
  assert.equal(reconcileDesign(design,membershipChanged).nodes['component:large'].status,'requires-review');
});

test('designs preserve reproducible context, acceptance checks and alternative lineage', () => {
  const design = newDesign({ ...catalog, reproducibility: {
    scannerVersion: 'workspace-scan-v14', scanSettings: { budgetMiB: 96, maxFiles: 12000, scope: ['src/**'] },
    sourceCommit: 'abcdef', dirty: true, ruleFingerprints: { layers: 'sha256:rule' },
  } }, 'Reviewed change');
  design.acceptanceChecks.push({
    id: 'acceptance:receipt', requirementId: 'intent:preserve',
    title: 'Receipt behavior remains unchanged', level: 'required',
    executionId: 'verification:checkout', testCaseId: 'case:receipt',
  });
  design.lineage = { parentDesignId: 'design:earlier', parentRevision: 4, rationale: 'Try a service boundary.' };
  const reopened = validateDesign(design);
  assert.equal(reopened.baseline.reproducibility.scanSettings.budgetMiB, 96);
  assert.equal(reopened.baseline.reproducibility.scanSettings.maxFiles, 12000);
  assert.equal(reopened.acceptanceChecks[0].testCaseId, 'case:receipt');
  assert.equal(reopened.lineage.rationale, 'Try a service boundary.');

  delete design.acceptanceChecks[0].executionId;
  assert.throws(() => validateDesign(design), /executionId is required/);
});

test('partial checkpoints record the computed verdict and requirement-specific evidence', () => {
  const design = newDesign(catalog, 'Partial review');
  const report = {
    designId: design.id, designRevision: design.revision, designFingerprint: 'sha256:design',
    snapshotRevision: catalog.snapshotRevision, reconciliation: { compatible: true },
    summary: { total: 1, implemented: 0, partial: 0, outstanding: 1, conflicting: 0,
      'requires-review': 0, unverifiable: 0, verified: 0, percent: 0, regressed: 0 },
    evidenceVerdict: { status: 'outstanding', structuralRequirements: 1, implementedRequirements: 0,
      requiredChecks: 1, passedRequiredChecks: 1 },
    results: [{ id: 'intent:objective', status: 'outstanding', reason: 'Needs evidence.',
      requirementFingerprint: 'sha256:objective' }],
    executions: [{ id: 'verification:checkout', stale: false }],
    acceptanceChecks: [{ id: 'acceptance:receipt', requirementId: 'intent:preserve', level: 'required',
      requirementFingerprint: 'sha256:preserve', status: 'implemented',
      executionId: 'verification:checkout', reason: 'Passed.' }],
    reproducibility: { scannerVersion: 'workspace-scan-v14' },
  };
  design.verification = verificationCheckpoint(design, report);
  const reopened = validateDesign(design);
  assert.equal(reopened.verification.verdict.status, 'outstanding');
  assert.equal(reopened.verification.acceptanceChecks[0].executionId, 'verification:checkout');
  assert.equal(reopened.verification.acceptanceChecks[0].requirementFingerprint, 'sha256:preserve');
  assert.equal(reopened.verification.results[0].requirementFingerprint, 'sha256:objective');
  assert.equal(reopened.verification.reproducibility.scannerVersion, 'workspace-scan-v14');
});

test('capture keeps selected imports distinct when they share endpoints', () => {
  const design = newDesign(catalog);
  captureBaseline(design, catalog, ['edge:submit']);
  assert.deepEqual(Object.keys(design.baseline.refs), ['edge:submit']);
  assert.deepEqual(design.baseline.refs['edge:submit'].bindings, ['submitOrder']);
  assert.ok(design.baseline.nodes['component:checkout']);
  assert.ok(design.baseline.nodes['component:storage']);
});

test('capturing more context preserves the original baseline and rejects a reused reference identity', () => {
  const design = newDesign(catalog);
  captureBaseline(design, catalog, ['edge:submit']);
  const original = structuredClone(design.baseline);
  const changedCatalog = {
    ...catalog,
    snapshotRevision: 'sha256:two',
    nodes: catalog.nodes.map(node => node.id === 'component:checkout'
      ? { ...node, hash: 'sha256:changed-checkout' }
      : node),
  };
  captureBaseline(design, changedCatalog, ['component:checkout']);
  assert.deepEqual(design.baseline, original);

  changedCatalog.refs = [{ ...catalog.refs[0], bindings: ['readReceipt'] }];
  assert.throws(
    () => captureBaseline(design, changedCatalog, ['edge:submit']),
    /different dependency details/
  );
  assert.deepEqual(design.baseline, original);
});

test('structured aliases preserve exported identity while legacy aliases require review', () => {
  const aliased = {
    id: 'edge:aliased', sourceId: 'component:checkout', targetId: 'component:storage',
    type: 'runtime-import', specifier: './storage.js',
    bindings: [{ name: 'readReceipt', imported: 'savedReceipt', local: 'readReceipt', typeOnly: false }],
  };
  const aliasedCatalog = { ...catalog, refs: [aliased] };
  const design = newDesign(aliasedCatalog);
  captureBaseline(design, aliasedCatalog, [aliased.id]);
  assert.deepEqual(design.baseline.refs[aliased.id].bindings, aliased.bindings);

  const changed = { ...aliased, bindings: [{
    name: 'readReceipt', imported: 'emptyReceipt', local: 'readReceipt', typeOnly: false,
  }] };
  const conflict = reconcileDesign(design, { ...aliasedCatalog, snapshotRevision: 'sha256:changed', refs: [changed] });
  assert.equal(conflict.refs[aliased.id].status, 'conflicting');

  const legacy = structuredClone(design);
  legacy.baseline.refs[aliased.id].bindings = ['readReceipt'];
  const review = reconcileDesign(legacy, { ...aliasedCatalog, snapshotRevision: 'sha256:changed', refs: [changed] });
  assert.equal(review.refs[aliased.id].status, 'requires-review');

  const simple = { ...aliased, bindings: [{ name: 'readReceipt', typeOnly: false }] };
  const legacySimple = structuredClone(legacy);
  const matched = reconcileDesign(legacySimple, {
    ...aliasedCatalog, snapshotRevision: 'sha256:changed', refs: [simple],
  });
  assert.equal(matched.refs[aliased.id].status, 'matched');
});

test('a changed source keeps a legacy binding under review even when its current import is unaliased', () => {
  const reference = {
    id: 'edge:legacy-receipt', sourceId: 'component:checkout', targetId: 'component:storage',
    type: 'runtime-import', kind: 'import', specifier: './storage.js', sourceHash: 'sha256:before',
    bindings: ['readReceipt'],
  };
  const legacyCatalog = { ...catalog, refs: [reference] };
  const design = newDesign(legacyCatalog);
  captureBaseline(design, legacyCatalog, [reference.id]);
  const unaliased = {
    ...reference, sourceHash: 'sha256:after',
    bindings: [{ name: 'readReceipt', typeOnly: false, explicitTypeOnly: false }],
  };

  const review = reconcileDesign(design, {
    ...legacyCatalog, snapshotRevision: 'sha256:changed', refs: [unaliased],
  });
  assert.equal(review.refs[reference.id].status, 'requires-review');

  const unchanged = reconcileDesign(design, {
    ...legacyCatalog,
    refs: [{ ...unaliased, sourceHash: reference.sourceHash }],
  });
  assert.equal(unchanged.refs[reference.id].status, 'matched');
});

test('a saved manual reference binding does not certify later alias drift', () => {
  const reference = {
    id: 'edge:legacy-id', sourceId: 'component:checkout', targetId: 'component:storage',
    type: 'runtime-import', kind: 'import', specifier: './storage.js',
    bindings: [{ name: 'readReceipt', imported: 'savedReceipt', local: 'readReceipt', typeOnly: false }],
  };
  const aliasCatalog = { ...catalog, refs: [reference] };
  const design = newDesign(aliasCatalog);
  captureBaseline(design, aliasCatalog, [reference.id]);
  design.bindings[reference.id] = 'edge:manually-selected';

  const result = reconcileDesign(design, {
    ...aliasCatalog,
    snapshotRevision: 'sha256:changed',
    refs: [{
      ...reference, id: 'edge:manually-selected',
      bindings: [{ name: 'readReceipt', imported: 'emptyReceipt', local: 'readReceipt', typeOnly: false }],
    }],
  });
  assert.equal(result.refs[reference.id].status, 'conflicting');
  assert.match(result.refs[reference.id].detail, /manually selected.*different import binding/i);
});

test('a manual binding cannot exchange child process and worker entry identities', () => {
  const processEntry = {
    id: 'edge:process', sourceId: 'component:checkout', targetId: 'component:storage',
    type: 'process', kind: 'process', specifier: './task.mjs', bindings: [],
  };
  const entryCatalog = { ...catalog, refs: [processEntry] };
  const design = newDesign(entryCatalog);
  captureBaseline(design, entryCatalog, [processEntry.id]);
  design.bindings[processEntry.id] = 'edge:worker';

  const result = reconcileDesign(design, {
    ...entryCatalog,
    snapshotRevision: 'sha256:changed',
    refs: [{ ...processEntry, id: 'edge:worker', type: 'worker', kind: 'worker' }],
  });
  assert.equal(result.refs[processEntry.id].status, 'conflicting');
  assert.match(result.refs[processEntry.id].detail, /different dependency details/i);
});

test('an explicit alias approval round-trips without replacing history and detects later drift', () => {
  const original = {
    id: 'edge:legacy-receipt', sourceId: 'component:checkout', targetId: 'component:storage',
    type: 'runtime-import', kind: 'import', specifier: './storage.js', sourceHash: 'sha256:before',
    bindings: ['readReceipt'],
  };
  const baselineCatalog = { ...catalog, refs: [original] };
  const design = newDesign(baselineCatalog);
  captureBaseline(design, baselineCatalog, [original.id]);
  const approved = {
    ...original, id: 'edge:current-receipt', sourceHash: 'sha256:current',
    bindings: [{
      name: 'readReceipt', imported: 'savedReceipt', local: 'readReceipt',
      typeOnly: false, explicitTypeOnly: false,
    }],
  };
  const currentCatalog = {
    ...baselineCatalog, snapshotRevision: 'sha256:current', refs: [approved],
  };
  assert.equal(reconcileDesign(design, currentCatalog).refs[original.id].status, 'requires-review');

  approveReferenceBinding(design, original.id, approved);
  const reopened = validateDesign(JSON.parse(JSON.stringify(design)));
  assert.deepEqual(reopened.baseline.refs[original.id].bindings, ['readReceipt'],
    'the historical baseline stays unchanged');
  assert.deepEqual(reopened.referenceApprovals[original.id].bindings, approved.bindings);
  assert.equal(reconcileDesign(reopened, currentCatalog).refs[original.id].status, 'matched');
  const historicalBaseline = structuredClone(reopened.baseline);
  captureBaseline(reopened, currentCatalog, [original.id], { parallel: true });
  const editedAndReopened = validateDesign(JSON.parse(JSON.stringify(reopened)));
  assert.deepEqual(editedAndReopened.baseline, historicalBaseline,
    'editing by the original selected ID does not replace or duplicate the baseline');

  const drifted = {
    ...approved,
    bindings: [{
      name: 'readReceipt', imported: 'emptyReceipt', local: 'readReceipt',
      typeOnly: false, explicitTypeOnly: false,
    }],
  };
  const driftCatalog = {
    ...currentCatalog, snapshotRevision: 'sha256:drift', refs: [drifted],
  };
  const drift = reconcileDesign(editedAndReopened, driftCatalog);
  assert.equal(drift.refs[original.id].status, 'conflicting');
  assert.match(drift.refs[original.id].detail, /explicitly approved dependency.*different/i);
  const shifted = { ...approved, id: 'edge:next-ordinal' };
  const shiftedCatalog = { ...driftCatalog, refs: [drifted, shifted] };
  assert.equal(reconcileDesign(editedAndReopened, shiftedCatalog).refs[original.id].id, shifted.id);
  captureBaseline(editedAndReopened, shiftedCatalog, [original.id]);
  assert.throws(
    () => captureBaseline(editedAndReopened, driftCatalog, [original.id]),
    /now identifies different dependency details/,
  );
});

test('validation rejects unknown fields, unsafe keys, malformed drafts, and oversized files', () => {
  const design = newDesign(catalog);
  assert.throws(() => validateDesign({ ...design, surprise: true }), DesignDocumentError);
  const unsafe = JSON.parse(JSON.stringify(design));
  unsafe.baseline.nodes = JSON.parse('{"__proto__":{"id":"__proto__","kind":"file","name":"bad"}}');
  assert.throws(() => validateDesign(unsafe), /unsafe/);
  const invalid = JSON.parse(JSON.stringify(design));
  invalid.modules.push({ id: 'module:wrong', name: 'Wrong prefix' });
  assert.throws(() => validateDesign(invalid), /must start with proposed:/);
  const absolute = JSON.parse(JSON.stringify(design));
  absolute.modules.push({ id: 'proposed:absolute', name: 'Absolute', path: 'C:\\secret\\module' });
  assert.throws(() => validateDesign(absolute), /repository-relative POSIX path/);
  const credentialed = JSON.parse(JSON.stringify(design));
  credentialed.baseline.repository.remote = 'https://user:secret@example.test/private/repo.git';
  assert.throws(() => validateDesign(credentialed), /credential-free repository remote/);
  const duplicateRule = JSON.parse(JSON.stringify(design));
  duplicateRule.governance.ruleIds = ['layers', 'layers'];
  assert.throws(() => validateDesign(duplicateRule), /duplicate IDs/);
  const malformedBinding = newDesign(catalog);
  captureBaseline(malformedBinding, catalog, ['edge:submit']);
  malformedBinding.baseline.refs['edge:submit'].bindings = [{ typeOnly: false }];
  assert.throws(() => validateDesign(malformedBinding), /identify a dependency binding/);
  const huge = JSON.parse(JSON.stringify(design));
  huge.intent.notes = 'x'.repeat(MAX_DESIGN_BYTES);
  assert.throws(() => validateDesign(huge), /larger than 2 MiB/);
});

test('serialized validation preserves the same import boundary as object validation', () => {
  const design = newDesign(catalog, 'Serialized design');
  assert.deepEqual(validateSerializedDesign(JSON.stringify(design)), validateDesign(design));
  assert.throws(() => validateSerializedDesign('{'), /valid JSON/i);
  assert.throws(
    () => validateSerializedDesign(JSON.stringify({ ...design, surprise: true })),
    /surprise.*not supported/i,
  );
});

test('reconciliation is conservative across moved, ambiguous, missing, and changed references', () => {
  const design = newDesign(catalog);
  captureBaseline(design, catalog, ['component:checkout', 'edge:submit', 'edge:receipt']);
  const current = {
    repository: catalog.repository,
    snapshotRevision: 'sha256:two',
    nodes: [
      { id: 'component:moved-checkout', kind: 'component', name: 'Checkout', path: 'apps/checkout', hash: 'sha256:checkout' },
      { id: 'component:other-checkout', kind: 'component', name: 'Checkout', path: 'legacy/checkout', hash: 'sha256:other' },
      catalog.nodes[1],
    ],
    refs: [
      { id: 'edge:submit', sourceId: 'component:moved-checkout', targetId: 'component:storage',
        type: 'call', operation: 'getReceipt', bindings: ['getReceipt'] },
    ],
  };
  const result = reconcileDesign(design, current);
  assert.equal(result.compatible, true);
  assert.deepEqual(result.nodes['component:checkout'], {
    status: 'matched', id: 'component:moved-checkout', detail: 'Content identity matched at a new location.',
  });
  assert.equal(result.refs['edge:submit'].status, 'missing-reference');
  assert.deepEqual(result.refs['edge:receipt'], {
    status: 'matched', id: 'edge:submit', detail: 'Call operation “getReceipt” matched at a new record ID using its route and identifying evidence.',
  });
  assert.equal(result.snapshotChanged, true);

  const conflict = structuredClone(current);
  conflict.refs[0].operation = 'chargeCard';
  conflict.refs[0].bindings = ['chargeCard'];
  assert.equal(reconcileDesign(design, conflict).refs['edge:submit'].status, 'conflicting');

  design.baseline.nodes['component:checkout'].hash = undefined;
  const ambiguous = reconcileDesign(design, current);
  assert.equal(ambiguous.nodes['component:checkout'].status, 'requires-review');
});

test('reconciliation does not confuse a removed import with a distinct sibling that reused its ordinal', () => {
  const design = newDesign(catalog);
  captureBaseline(design, catalog, ['edge:submit', 'edge:receipt']);
  const currentReceipt = { ...catalog.refs[1], id: 'edge:submit' };
  const result = reconcileDesign(design, {
    ...catalog,
    snapshotRevision: 'sha256:two',
    refs: [currentReceipt],
  });
  assert.deepEqual(result.refs['edge:submit'], {
    status: 'missing-reference',
    detail: 'The original dependency reference is absent; its ID was reused by a distinct captured reference.',
  });
  assert.deepEqual(result.refs['edge:receipt'], {
    status: 'matched', id: 'edge:submit', detail: 'Call operation “getReceipt” matched at a new record ID using its route and identifying evidence.',
  });
});

test('validated reconciliation keeps distinct operations on one route conservative and unambiguous', () => {
  const references = Array.from({ length: 240 }, (_, index) => ({
    id: `relationship:operation-${index}`,
    sourceId: 'component:checkout',
    targetId: 'component:storage',
    type: 'call',
    operation: `operation-${index}`,
  }));
  const observed = { ...catalog, refs: references };
  const design = captureBaseline(
    newDesign(observed, 'Many operations on one route'),
    observed,
    references.map(reference => reference.id),
  );
  const shifted = {
    ...observed,
    snapshotRevision: 'sha256:two',
    refs: references.map((reference, index) => ({ ...reference, id: `relationship:shifted-${index}` })),
  };
  shifted.refs.push({ ...shifted.refs[17], id: 'relationship:ambiguous-17' });

  const result = reconcileValidatedDesign(design, shifted);
  assert.equal(result.refs['relationship:operation-16'].id, 'relationship:shifted-16');
  assert.deepEqual(result.refs['relationship:operation-17'], {
    status: 'requires-review',
    detail: '2 possible matches.',
    candidates: ['relationship:shifted-17', 'relationship:ambiguous-17'],
  });
  assert.deepEqual(result, reconcileDesign(design, shifted));
});

test('operation indexing does not hide an earlier same-route identity uncertainty', () => {
  const saved = {
    id: 'relationship:submit', sourceId: 'component:checkout', targetId: 'component:storage',
    type: 'api', operation: 'POST /orders', mechanism: 'http',
  };
  const observed = { ...catalog, refs: [saved] };
  const design = captureBaseline(newDesign(observed), observed, [saved.id]);
  const result = reconcileValidatedDesign(design, {
    ...observed,
    snapshotRevision: 'sha256:changed-mechanism',
    refs: [{ ...saved, id: 'relationship:other', operation: 'consume orders', mechanism: 'queue' }],
  });

  assert.equal(result.refs[saved.id].status, 'requires-review');
  assert.deepEqual(result.refs[saved.id].candidates, ['relationship:other']);
});

test('repository mismatch is reported without discarding the editable design', () => {
  const design = newDesign(catalog);
  const result = reconcileDesign(design, {
    ...catalog,
    repository: { name: 'other', remote: 'github.com/example/other', anchor: 'sha256:other' },
  });
  assert.equal(result.compatible, false);
  assert.match(result.warnings[0], /remote differs/);
  assert.equal(reconcileDesign(design, {
    ...catalog,
    repository: { name: 'other', remote: 'github.com/example/other', anchor: 'sha256:other' },
  }, {confirmRepository:true}).compatible, false);
  assert.equal(design.name, 'Untitled architecture design');
});

test('same-name repositories without a remote or manifest anchor require review', () => {
  const design = newDesign({ repository: { name: 'fixture' }, snapshotRevision: 'sha256:one' });
  const result = reconcileDesign(design, {
    repository: { name: 'fixture' }, snapshotRevision: 'sha256:two', nodes: [], refs: [],
  });
  assert.equal(result.compatible, false);
  assert.match(result.repository.detail, /no portable identity/);
});

test('matching package layouts do not prove that different source repositories are compatible', () => {
  const anchor = 'sha256:' + 'a'.repeat(64);
  const design = newDesign({
    repository: { name: 'web-app', anchor, anchorKind: 'package-layout' },
    snapshotRevision: 'sha256:old',
  });
  design.baseline.nodes['file:src%2Fapp.js'] = {
    id: 'file:src%2Fapp.js', kind: 'file', name: 'app.js', path: 'src/app.js', hash: 'sha256:old-source',
  };
  const result = reconcileDesign(design, {
    repository: { name: 'web-app', anchor, anchorKind: 'package-layout' },
    snapshotRevision: 'sha256:new',
    nodes: [{
      id: 'file:src%2Fapp.js', kind: 'file', name: 'app.js', path: 'src/app.js', hash: 'sha256:unrelated-source',
    }],
    refs: [],
  });
  assert.equal(result.compatible, false);
  assert.match(result.repository.detail, /package layout.*cannot prove repository identity.*confirm/i);
});

test('an exact local checkout identity allows a changed bare checkout', () => {
  const anchor = 'sha256:' + 'b'.repeat(64);
  const design = newDesign({
    repository: { name: 'checkout', anchor, anchorKind: 'package-layout', localId:'local:checkout' },
    snapshotRevision: 'sha256:old',
  });
  const result = reconcileDesign(design, {
    repository: { name: 'checkout', anchor, anchorKind: 'package-layout', localId:'local:checkout' },
    snapshotRevision: 'sha256:new', refs: [], nodes: [],
  });
  assert.equal(result.compatible, true);
  assert.match(result.repository.detail, /exact local checkout/i);
});

test('a portable package-layout match can be explicitly confirmed for one comparison', () => {
  const anchor = 'sha256:' + 'c'.repeat(64);
  const design = newDesign({ repository:{name:'checkout',anchor,anchorKind:'package-layout'}, snapshotRevision:'old' });
  const current = {repository:{name:'checkout',anchor,anchorKind:'package-layout'},snapshotRevision:'new',nodes:[],refs:[]};
  assert.equal(reconcileDesign(design, current).compatible, false);
  assert.equal(reconcileDesign(design, current).repository.confirmable, true);
  const confirmed = reconcileDesign(design, current, {confirmRepository:true});
  assert.equal(confirmed.compatible, true);
  assert.equal(confirmed.repository.confirmed, true);
  assert.match(confirmed.repository.detail, /explicitly confirmed/i);
});

test('semantic relationships without an operation do not match a different contract on the same route', () => {
  const saved = {
    id: 'relationship:submit', sourceId: 'component:checkout', targetId: 'component:storage', type: 'api',
    description: 'Submits an order.', inputs: ['Order'], outputs: ['Confirmation'],
    evidence: [{fileId:'file:checkout',startLine:4,endLine:7}],
  };
  const relationshipCatalog = {
    ...catalog,
    refs: [saved],
  };
  const design = newDesign(relationshipCatalog);
  captureBaseline(design, relationshipCatalog, [saved.id]);
  const result = reconcileDesign(design, {
    ...relationshipCatalog,
    snapshotRevision: 'sha256:two',
    refs: [{
      id: 'relationship:receipt', sourceId: saved.sourceId, targetId: saved.targetId, type: 'api',
      description: 'Reads a receipt.', inputs: ['Receipt id'], outputs: ['Receipt'],
      evidence: [{fileId:'file:checkout',startLine:9,endLine:12}],
    }],
  });
  assert.equal(result.refs[saved.id].status, 'requires-review');
  assert.match(result.refs[saved.id].detail, /same Checkout.*Storage route|same route/i);

  const refreshed = reconcileDesign(design, {
    ...relationshipCatalog,
    snapshotRevision: 'sha256:three',
    refs: [{ ...saved, id:'relationship:refreshed-submit' }],
  });
  assert.equal(refreshed.refs[saved.id].status, 'matched');
  assert.match(refreshed.refs[saved.id].detail, /Submits an order.*identifying evidence/i);
});

test('reconciliation distinguishes lazy and eager imports with the same route and bindings', () => {
  const dynamic = {
    id: 'edge:lazy', sourceId: 'component:checkout', targetId: 'component:storage',
    type: 'runtime-import', kind: 'dynamic-import', specifier: './storage.js', bindings: [],
  };
  const original = { ...catalog, refs: [dynamic] };
  const design = captureBaseline(newDesign(original, 'Keep lazy loading'), original, [dynamic.id]);
  const current = {
    ...original,
    snapshotRevision: 'sha256:eager',
    refs: [{ ...dynamic, id: 'edge:eager', kind: 'import' }],
  };
  const result = reconcileDesign(design, current);
  assert.notEqual(result.refs[dynamic.id].status, 'matched');
});

test('named semantic relationships require review when captured contract evidence regresses', () => {
  const saved = {
    id: 'relationship:receipt', sourceId: 'component:checkout', targetId: 'component:storage',
    type: 'api', operation: 'GET /receipt', description: 'Returns a receipt.', outputs: ['Receipt'],
    basis: 'documented', evidence: [{ fileId: 'file:checkout', startLine: 4, endLine: 6 }],
  };
  const original = { ...catalog, refs: [saved] };
  const design = captureBaseline(newDesign(original, 'Keep receipt behavior'), original, [saved.id]);
  const current = {
    ...original,
    snapshotRevision: 'sha256:changed-contract',
    refs: [{ ...saved, id: 'relationship:receipt-current', description: 'Returns a flag.',
      outputs: ['boolean'], basis: 'inferred', evidence: [{ fileId: 'file:checkout', startLine: 8, endLine: 9 }] }],
  };
  const result = reconcileDesign(design, current);
  assert.equal(result.refs[saved.id].status, 'requires-review');
});

test('readiness warnings preserve unfinished drafts while explaining why they are not ready', () => {
  const design = newDesign(catalog, 'Unfinished service');
  design.modules.push({ id: 'proposed:service', name: 'Service' });
  design.changes.push({ id: 'change:route', kind: 'add', refIds: [], type: 'unknown',
    sourceId: 'proposed:service', targetId: null });
  assert.doesNotThrow(() => validateDesign(design));
  assert.match(designReadinessIssues(design).join(' '), /objective|repository path|responsibility|endpoint|type/i);
});

test('a bare repository is compatible at its exact source fingerprint', () => {
  const design = newDesign({ repository: { name: 'fixture' }, snapshotRevision: 'sha256:one' });
  const result = reconcileDesign(design, {
    repository: { name: 'renamed-checkout' }, snapshotRevision: 'sha256:one', nodes: [], refs: [],
  });
  assert.equal(result.compatible, true);
  assert.match(result.repository.detail, /Exact repository snapshot/);
});

test('manual bindings resolve missing node and dependency identities', () => {
  const design = newDesign(catalog);
  captureBaseline(design, catalog, ['component:checkout', 'edge:submit']);
  design.bindings['component:checkout'] = 'component:new-checkout';
  design.bindings['edge:submit'] = 'edge:new-submit';
  const result = reconcileDesign(design, {
    repository: catalog.repository, snapshotRevision: 'sha256:two',
    nodes: [
      { id: 'component:new-checkout', kind: 'component', name: 'New checkout', path: 'apps/new-checkout' },
      catalog.nodes[1],
    ],
    refs: [{ id: 'edge:new-submit', sourceId: 'component:new-checkout', targetId: 'component:storage', type: 'call', operation: 'createOrder' }],
  });
  assert.deepEqual(result.nodes['component:checkout'], {
    status: 'matched', id: 'component:new-checkout', detail: 'Matched by saved manual binding.',
  });
  assert.deepEqual(result.refs['edge:submit'], {
    status: 'matched', id: 'edge:new-submit', detail: 'Matched by saved manual binding.',
  });
});

test('agent assessments require an outcome, requirement and exact source citation', () => {
  const design = newDesign(catalog);
  design.agentResults.push({
    id: 'assessment:responsibility', kind: 'assessment', outcome: 'inconclusive',
    requirementId: 'change:responsibility',
    text: 'The structural scan cannot establish responsibility transfer.', designRevision: 1,
    snapshotRevision: 'sha256:one', createdAt: new Date().toISOString(),
    evidence: [{ fileId: 'file:checkout.ts', startLine: 1, endLine: 8 }],
  });
  assert.equal(validateDesign(design).agentResults[0].outcome, 'inconclusive');
  design.agentResults[0].kind = 'prompt';
  assert.throws(() => validateDesign(design), /only valid for an assessment/);

  design.agentResults[0].kind = 'assessment';
  design.agentResults[0].evidence = [];
  assert.throws(() => validateDesign(design), /source citation/);
});
