import assert from 'node:assert/strict';
import test from 'node:test';

import { verificationCheckpoint } from '../src/design/checkpoint.js';
import { designPrompt } from '../src/design/prompt.js';
import { verifyDesign } from '../src/design/verify.js';
import { assessmentContextFingerprint, compareDesigns, designAction, designFingerprint } from '../src/server/design-review.js';

const checkout = { id: 'component:checkout', kind: 'component', name: 'Checkout', path: 'src/checkout' };
const storage = { id: 'component:storage', kind: 'component', name: 'Storage', path: 'src/storage' };
const service = {
  id: 'component:order-service', kind: 'component', name: 'Order Service', path: 'src/order-service',
  responsibility: 'Coordinates order submission.', roleStale: false,
};
const submit = {
  id: 'edge:submit', sourceId: checkout.id, targetId: storage.id,
  type: 'runtime-import', operation: 'submitOrder', specifier: '../storage/orders.js', line: 8,
  bindings: ['submitOrder'],
};
const receipt = {
  id: 'edge:receipt', sourceId: checkout.id, targetId: storage.id,
  type: 'runtime-import', operation: 'getReceipt', specifier: '../storage/receipts.js', line: 9,
  bindings: ['getReceipt'],
};

function design() {
  return {
    schemaVersion: 1,
    id: 'design:order-service',
    name: 'Order Service',
    revision: 3,
    status: 'ready',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    baseline: {
      repository: { name: 'fixture', anchor: 'fixture:anchor', localId: 'local:fixture' },
      snapshotRevision: 'snapshot:before',
      nodes: Object.fromEntries([checkout, storage].map(node => [node.id, node])),
      refs: { [submit.id]: submit, [receipt.id]: receipt },
    },
    intent: {
      objective: 'Route order submission through an Order Service.',
      reasoning: 'Keep order coordination out of Checkout.',
      constraints: 'Do not change receipt retrieval.',
      preserve: 'Receipt retrieval behavior and result shape.',
      questions: '',
      scope: 'Checkout order submission.',
      notes: '',
    },
    modules: [{
      id: 'proposed:order-service', name: 'Order Service', path: 'src/order-service',
      responsibility: 'Coordinates order submission.', notes: 'A disconnected draft can be saved.',
    }],
    changes: [
      {
        id: 'change:redirect-submit', kind: 'redirect', targetId: 'proposed:order-service',
        refIds: [submit.id], description: 'Send submissions to the Order Service.',
      },
      {
        id: 'change:service-storage', kind: 'add',
        refIds: [],
        sourceId: 'proposed:order-service', targetId: storage.id, type: 'runtime-import',
        operation: 'storeOrder', description: 'The service persists the accepted order.',
      },
      {
        id: 'change:preserve-receipt', kind: 'preserve',
        refIds: [receipt.id], description: 'Checkout continues retrieving receipts directly.',
      },
    ],
    layout: { positions: { 'proposed:order-service': { x: 420, y: 160 } } },
    governance: { ruleIds: ['layers'], exceptions: [] },
    verification: { implementedIds: [], results: [] },
    agentResults: [],
    bindings: {},
  };
}

function catalog(refs, includeService = false) {
  return {
    repository: { name: 'fixture', anchor: 'fixture:anchor', localId: 'local:fixture' },
    snapshotRevision: 'snapshot:current',
    stateRevision: 'state:one',
    nodes: [checkout, storage, ...(includeService ? [service] : [])],
    refs,
    rules: [{ id: 'layers', status: 'no-violation-found', findings: [] }],
    coverage: {
      inventoryTruncated: false, partialParsedFiles: 0, skippedByLimit: 0, skippedByError: 0,
    },
  };
}

test('an exact proposed file path matches its module even when it declares functions', () => {
  const doc = design();
  doc.modules[0].path = 'services/orders.js';
  delete doc.modules[0].responsibility;
  const observed = catalog([]);
  observed.nodes.push({id:'file:service',kind:'file',path:'services/orders.js'},
    {id:'symbol:handler',kind:'symbol',filePath:'services/orders.js'});
  const module = verifyDesign(doc, observed).results[0];
  assert.equal(module.status, 'implemented');
  assert.deepEqual(module.evidence.nodeIds, ['file:service']);
});

test('retiring and combining modules require complete structural and semantic evidence', () => {
  const retired = design();
  retired.modules = [];
  retired.changes = [{
    id: 'change:retire-storage', kind: 'retire-module', nodeId: storage.id, refIds: [],
    description: 'Storage is no longer an independent boundary.',
  }];
  const withoutStorage = catalog([]);
  withoutStorage.nodes = withoutStorage.nodes.filter(node => node.id !== storage.id);
  assert.equal(verifyDesign(retired, withoutStorage).results[0].status, 'implemented');
  withoutStorage.coverage.skippedByLimit = 1;
  assert.equal(verifyDesign(retired, withoutStorage).results[0].status, 'requires-review',
    'absence in incomplete scan coverage cannot certify module retirement');

  const retiredGroup = design();
  retiredGroup.modules = [];
  retiredGroup.baseline.nodes['group:payments'] = {
    id: 'group:payments', kind: 'group', name: 'Payments', path: 'src/payments', hash: 'hash:group',
  };
  retiredGroup.changes = [{
    id: 'change:retire-payments', kind: 'retire-module', nodeId: 'group:payments', refIds: [],
    description: 'Payments is no longer a separate responsibility.',
  }];
  const groupGone = catalog([]);
  groupGone.nodes.push({
    id: 'file:checkout.ts', kind: 'file', name: 'checkout.ts', path: 'src/checkout.ts', lineCount: 20,
    hash: 'hash:checkout', supported: true, analysisStatus: 'parsed', analysisComplete: true,
    dependenciesConfigComplete: true,
  });
  assert.equal(verifyDesign(retiredGroup, groupGone).results[0].status, 'unverifiable',
    'retracting an agent semantic group alone cannot prove responsibility retirement');
  const groupAssessment = {
    id: 'assessment:retired-payments', kind: 'assessment', requirementId: 'change:retire-payments',
    outcome: 'supported', assessmentFingerprint: 'sha256:current', stale: false,
    evidence: [{ fileId: 'file:checkout.ts', startLine: 1, endLine: 8 }],
  };
  assert.equal(verifyDesign(retiredGroup, groupGone, { currentAssessments: [groupAssessment] }).results[0].status,
    'implemented');

  const combined = design();
  combined.modules.push({
    id: 'proposed:pricing', name: 'Pricing draft', responsibility: 'Calculate order totals.',
    notes: 'Keep these notes when consolidating.',
  });
  combined.changes = [{
    id: 'change:combine-commerce', kind: 'combine-modules',
    moduleIds: [checkout.id, storage.id, 'proposed:pricing'], targetId: 'proposed:order-service', refIds: [],
    description: 'Combine Checkout and Storage into the Order Service.', preserve: 'Keep receipt behavior.',
  }];
  const consolidated = catalog([], true);
  consolidated.nodes = consolidated.nodes.filter(node => ![checkout.id, storage.id].includes(node.id));
  consolidated.nodes.push({
    id: 'file:order-service.ts', kind: 'file', name: 'order-service.ts', path: 'src/order-service/index.ts',
    lineCount: 20, hash: 'hash:service', supported: true, analysisStatus: 'parsed', analysisComplete: true,
    dependenciesConfigComplete: true,
  });
  const structural = verifyDesign(combined, consolidated);
  assert.equal(structural.results.find(item => item.id === 'change:combine-commerce').status, 'partial');
  const assessment = {
    id: 'assessment:combine-commerce', kind: 'assessment', requirementId: 'change:combine-commerce',
    outcome: 'supported', assessmentFingerprint: 'sha256:current', stale: false,
    evidence: [{ fileId: 'file:order-service.ts', startLine: 1, endLine: 8 }],
  };
  const supported = verifyDesign(combined, consolidated, { currentAssessments: [assessment] });
  assert.equal(supported.results.find(item => item.id === 'change:combine-commerce').status, 'implemented');
  assert.equal(supported.results.filter(item => item.kind === 'module').length, 1,
    'the destination remains a module requirement while absorbed proposed inputs are not duplicated');
  const fingerprint = assessmentContextFingerprint(combined, assessment, consolidated);
  const changedResponsibility = structuredClone(combined);
  changedResponsibility.modules.find(item => item.id === 'proposed:pricing').responsibility = 'Own discount policy.';
  assert.notEqual(assessmentContextFingerprint(changedResponsibility, assessment, consolidated), fingerprint,
    'changing an absorbed proposed definition invalidates the combination assessment');
  const renamedOriginal = structuredClone(combined);
  renamedOriginal.baseline.nodes[checkout.id].name = 'Cart checkout';
  assert.notEqual(assessmentContextFingerprint(renamedOriginal, assessment, consolidated), fingerprint,
    'the assessment remains tied to the captured names of observed input boundaries');
  const changedDestination = structuredClone(combined);
  changedDestination.changes[0].targetId = service.id;
  assert.notEqual(assessmentContextFingerprint(changedDestination, assessment, consolidated), fingerprint,
    'changing the combined destination invalidates its assessment');

  const unresolvedEndpoint = structuredClone(combined);
  unresolvedEndpoint.changes.push({
    id: 'change:pricing-storage', kind: 'add', sourceId: 'proposed:pricing', targetId: storage.id,
    refIds: [], type: 'runtime-import', description: 'Pricing talks to Storage.',
  });
  const unresolvedReport = verifyDesign(unresolvedEndpoint, consolidated);
  assert.equal(unresolvedReport.results.find(item => item.id === 'change:pricing-storage').status, 'outstanding');
  assert.ok(unresolvedReport.warnings.some(item => /still uses absorbed source/.test(item)),
    'connections that still name an absorbed proposal require explicit refinement');

  const promptDesign = structuredClone(combined);
  const prompt = designPrompt(promptDesign, supported, 'implementation', 'combine.cthru.json');
  assert.match(prompt, /Pricing draft[\s\S]*Calculate order totals[\s\S]*Keep these notes/);
  assert.match(prompt, /architectural intention/);
});

test('recorded execution stays separate from architectural conformance', () => {
  const doc = design(), observed = catalog([]);
  const run = {id:'verification:checkout', scope:{kind:'repository', fileIds:[], ruleIds:[]},
    command:'node check.mjs', status:'passed', snapshotRevision:observed.snapshotRevision};
  observed.executions = [run];
  const withExecution = designAction(doc, observed);
  assert.equal(withExecution.executions[0].status, 'passed');
  assert.equal(withExecution.executions[0].stale, false);
  assert.equal(withExecution.summary.implemented, 0);
  observed.snapshotRevision = 'snapshot:after';
  assert.equal(designAction(doc, observed).executions[0].stale, true);
});

test('design evidence resolves compact node membership without broadening it to the repository', () => {
  const doc = design(), observed = catalog([]);
  observed.nodes[0] = { ...observed.nodes[0], fileIds: ['file:checkout'] };
  observed.nodes.push({ id: 'group:large-api', kind: 'group', name: 'Large API',
    fileIds: ['file:checkout', ...Array.from({ length: 629 }, (_, index) => `file:api-${index}`)] });
  const run = {
    id: 'verification:large-api', command: 'node api-check.mjs', status: 'passed',
    snapshotRevision: observed.snapshotRevision,
    scope: { kind: 'files', nodeId: 'group:large-api', fileIds: [], ruleIds: [],
      memberCount: 630, membershipFingerprint: 'sha256:' + 'a'.repeat(64) },
  };
  observed.executions = [run];
  assert.equal(designAction(doc, observed).executions[0].id, run.id);
  observed.nodes.at(-1).fileIds = Array.from({ length: 630 }, (_, index) => `file:api-${index}`);
  assert.equal(designAction(doc, observed).executions.length, 0);
});

test('author stage stays separate from requirement-linked acceptance evidence', () => {
  const doc = design(), observed = catalog([]);
  doc.status = 'verified';
  const requirementFingerprint = designAction(doc, observed).results
    .find(item => item.id === 'change:preserve-receipt').requirementFingerprint;
  doc.acceptanceChecks = [{
    id: 'acceptance:receipt', requirementId: 'change:preserve-receipt',
    requirementFingerprint,
    title: 'Receipt behavior remains unchanged', level: 'required',
    executionId: 'verification:checkout', testCaseId: 'case:receipt',
  }];
  observed.executions = [{
    id: 'verification:checkout', scope: { kind: 'repository', fileIds: [], ruleIds: [] },
    command: 'node check.mjs', status: 'passed', snapshotRevision: observed.snapshotRevision,
    testCases: [{ id: 'case:receipt', title: 'receipt retrieval', fileId: 'file:check', status: 'passed' }],
  }];
  const current = designAction(doc, observed);
  assert.equal(current.acceptanceChecks[0].status, 'implemented');
  assert.equal(current.results[0].title, 'Order Service');
  assert.match(current.results.find(item => item.id === 'change:redirect-submit').title,
    /^Redirect .*Checkout.*Order Service/i);
  assert.equal(current.results.find(item => item.id === 'intent:preserve').title, 'Behavior to preserve');
  assert.notEqual(current.evidenceVerdict.status, 'verified',
    'a self-declared verified stage cannot override unresolved architecture requirements');

  observed.executions[0].snapshotRevision = 'snapshot:older';
  const stale = designAction(doc, observed);
  assert.equal(stale.acceptanceChecks[0].status, 'requires-review');
  assert.notEqual(stale.evidenceVerdict.status, 'verified');
});

test('a changed linked rule blocks verification until its current version is accepted', () => {
  const doc = design();
  doc.modules = [{ id: 'proposed:storage', name: 'Storage', path: 'src/storage' }];
  doc.changes = [];
  for (const key of Object.keys(doc.intent)) doc.intent[key] = '';
  doc.governance = {
    ruleIds: ['layers'],
    ruleFingerprints: { layers: 'sha256:old-policy' },
    exceptions: [],
  };
  const observed = catalog([]);
  observed.rules = [{
    id: 'layers', title: 'Layering', requirement: 'Keep storage behind its interface.',
    fingerprint: 'sha256:current-policy', stale: false,
    evaluation: {
      status: 'no-violation-found', evaluatedRevision: observed.snapshotRevision,
      findings: [], includedFileIds: [],
    },
  }];
  const changed = designAction(doc, observed);
  assert.equal(changed.results[0].status, 'implemented');
  assert.equal(changed.governance.rules[0].linkStatus, 'changed');
  assert.equal(changed.governance.rules[0].status, 'requires-review');
  assert.equal(changed.evidenceVerdict.status, 'requires-review');
  assert.match(changed.warnings.join(' '), /review and accept/i);

  delete doc.governance.ruleFingerprints;
  const legacy = designAction(doc, observed);
  assert.equal(legacy.governance.rules[0].linkStatus, 'untracked');
  assert.equal(legacy.evidenceVerdict.status, 'requires-review');
  assert.match(legacy.warnings.join(' '), /without a saved rule fingerprint/i);

  doc.governance.ruleFingerprints = {};
  doc.governance.ruleFingerprints.layers = 'sha256:current-policy';
  const accepted = designAction(doc, observed);
  assert.equal(accepted.governance.rules[0].status, 'no-violation-found');
  assert.equal(accepted.evidenceVerdict.status, 'verified');
});

test('acceptance evidence is tied to the exact requirement text it checked', () => {
  const doc = design(), observed = catalog([receipt]);
  doc.modules = [];
  doc.changes = [{ id:'change:preserve-receipt', kind:'preserve', refIds:[receipt.id],
    description:'Keep receipt retrieval direct.' }];
  for (const key of Object.keys(doc.intent)) doc.intent[key] = '';
  doc.governance = { ruleIds: [], exceptions: [] };
  observed.executions = [{
    id:'verification:checkout', scope:{kind:'repository',fileIds:[],ruleIds:[]},
    command:'node check.mjs', status:'passed', snapshotRevision:observed.snapshotRevision,
    testCases:[{id:'case:receipt',title:'receipt retrieval',fileId:'file:check',status:'passed'}],
  }];
  const before = designAction(doc, observed);
  doc.acceptanceChecks = [{
    id:'acceptance:receipt', title:'Receipt stays direct', level:'required',
    requirementId:'change:preserve-receipt', requirementFingerprint:
      before.results.find(item => item.id === 'change:preserve-receipt').requirementFingerprint,
    executionId:'verification:checkout', testCaseId:'case:receipt',
  }];
  assert.equal(designAction(doc, observed).acceptanceChecks[0].status, 'implemented');
  doc.intent.notes = 'An unrelated working note.';
  assert.equal(designAction(doc, observed).acceptanceChecks[0].status, 'implemented',
    'unrelated design edits do not invalidate evidence for this exact requirement');
  doc.changes[0].description = 'Keep order submission direct.';
  doc.changes[0].refIds = [submit.id];
  const changed = designAction(doc, observed).acceptanceChecks[0];
  assert.equal(changed.status, 'requires-review');
  assert.match(changed.reason, /requirement changed/i);
});

test('a matched requirement stays visible but a truncated scan cannot certify the entire design', () => {
  const doc = design();
  doc.modules = [{id:'proposed:storage',name:'Storage',path:'src/storage'}];
  doc.changes = [];
  doc.governance = {ruleIds:[],exceptions:[]};
  for (const key of Object.keys(doc.intent)) doc.intent[key] = '';
  const observed = catalog([]);
  assert.equal(designAction(doc,observed).evidenceVerdict.status,'verified');
  observed.coverage.skippedByLimit = 3;
  const limited = designAction(doc,observed);
  assert.equal(limited.results[0].status,'implemented');
  assert.equal(limited.evidenceVerdict.status,'requires-review');
  assert.match(limited.warnings.join(' '),/3 skipped/);
  assert.match(designAction(doc,observed,'follow-up').prompt,/Limited scan.*3 skipped/);
});

test('a paged design keeps every checkpoint ID and warns about a newer failure beyond the first page', () => {
  const doc = design(), observed = catalog([receipt]);
  doc.modules = [];
  doc.changes = [{ id: 'change:preserve-receipt', kind: 'preserve', refIds: [receipt.id] }];
  const requirement = designAction(doc, observed).results.find(item => item.id === 'change:preserve-receipt');
  doc.acceptanceChecks = [{
    id: 'acceptance:receipt', title: 'Retrieve a stored receipt', level: 'required',
    requirementId: requirement.id, requirementFingerprint: requirement.requirementFingerprint,
    executionId: 'verification:checkout', testCaseId: 'case:receipt',
  }];
  const scenario = { id: 'case:receipt', title: 'receipt retrieval', fileId: 'file:check', status: 'passed' };
  const siblings = Array.from({ length: 80 }, (_, i) => ({ ...scenario, title: 'other ' + i, id: 'case:other-' + i }));
  const earlier = {
    id: 'verification:checkout', scope: { kind: 'repository', fileIds: [], ruleIds: [] },
    command: 'node check.mjs', status: 'passed', snapshotRevision: observed.snapshotRevision,
    completedAt: '2026-12-10T12:00:00Z', testCases: [...siblings, scenario],
  };
  observed.executions = [earlier, { ...earlier, id: 'verification:latest', status: 'failed',
    command: 'node latest.mjs', completedAt: '2026-12-11T12:00:00Z',
    testCases: [...siblings, { ...scenario, status: 'failed' }] }];
  // The later run covers only the test, outside the design's implementation files.
  observed.executions[1].scope = { kind: 'files', fileIds: ['file:check'], ruleIds: [] };
  const report = designAction(doc, observed, null, '', { browser: true });
  const full = designAction(doc, observed);
  assert.equal(full.executions[0].testCases.length, 81);
  assert.equal(report.evidencePage.total, 164);
  assert.equal(report.evidencePage.items[0].testCases.length, 39);
  const [check] = report.acceptanceChecks;
  assert.equal(check.testCase.id, 'case:receipt');
  assert.equal(check.status, 'requires-review');
  assert.equal(report.evidenceVerdict.passedRequiredChecks, 0);
  assert.match(designAction(doc, observed, 'follow-up').prompt, /Newer conflicting evidence.*latest/);
  assert.match(check.conflictingEvidence, /Newer conflicting evidence.*latest/);
  assert.equal(check.execution.testCases, undefined, 'the linked receipt does not transfer unrelated cases');
  assert.deepEqual(verificationCheckpoint(doc, report).executionIds, verificationCheckpoint(doc, full).executionIds);
});

test('follow-up distinguishes a failed or missing required receipt check from a fully implemented direct route', () => {
  const doc = design(), observed = catalog([receipt]);
  doc.modules = [];
  doc.changes = [{id:'change:preserve-receipt', kind:'preserve', refIds:[receipt.id]}];
  for (const key of Object.keys(doc.intent)) doc.intent[key] = '';
  doc.governance = {ruleIds: [], exceptions: []};
  const requirementFingerprint = designAction(doc, observed).results[0].requirementFingerprint;
  doc.acceptanceChecks = [{
    id:'acceptance:receipt', title:'Retrieve a stored receipt', level:'required',
    requirementId:'change:preserve-receipt', requirementFingerprint,
    executionId:'verification:checkout', testCaseId:'case:receipt',
  }];
  observed.executions = [{
    id:'verification:checkout', scope:{kind:'repository', fileIds:[], ruleIds:[]},
    command:'node check.mjs', status:'failed', snapshotRevision:observed.snapshotRevision,
    summary:'The receipt assertion returned only the total.',
    testCases:[{id:'case:receipt', title:'receipt retrieval', fileId:'file:check',
      startLine:6, endLine:6, status:'failed', expected:'The saved order object.',
      observed:'Only the numeric total.', assertion:'assert.deepEqual(receipt, savedOrder)'}],
  }];
  const report = designAction(doc, observed);
  assert.equal(report.summary.percent, 100);
  assert.equal(report.evidenceVerdict.status, 'conflicting');
  const failed = designAction(doc, observed, 'follow-up');
  assert.match(failed.prompt, /0 of 1/);
  assert.match(failed.prompt, /receipt retrieval.*failed.*case:receipt.*node check.mjs/i);
  assert.match(failed.prompt, /Recorded result: “The receipt assertion returned only the total\.”/);
  assert.match(failed.prompt, /Expected outcome: “The saved order object\.”/);
  assert.match(failed.prompt, /Observed outcome: “Only the numeric total\.”/);
  assert.match(failed.prompt, /Reported assertion: “assert\.deepEqual\(receipt, savedOrder\)”/);
  assert.match(failed.prompt, /Test source: file:check:6/);
  assert.match(failed.prompt, /Keep these direct dependencies[\s\S]*getReceipt/);
  assert.doesNotMatch(failed.prompt, /no applicable changes remain/i);
  observed.executions = [];
  const missing = designAction(doc, observed, 'follow-up');
  assert.match(missing.prompt, /outstanding.*execution.*unavailable/i);
  doc.acceptanceChecks[0].level = 'advisory';
  const advisory = designAction(doc, observed, 'follow-up');
  assert.match(advisory.prompt, /Advisory acceptance evidence \(non-blocking\):[\s\S]*unavailable/);
  assert.doesNotMatch(advisory.prompt, /Required acceptance checks needing work/);
});

test('follow-up retains an implemented redirect when its required check fails', () => {
  const doc = design();
  doc.modules = [];
  doc.changes = [{ id:'change:redirect-submit', kind:'redirect', targetId:service.id,
    refIds:[submit.id], description:'' }];
  for (const key of Object.keys(doc.intent)) doc.intent[key] = '';
  doc.governance = { ruleIds: [], exceptions: [] };
  doc.bindings[service.id] = service.id;
  const redirected = { ...submit, id:'edge:redirected', targetId:service.id };
  const observed = catalog([redirected], true);
  observed.executions = [{ id:'verification:checkout', scope:{kind:'repository',fileIds:[],ruleIds:[]},
    command:'node check.mjs', status:'failed', snapshotRevision:observed.snapshotRevision,
    testCases:[{id:'case:submit',title:'order submission',fileId:'file:check',status:'failed'}] }];
  const before = designAction(doc, observed);
  doc.acceptanceChecks = [{ id:'acceptance:submit', title:'Order submission still works', level:'required',
    requirementId:'change:redirect-submit', requirementFingerprint:before.results[0].requirementFingerprint,
    executionId:'verification:checkout',testCaseId:'case:submit' }];
  const followup = designAction(doc, observed, 'follow-up').prompt;
  assert.match(followup, /change:redirect-submit/);
  assert.match(followup, /Checkout.*Order Service|submitOrder/i);
  assert.doesNotMatch(followup, /No individual architecture edits listed/);
});

test('two proposed modules cannot both claim one observed path as implemented', () => {
  const doc = design();
  doc.changes = [];
  doc.intent = {objective:'',reasoning:'',constraints:'',preserve:'',questions:'',scope:'',notes:''};
  doc.governance = {ruleIds:[],exceptions:[]};
  doc.modules.push({id:'proposed:duplicate-service',name:'Duplicate service',path:'src/order-service'});
  const report = verifyDesign(doc, catalog([], true));
  const modules = report.results.filter(item => item.kind === 'module');
  assert.equal(modules.length, 2);
  assert.ok(modules.every(item => item.status === 'requires-review'));
  assert.ok(modules.every(item => /same repository path|ambiguous/i.test(item.reason)));
});

test('implementation prompts distinguish saved design handoffs from unsaved browser state', () => {
  const doc = design();
  const observed = catalog([submit, receipt]);
  const report = designAction(doc, observed);
  const unsaved = designPrompt(doc, report, 'implementation');
  assert.match(unsaved, /unsaved Cthru design/i);
  assert.match(unsaved, /Export the current revision/i);
  assert.doesNotMatch(unsaved, /Read the attached design/i);
  const saved = designPrompt(doc, report, 'implementation', 'Checkout-order-service.cthru.json');
  assert.match(saved, /Read the attached design/i);
  assert.match(saved, /Checkout-order-service\.cthru\.json/);
  assert.match(saved,
    /node "<path-to-cthru>\/src\/cli\.js" design diff "Checkout-order-service\.cthru\.json" --repo <checkout>/);
  assert.match(saved,
    /node "<path-to-cthru>\/src\/cli\.js" design verify "Checkout-order-service\.cthru\.json" --repo <checkout>/);
  assert.doesNotMatch(saved, /^cthru design /m,
    'portable instructions must not assume a globally linked CLI');
});

test('verifies selected redirects and preserves the parallel receipt dependency', () => {
  const current = verifyDesign(design(), catalog([submit, receipt]));
  assert.deepEqual(current.results.map(item => item.status), [
    'outstanding', 'outstanding', 'outstanding', 'implemented', 'unverifiable', 'unverifiable', 'unverifiable',
  ]);
  assert.equal(current.summary.percent, 14);

  const implementedDesign = design();
  // This case exercises structural redirect drift; semantic purpose is covered
  // separately below with source-backed relationships and assessments.
  implementedDesign.changes[0].description = '';
  implementedDesign.changes[1].description = '';
  implementedDesign.bindings['proposed:order-service'] = service.id;
  const redirected = {
    ...submit, id: 'edge:checkout-service', targetId: service.id, specifier: '../order-service/index.js',
  };
  const serviceStorage = {
    id: 'edge:service-storage', sourceId: service.id, targetId: storage.id,
    type: 'runtime-import', operation: 'storeOrder',
  };
  const complete = verifyDesign(
    implementedDesign,
    catalog([redirected, receipt, serviceStorage], true)
  );
  assert.deepEqual(complete.results.map(item => item.status), [
    'implemented', 'implemented', 'implemented', 'implemented', 'unverifiable', 'unverifiable', 'unverifiable',
  ]);
  assert.equal(complete.summary.percent, 57);

  const drift = verifyDesign(
    { ...implementedDesign, verification: {
      implementedIds: complete.results.filter(item => item.status === 'implemented').map(item => item.id),
      results: [],
      designFingerprint: 'sha256:design',
      designRevision: implementedDesign.revision,
    } },
    catalog([redirected, receipt, serviceStorage, submit], true),
    { designFingerprint: 'sha256:design' }
  );
  assert.equal(drift.results[1].status, 'conflicting');
  assert.equal(drift.results[1].regressed, true);
  assert.equal(drift.summary.regressed, 1);
});

test('redirect verification tolerates ordinal reuse by a provably distinct preserved import', () => {
  const value = design();
  value.modules[0].responsibility = '';
  value.bindings['proposed:order-service'] = service.id;
  value.changes = [
    { id: 'change:submit', kind: 'redirect', targetId: service.id, refIds: [submit.id] },
    { id: 'change:receipt', kind: 'preserve', refIds: [receipt.id] },
  ];
  const movedSubmit = { ...submit, id: 'edge:moved-submit', targetId: service.id, specifier: '../order-service/index.js' };
  const renumberedReceipt = { ...receipt, id: submit.id };
  const report = verifyDesign(value, catalog([movedSubmit, renumberedReceipt], true));
  assert.deepEqual(report.results.slice(0, 3).map(item => item.status), ['implemented', 'implemented', 'implemented']);
});

test('a redirect uses an explicitly approved alias signature rather than its legacy visible name', () => {
  const value = design();
  value.bindings['proposed:order-service'] = service.id;
  value.baseline.refs[submit.id] = {
    ...value.baseline.refs[submit.id], bindings: ['readReceipt'], operation: undefined,
  };
  value.changes = [{
    id: 'change:redirect-approved', kind: 'redirect', targetId: 'proposed:order-service',
    refIds: [submit.id],
  }];
  value.referenceApprovals = {
    [submit.id]: {
      ...value.baseline.refs[submit.id], id: 'edge:approved-receipt', operation: 'savedReceipt',
      bindings: [{
        name: 'readReceipt', imported: 'savedReceipt', local: 'readReceipt', typeOnly: false,
      }],
    },
  };
  value.bindings[submit.id] = 'edge:approved-receipt';
  const moved = {
    id: 'edge:moved-receipt', sourceId: checkout.id, targetId: service.id,
    type: 'runtime-import', operation: 'savedReceipt',
    bindings: [{
      name: 'readReceipt', imported: 'savedReceipt', local: 'readReceipt', typeOnly: false,
    }],
  };
  const good = verifyDesign(value, catalog([moved, receipt], true)).results
    .find(item => item.id === 'change:redirect-approved');
  assert.equal(good.status, 'implemented');

  const wrongExport = {
    ...moved,
    bindings: [{
      name: 'otherReceipt', imported: 'savedReceipt', local: 'otherReceipt', typeOnly: false,
    }],
  };
  const drift = verifyDesign(value, catalog([wrongExport, receipt], true)).results
    .find(item => item.id === 'change:redirect-approved');
  assert.equal(drift.status, 'outstanding');
});

test('a redirect reports a missing unaffected parallel reference as conflicting', () => {
  const value = design();
  value.bindings['proposed:order-service'] = service.id;
  const redirected = { ...submit, id: 'edge:moved', targetId: service.id };
  const report = verifyDesign(value, catalog([redirected], true));
  assert.equal(report.results[1].status, 'conflicting');
  assert.deepEqual(report.results[1].evidence.missingPreservedReferenceIds, [receipt.id]);
});

test('ambiguous dependency matches require review instead of claiming implementation', () => {
  const value = design();
  value.bindings['proposed:order-service'] = service.id;
  value.changes = [{
    id: 'change:add', kind: 'add', sourceId: service.id, targetId: storage.id,
    type: 'api', refIds: [], description: 'An operation that still needs identity.',
  }];
  const report = verifyDesign(value, catalog([
    { id: 'relationship:a', sourceId: service.id, targetId: storage.id, type: 'api', operation: 'POST /a' },
    { id: 'relationship:b', sourceId: service.id, targetId: storage.id, type: 'api', operation: 'POST /b' },
  ], true));
  assert.equal(report.results.find(item => item.id === 'change:add').status, 'requires-review');
});

test('an import operation can match a structured scanner binding', () => {
  const value = design();
  value.bindings['proposed:order-service'] = service.id;
  value.changes = [{
    id: 'change:add-import', kind: 'add', sourceId: service.id, targetId: storage.id,
    type: 'runtime-import', operation: 'storeOrder', refIds: [],
  }];
  const observed = {
    id: 'edge:service-storage', sourceId: service.id, targetId: storage.id,
    type: 'runtime-import', specifier: '../storage/orders.js',
    bindings: [{ name: 'save', imported: 'storeOrder', local: 'save', typeOnly: false }],
  };
  const result = verifyDesign(value, catalog([observed], true)).results
    .find(item => item.id === 'change:add-import');
  assert.equal(result.status, 'implemented');
  assert.deepEqual(result.evidence.referenceIds, [observed.id]);
});

test('responsibility changes remain unverified until current source-backed analysis agrees', () => {
  const value = design();
  value.changes = [{
    id: 'change:responsibility', kind: 'responsibility', sourceId: checkout.id,
    refIds: [], description: 'Collects payment details.',
  }];
  assert.equal(verifyDesign(value, catalog([])).results.find(item => item.id === 'change:responsibility').status, 'unverifiable');
  const matching = catalog([]);
  matching.nodes = [{ ...checkout, responsibility: 'Collects payment details.' }, storage];
  assert.equal(verifyDesign(value, matching).results.find(item => item.id === 'change:responsibility').status, 'implemented');
});

test('generated implementation and follow-up prompts preserve intent and omit visual layout', () => {
  const value = design();
  const report = verifyDesign(value, catalog([submit, receipt]));
  const implementation = designPrompt(value, report, 'implementation');
  assert.match(implementation, /Order Service\.cthru\.json/);
  assert.match(implementation, /edge:submit/);
  assert.match(implementation, /bindings submitOrder/);
  assert.match(implementation, /specifier \.\.\/storage\/orders\.js/);
  assert.match(implementation, /edge:receipt/);
  assert.match(implementation, /Checkout → Order Service/);
  assert.match(implementation, /Coordinates order submission/);
  assert.match(implementation, /Do not change receipt retrieval/);
  assert.match(implementation, /selected underlying reference IDs/);
  assert.doesNotMatch(implementation, /420|positions|zoom|colour/i);

  const followUp = designPrompt(value, report, 'follow-up');
  assert.match(followUp, /change:redirect-submit/);
  assert.match(followUp, /change:service-storage/);
  assert.doesNotMatch(followUp, /### change:preserve-receipt/);
  assert.doesNotMatch(followUp, /change:preserve-receipt: implemented/);
  assert.match(followUp, /node "<path-to-cthru>\/src\/cli\.js" design verify "Order Service\.cthru\.json" --repo <checkout>/);
  assert.match(designPrompt(value, report, 'investigation'), /Source modification requires separate user authorization/);
});

test('generated prompts show aliased binding identity instead of object coercion', () => {
  const value = design();
  value.referenceApprovals = {};
  value.bindings[submit.id] = 'edge:approved-submit';
  value.referenceApprovals[submit.id] = {
    ...value.baseline.refs[submit.id], id: 'edge:approved-submit', bindings: [{
    name: 'submit', imported: 'submitOrder', local: 'submit', typeOnly: false,
    }],
  };
  const prompt = designPrompt(value, verifyDesign(value, catalog([submit, receipt])), 'implementation');
  assert.match(prompt, /explicitly approved current signature/);
  assert.match(prompt, /bindings submitOrder as submit/);
  assert.doesNotMatch(prompt, /\[object Object\]/);
});

test('normalizing an empty approvals map does not invalidate historical prompt fingerprints', () => {
  const value = design();
  const historical = designFingerprint(value);
  value.referenceApprovals = {};
  assert.equal(designFingerprint(value), historical);
});

test('free-standing intent, constraints, preservation and questions remain explicit open requirements', () => {
  const value = design();
  value.modules = [];
  value.changes = [];
  value.intent.questions = 'Which retry policy is acceptable?';
  const report = verifyDesign(value, catalog([]));
  assert.deepEqual(report.results.map(item => [item.id, item.status]), [
    ['intent:objective', 'unverifiable'],
    ['intent:constraints', 'unverifiable'],
    ['intent:preserve', 'unverifiable'],
    ['intent:questions', 'requires-review'],
  ]);
  assert.equal(report.summary.percent, 0);
  const prompt = designPrompt(value, report, 'follow-up');
  assert.match(prompt, /intent:objective: unverifiable/);
  assert.match(prompt, /intent:questions: requires-review/);
});

test('high-level change constraints cannot be certified by a matching edge alone', () => {
  const value = design();
  value.modules = [];
  value.changes = [{
    id: 'change:guarded-add', kind: 'add', refIds: [], sourceId: checkout.id, targetId: storage.id,
    type: 'runtime-import', operation: 'submitOrder', constraints: 'Authentication remains enforced.',
  }];
  const report = verifyDesign(value, catalog([submit, receipt]));
  assert.equal(report.results[0].status, 'partial');
  assert.equal(report.results[0].assessmentEligible, true);
  assert.match(report.results[0].reason, /constraint/i);
});

test('unknown prompt purposes are rejected and large prompts stay bounded', () => {
  assert.throws(() => designPrompt(design(), null, 'deploy'), /Unknown design prompt purpose/);
  const value = design();
  value.changes = Array.from({ length: 200 }, (_, index) => ({
    id: `change:${index}`, kind: 'add', sourceId: checkout.id, targetId: storage.id,
    refIds: [], description: 'x'.repeat(500),
  }));
  const prompt = designPrompt(value);
  assert.ok(prompt.length <= 28_000);
  assert.match(prompt, /Summary truncated/);
});

test('foreign repositories fail closed and incomplete scopes cannot certify removal', () => {
  const foreign = catalog([submit, receipt]);
  foreign.repository.anchor = 'other:anchor';
  foreign.repository.localId = 'local:other';
  const incompatible = verifyDesign(design(), foreign);
  assert.ok(incompatible.results.every(item => item.status === 'requires-review'));
  const blockedPrompt = designAction(design(), foreign, 'implementation', 'order.cthru.json');
  assert.equal(blockedPrompt.blocked, true);
  assert.equal(blockedPrompt.reconciliation.compatible, false);
  assert.match(blockedPrompt.prompt, /Do not implement this design yet/);
  assert.doesNotMatch(blockedPrompt.prompt, /Implement this architecture design/);

  const value = design();
  value.modules = [];
  value.changes = [{ id: 'change:remove', kind: 'remove', refIds: [submit.id] }];
  const incomplete = catalog([receipt]);
  incomplete.coverage.skippedByLimit = 1;
  const report = verifyDesign(value, incomplete);
  assert.equal(report.results[0].status, 'unverifiable');
  assert.match(report.results[0].reason, /incomplete structural source scope/);

  const configIncomplete = catalog([receipt]);
  configIncomplete.nodes = configIncomplete.nodes.map(node =>
    node.id === checkout.id
      ? { ...node, analysisComplete: true, dependenciesConfigComplete: false }
      : node
  );
  assert.equal(verifyDesign(value, configIncomplete).results[0].status, 'unverifiable');
  const computed = catalog([receipt, { id:'edge:computed', sourceId:checkout.id, targetId:null,
    resolution:'unresolved', type:'runtime-import' }]);
  assert.equal(verifyDesign(value, computed).results[0].status, 'unverifiable');
});

test('browser design handoff uses the current local CLI without requiring a global command', () => {
  const result = designAction(design(), catalog([submit, receipt]), 'implementation', 'order.cthru.json', {
    viewer: { root: 'C:\\work\\checkout', cliPath: 'C:\\tools\\Cthru\\src\\cli.js' },
  });
  assert.match(result.agentRequest,
    /node 'C:\\tools\\Cthru\\src\\cli\.js' design diff FILE --repo CHECKOUT/);
  assert.match(result.agentRequest,
    /node 'C:\\tools\\Cthru\\src\\cli\.js' design attach FILE RESULT\.json/);
  assert.doesNotMatch(result.agentRequest, /Run cthru design/);
});

test('semantic relationships require current evidence and requested contract details', () => {
  const value = design();
  value.modules = [];
  value.changes = [{
    id: 'change:http', kind: 'add', refIds: [], sourceId: checkout.id, targetId: storage.id,
    type: 'api', operation: 'POST /orders', inputs: 'OrderDraft', outputs: 'OrderReceipt',
  }];
  const observed = {
    id: 'relationship:orders', sourceId: checkout.id, targetId: storage.id,
    type: 'api', operation: 'POST /orders', basis: 'documented', stale: false,
    inputs: ['OrderDraft'], outputs: [],
  };
  const partial = verifyDesign(value, catalog([observed]));
  assert.equal(partial.results[0].status, 'partial');
  assert.equal(partial.results[0].method, 'agent');
  const complete = verifyDesign(value, catalog([{ ...observed, outputs: ['OrderReceipt'] }]));
  assert.equal(complete.results[0].status, 'implemented');
  assert.equal(complete.results[0].method, 'agent');
  const stale = verifyDesign(value, catalog([{ ...observed, stale: true }]));
  assert.equal(stale.results[0].status, 'outstanding');

  const substringOnly = verifyDesign(value, catalog([{ ...observed, outputs: ['OrderReceiptEnvelope'] }]));
  assert.equal(substringOnly.results[0].status, 'partial');
  const wrongCase = verifyDesign(value, catalog([{ ...observed, operation: 'post /orders', outputs: ['OrderReceipt'] }]));
  assert.equal(wrongCase.results[0].status, 'outstanding');
});

test('runtime proposals cannot be certified by type-only imports with the same binding', () => {
  const value = design();
  value.modules = [];
  value.changes = [{
    id:'change:runtime-submit', kind:'add', refIds:[], sourceId:checkout.id, targetId:storage.id,
    type:'runtime-import', operation:'submitOrder',
  }];
  const typeOnly = { ...submit, id:'edge:type-submit', type:'type-import' };
  assert.equal(verifyDesign(value, catalog([typeOnly])).results[0].status, 'outstanding');
});

test('preservation does not accept a different semantic operation on the same route', () => {
  const value = design();
  value.modules = [];
  const submitted = {
    id: 'relationship:submit', sourceId: checkout.id, targetId: storage.id, type: 'api',
    description: 'Submits an order.', inputs: ['Order'], outputs: ['Confirmation'],
    evidence: [{fileId:'file:checkout',startLine:4,endLine:7}],
  };
  value.baseline.refs = { [submitted.id]: submitted };
  value.changes = [{id:'change:preserve-submit',kind:'preserve',refIds:[submitted.id]}];
  const receiptRequest = {
    id: 'relationship:receipt', sourceId: checkout.id, targetId: storage.id, type: 'api',
    description: 'Reads a receipt.', inputs: ['Receipt id'], outputs: ['Receipt'],
    evidence: [{fileId:'file:checkout',startLine:9,endLine:12}], basis:'documented', stale:false,
  };
  const report = verifyDesign(value, catalog([receiptRequest]));
  assert.equal(report.results[0].status, 'requires-review');
  assert.match(report.results[0].reason, /submits an order|identity|operation/i);
  assert.deepEqual(report.results[0].evidence.referenceIds, ['relationship:receipt']);
  const assessedCatalog = catalog([receiptRequest]);
  assessedCatalog.nodes.push({id:'file:review',kind:'file',name:'review.js',path:'review.js',lineCount:4});
  const withAssessment = verifyDesign(value, assessedCatalog, { currentAssessments: [{
    id:'assessment:submit',kind:'assessment',requirementId:'change:preserve-submit',outcome:'supported',
    stale:false,designRevision:value.revision,snapshotRevision:assessedCatalog.snapshotRevision,
    stateRevision:assessedCatalog.stateRevision,evidence:[{fileId:'file:review',startLine:1,endLine:2}],
  }] });
  assert.equal(withAssessment.results[0].status, 'requires-review');
  assert.equal(withAssessment.results[0].assessment, undefined);
});

test('preservation reports an explicitly requested contract that changed on the same operation', () => {
  const value = design();
  value.modules = [];
  const submitted = {
    id:'relationship:orders', sourceId:checkout.id, targetId:storage.id, type:'api', operation:'POST /orders',
    description:'Submits an order.', inputs:['Order'], outputs:['Confirmation'],
    evidence:[{fileId:'file:checkout',startLine:4,endLine:7}],
  };
  value.baseline.refs = { [submitted.id]: submitted };
  value.changes = [{
    id:'change:preserve-order-contract',kind:'preserve',refIds:[submitted.id],
    inputs:'Order',outputs:'Confirmation',
  }];
  const changed = {
    ...submitted, id:'relationship:current-orders', outputs:['Receipt'], basis:'documented', stale:false,
    evidence:[{fileId:'file:checkout',startLine:5,endLine:8}],
  };
  const report = verifyDesign(value, catalog([changed]));
  assert.equal(report.results[0].status, 'requires-review');
  assert.match(report.results[0].reason, /identify|operation|evidence/i);
});

test('stale interpreted relationships cannot prove removal or redirect state', () => {
  const baseline = {
    id: 'relationship:legacy', sourceId: checkout.id, targetId: storage.id,
    type: 'api', operation: 'POST /orders', description: 'Submits an order.',
    basis: 'inferred', stale: false,
  };
  const removing = design();
  removing.intent = { objective: '', reasoning: '', constraints: '', preserve: '', questions: '', scope: '', notes: '' };
  removing.modules = [];
  removing.baseline.refs = { [baseline.id]: baseline };
  removing.changes = [{ id: 'change:remove-legacy', kind: 'remove', refIds: [baseline.id] }];
  const staleOld = { ...baseline, stale: true };
  const removal = verifyDesign(removing, catalog([staleOld])).results.find(item => item.id === 'change:remove-legacy');
  assert.equal(removal.status, 'unverifiable');

  const redirecting = structuredClone(removing);
  redirecting.modules = [];
  redirecting.changes = [{ id: 'change:redirect-legacy', kind: 'redirect', refIds: [baseline.id],
    targetId: service.id, type: 'api', operation: baseline.operation }];
  const redirected = { ...baseline, id: 'relationship:service', targetId: service.id,
    description: baseline.description, stale: false };
  const redirect = verifyDesign(redirecting, catalog([staleOld, redirected], true)).results
    .find(item => item.id === 'change:redirect-legacy');
  assert.equal(redirect.status, 'partial');
  assert.doesNotMatch(redirect.reason, /original route also remains/i);
});

test('relationship purpose and effects remain open until current evidence supports them', () => {
  const value = design();
  value.intent = { objective: '', reasoning: '', constraints: '', preserve: '', questions: '', scope: '', notes: '' };
  value.modules = [];
  value.changes = [{
    id: 'change:encrypted-submit', kind: 'add', refIds: [], sourceId: checkout.id, targetId: storage.id,
    type: 'api', operation: 'POST /orders', description: 'Encrypts and submits an order.',
    effects: 'Writes an audit record',
  }];
  const observed = {
    id: 'relationship:encrypted-submit', sourceId: checkout.id, targetId: storage.id,
    type: 'api', operation: 'POST /orders', description: 'Encrypts and submits an order.',
    effects: ['Writes an audit record'], basis: 'documented', stale: false,
  };
  assert.equal(verifyDesign(value, catalog([observed])).results[0].status, 'implemented');
  const changed = { ...observed, description: 'Submits an order.', effects: ['Writes metrics'] };
  const partial = verifyDesign(value, catalog([changed])).results[0];
  assert.equal(partial.status, 'partial');
  assert.equal(partial.assessmentEligible, true);
});

test('module parent areas are included in prompts and verified against current containment', () => {
  const value = design();
  value.intent.objective = '';
  value.intent.constraints = '';
  value.intent.preserve = '';
  value.changes = [];
  value.modules = [{ id: 'proposed:order-service', name: 'Order Service', path: 'src/order-service',
    parentId: storage.id, responsibility: '' }];
  value.bindings['proposed:order-service'] = service.id;
  value.baseline.nodes[storage.id] = storage;
  const contained = catalog([], true);
  contained.nodes = contained.nodes.map(node => node.id === service.id ? { ...node, parentId: storage.id } : node);
  assert.equal(verifyDesign(value, contained).results[0].status, 'implemented');
  const moved = structuredClone(contained);
  moved.nodes = moved.nodes.map(node => node.id === service.id ? { ...node, parentId: checkout.id } : node);
  assert.equal(verifyDesign(value, moved).results[0].status, 'partial');
  assert.match(designPrompt(value), /parent area: Storage/);

  const legacyFileParent = structuredClone(value);
  legacyFileParent.modules[0].parentId = 'file:legacy-parent';
  legacyFileParent.baseline.nodes['file:legacy-parent'] = {
    id: 'file:legacy-parent', kind: 'file', name: 'legacy.ts', path: 'src/legacy.ts',
  };
  const fileCatalog = structuredClone(contained);
  fileCatalog.nodes.push({ id: 'file:legacy-parent', kind: 'file', name: 'legacy.ts', path: 'src/legacy.ts' });
  fileCatalog.nodes = fileCatalog.nodes.map(node => node.id === service.id
    ? { ...node, parentId: 'file:legacy-parent', fileId: 'file:legacy-parent' }
    : node);
  assert.equal(verifyDesign(legacyFileParent, fileCatalog).results[0].status, 'requires-review',
    'a legacy file/function parent remains inspectable but cannot certify containment');

  const sameObservedNode = structuredClone(value);
  sameObservedNode.modules[0].parentId = 'component:parent-alias';
  sameObservedNode.baseline.nodes['component:parent-alias'] = {
    id: 'component:parent-alias', kind: 'component', name: 'Order Service alias', path: service.path,
  };
  sameObservedNode.bindings['component:parent-alias'] = service.id;
  assert.equal(verifyDesign(sameObservedNode, contained).results[0].status, 'requires-review',
    'a second portable ID bound to the child itself is not a parent');
});

test('design comparison reports approved identity changes', () => {
  const left = design();
  const right = structuredClone(left);
  const approved = { ...submit, id: 'edge:approved-submit', bindings: [{ imported: 'saveOrder', local: 'submitOrder' }] };
  right.bindings[submit.id] = approved.id;
  right.referenceApprovals = { [submit.id]: approved };
  right.governance.exceptions = [{ ruleId: 'layers', reason: 'Approved migration window.' }];
  right.acceptanceChecks = [{ id: 'acceptance:receipt', requirementId: 'intent:preserve',
    title: 'Receipt behavior', level: 'required' }];
  right.lineage = { parentDesignId: left.id, parentRevision: left.revision, rationale: 'Compare another route.' };
  const compared = compareDesigns(left, right);
  assert.equal(compared.identity.bindings.added.length, 1);
  assert.equal(compared.identity.referenceApprovals.added.length, 1);
  assert.equal(compared.governance.modified.length, 1);
  assert.equal(compared.governanceChanged, true);
  assert.equal(compared.acceptanceChecks.added.length, 1);
  assert.equal(compared.lineageChanged, true);
});

test('generated routes use explicitly approved current endpoints', () => {
  const value = design();
  value.modules = [{ id: 'proposed:order-service', name: 'Order Service', path: 'src/order-service' }];
  value.changes = [{ id: 'change:redirect', kind: 'redirect', refIds: [submit.id],
    sourceId: checkout.id, targetId: 'proposed:order-service', type: submit.type }];
  const approved = { ...submit, id: 'edge:current-submit', sourceId: 'component:current-client',
    sourcePath: 'apps/web/current.js', bindings: submit.bindings };
  value.bindings[submit.id] = approved.id;
  value.referenceApprovals = { [submit.id]: approved };
  const prompt = designPrompt(value);
  assert.match(prompt, /apps\/web\/current\.js → Order Service\./);
  assert.doesNotMatch(prompt, /Checkout → Order Service\./);
});

test('another explicit redirect does not become an implicit preservation requirement', () => {
  const value = design();
  value.modules[0].responsibility = '';
  value.bindings['proposed:order-service'] = service.id;
  value.changes = [
    { id: 'change:submit', kind: 'redirect', targetId: service.id, refIds: [submit.id] },
    { id: 'change:receipt', kind: 'redirect', targetId: service.id, refIds: [receipt.id] },
  ];
  const movedSubmit = { ...submit, id: 'edge:moved-submit', targetId: service.id, specifier: '../order-service/index.js' };
  const movedReceipt = { ...receipt, id: 'edge:moved-receipt', targetId: service.id, specifier: '../order-service/index.js' };
  const report = verifyDesign(value, catalog([movedSubmit, movedReceipt], true));
  assert.deepEqual(report.results.slice(0, 3).map(item => item.status), ['implemented', 'implemented', 'implemented']);
});

test('Poteto boundary assessments expose potential, current and exception states', () => {
  const checkoutFile = {
    id: 'file:checkout.ts', kind: 'file', name: 'checkout.ts', path: 'src/checkout/checkout.ts',
    analysisStatus: 'parsed', supported: true, analysisComplete: true, dependenciesConfigComplete: true,
  };
  const storageFile = {
    id: 'file:storage.ts', kind: 'file', name: 'storage.ts', path: 'src/storage/storage.ts',
    analysisStatus: 'parsed', supported: true, analysisComplete: true, dependenciesConfigComplete: true,
  };
  const value = design();
  value.modules = [];
  value.changes = [{
    id: 'change:forbidden', kind: 'add', refIds: [], sourceId: checkoutFile.id,
    targetId: storageFile.id, type: 'runtime-import', operation: 'submitOrder',
  }];
  value.governance.exceptions = [{ ruleId: 'layers', reason: 'Temporary migration path.' }];
  const rule = {
    id: 'layers', title: 'Layer boundary', requirement: 'Checkout cannot import storage.',
    include: ['src/checkout/**'], exclude: [],
    check: { kind: 'forbid-import', targets: ['src/storage/**'] },
    evaluation: { status: 'no-violation-found', includedFileIds: [checkoutFile.id], findings: [] },
  };
  const base = catalog([]);
  base.nodes.push(checkoutFile, storageFile);
  base.rules = [rule];
  const potential = verifyDesign(value, base);
  const assessment = potential.governance.assessments[0];
  assert.equal(assessment.status, 'potential-violation');
  assert.equal(assessment.exception, 'Temporary migration path.');

  const edge = {
    id: 'edge:forbidden', sourceId: checkoutFile.id, targetId: storageFile.id,
    type: 'runtime-import', operation: 'submitOrder', basis: 'extracted',
  };
  const current = structuredClone(base);
  current.refs = [edge];
  current.rules[0].evaluation.findings = [{ status: 'violation-found', edgeId: edge.id }];
  assert.equal(verifyDesign(value, current).governance.assessments[0].status, 'current-violation');

  const memberCurrent = structuredClone(base);
  memberCurrent.refs = [{ ...edge, id: edge.id + ':binding:submitOrder', bindings: ['submitOrder'] }];
  memberCurrent.rules[0].evaluation.findings = [{ status: 'violation-found', edgeId: edge.id }];
  assert.equal(verifyDesign(value, memberCurrent).governance.assessments[0].status, 'current-violation',
    'a binding-level reference still links to the deterministic finding for its source statement');
});

test('forbid-import governance does not treat node entry points as direct imports', () => {
  const value = design();
  value.modules = [];
  const processEntry = {
    id: 'edge:process', sourceId: checkout.id, targetId: storage.id,
    type: 'process', kind: 'process', specifier: '../storage/worker.mjs',
    basis: 'extracted', resolution: 'internal', bindings: [],
  };
  value.baseline.refs = { [processEntry.id]: processEntry };
  value.changes = [{
    id: 'change:move-process', kind: 'redirect', refIds: [processEntry.id], targetId: storage.id,
  }];
  const current = catalog([processEntry]);
  current.rules = [{
    id: 'layers', title: 'Layer boundary', requirement: 'Checkout cannot import storage.',
    include: ['src/checkout/**'], exclude: [],
    check: { kind: 'forbid-import', targets: ['src/storage/**'] },
    evaluation: { status: 'no-violation-found', evaluatedRevision: current.snapshotRevision, findings: [] },
  }];

  assert.deepEqual(verifyDesign(value, current).governance.assessments, []);
});

test('Poteto rules preview their scope on a proposed module path', () => {
  const value = design();
  value.changes = [];
  const current = catalog([]);
  current.rules = [{
    id: 'service-layer', title: 'Service layer', requirement: 'Services must keep transport separate.',
    include: ['src/order-service/**'], exclude: ['src/order-service/generated/**'],
    evaluation: { status: 'not-evaluated', includedFileIds: [], findings: [] },
  }];
  const report = verifyDesign(value, current);
  assert.deepEqual(report.governance.plannedScopes.map(item => [item.moduleId, item.ruleId, item.status]), [
    ['proposed:order-service', 'service-layer', 'applies'],
  ]);
  assert.equal(report.governance.plannedScopes[0].scopeKind, 'prospective-file');
  assert.equal(report.governance.plannedScopes[0].probePath, 'src/order-service/index.ts');
});

test('stale Poteto rules and uncertain import intent remain advisory', () => {
  const value = design();
  value.modules = [];
  value.changes = [{
    id: 'change:uncertain', kind: 'add', refIds: [], sourceId: checkout.id,
    targetId: storage.id, type: 'import', operation: 'submitOrder',
  }];
  const rule = {
    id: 'layers', title: 'Layer boundary', requirement: 'Checkout cannot import storage.',
    include: ['src/checkout/**'], exclude: [], stale: false,
    check: { kind: 'forbid-import', targets: ['src/storage/**'] },
    evaluation: { status: 'no-violation-found', evaluatedRevision: 'snapshot:current', findings: [] },
  };
  const current = catalog([]);
  current.nodes = [
    { ...checkout, kind: 'file', path: 'src/checkout/checkout.ts', analysisStatus: 'parsed', supported: true },
    { ...storage, kind: 'file', path: 'src/storage/storage.ts', analysisStatus: 'parsed', supported: true },
  ];
  current.rules = [rule];
  assert.equal(verifyDesign(value, current).governance.assessments[0].status, 'requires-review');
  current.rules[0].stale = true;
  value.changes[0].type = 'runtime-import';
  const stale = verifyDesign(value, current);
  assert.equal(stale.governance.assessments[0].status, 'requires-review');
  assert.ok(stale.warnings.some(message => /rule layers.*stale/i.test(message)));

  current.rules[0].stale = false;
  current.rules[0].evaluation.status = 'violation-found';
  current.rules[0].evaluation.findingCount = 2;
  const debt = verifyDesign(value, current);
  assert.ok(debt.warnings.some(message => /2 violation findings/.test(message)));
});

test('duplicate, contradictory and cyclic proposals are surfaced as warnings', () => {
  const value = design();
  value.modules = [];
  value.changes = [
    { id: 'change:a', kind: 'redirect', refIds: [submit.id], targetId: checkout.id },
    { id: 'change:b', kind: 'remove', refIds: [submit.id] },
    { id: 'change:c', kind: 'add', refIds: [], sourceId: storage.id, targetId: checkout.id,
      type: 'runtime-import' },
    { id: 'change:d', kind: 'add', refIds: [], sourceId: storage.id, targetId: checkout.id,
      type: 'runtime-import' },
  ];
  const report = verifyDesign(value, catalog([submit, receipt]));
  assert.ok(report.warnings.some(message => /contradictory/.test(message)));
  assert.ok(report.warnings.some(message => /same route/.test(message)));
  assert.ok(report.warnings.some(message => /dependency cycle/.test(message)));
});

test('only current cited assessments can resolve semantic-only verification', () => {
  const value = design();
  value.modules = [];
  value.changes = [{
    id: 'change:responsibility', kind: 'responsibility', refIds: [], nodeId: checkout.id,
    responsibility: 'Collects payment details.',
  }];
  const assessment = {
    id: 'assessment:responsibility',
    kind: 'assessment',
    requirementId: 'change:responsibility',
    outcome: 'supported',
    designRevision: value.revision,
    snapshotRevision: 'snapshot:current',
    stateRevision: 'state:one',
    designFingerprint: 'sha256:current-design',
    stale: false,
    evidence: [{ fileId: 'file:checkout.ts', startLine: 1, endLine: 8 }],
  };
  const current = catalog([]);
  current.nodes.push({
    id: 'file:checkout.ts', kind: 'file', name: 'checkout.ts', path: 'src/checkout.ts', lineCount: 20,
    analysisStatus: 'parsed', supported: true, analysisComplete: true, dependenciesConfigComplete: true,
  });
  const fresh = verifyDesign(value, current, {
    designFingerprint: 'sha256:current-design',
    currentAssessments: [assessment],
  });
  assert.equal(fresh.results[0].status, 'implemented');
  assert.equal(fresh.results[0].method, 'agent');
  assert.match(fresh.results[0].reason, /Runtime behavior still depends/);

  const stale = verifyDesign(value, current, {
    designFingerprint: 'sha256:current-design',
    currentAssessments: [{ ...assessment, stale: true }],
  });
  assert.equal(stale.results[0].status, 'unverifiable');

  const missingState = verifyDesign(value, current, {
    designFingerprint: 'sha256:current-design',
    currentAssessments: [{ ...assessment, stateRevision: undefined }],
  });
  assert.equal(missingState.results[0].status, 'unverifiable');

  const contradicted = verifyDesign(value, current, {
    designFingerprint: 'sha256:current-design',
    currentAssessments: [{ ...assessment, outcome: 'contradicted' }],
  });
  assert.equal(contradicted.results[0].status, 'conflicting');
});

test('imported assessment citations must resolve to exact current source ranges', () => {
  const value = design();
  value.modules = [];
  value.changes = [{
    id: 'change:responsibility', kind: 'responsibility', refIds: [], nodeId: checkout.id,
    responsibility: 'Collects payment details.',
  }];
  const fingerprint = designFingerprint(value);
  value.agentResults = [{
    id: 'assessment:spoofed', kind: 'assessment', requirementId: 'change:responsibility',
    outcome: 'supported', text: 'Claimed without real evidence.', designRevision: value.revision,
    snapshotRevision: 'snapshot:current', stateRevision: 'state:one', designFingerprint: fingerprint,
    evidence: [{ fileId: 'file:missing.ts', startLine: 500, endLine: 500 }],
    createdAt: '2026-01-01T00:00:00.000Z',
  }];
  const report = designAction(value, catalog([]));
  assert.equal(report.results[0].status, 'unverifiable');
  assert.equal(report.agentResults[0].stale, true);
});

test('assessment freshness follows its requirement, cited files and linked rules', () => {
  const value = design();
  value.modules = [];
  value.changes = [{
    id: 'change:responsibility', kind: 'responsibility', refIds: [], nodeId: checkout.id,
    responsibility: 'Collects payment details.',
  }];
  const current = catalog([]);
  value.governance.ruleIds = ['rule:linked', 'rule:unrelated'];
  value.governance.ruleFingerprints = {
    'rule:linked': 'sha256:rule',
    'rule:unrelated': 'sha256:unrelated',
  };
  current.rules = [{
    id: 'rule:linked', fingerprint: 'sha256:rule', title: 'Checkout responsibility',
    requirement: 'Checkout owns payment collection.', include: ['src/checkout/**'], exclude: [],
    evaluation: { status: 'not-evaluated', includedFileIds: [], findings: [] },
  }, {
    id: 'rule:unrelated', fingerprint: 'sha256:unrelated', title: 'Unrelated storage policy',
    requirement: 'Storage owns backups.', include: ['src/storage/**'], exclude: [],
    evaluation: { status: 'not-evaluated', includedFileIds: [], findings: [] },
  }];
  current.nodes.push({
    id: 'file:checkout.ts', kind: 'file', name: 'checkout.ts', path: 'src/checkout.ts', hash: 'hash:one',
    lineCount: 20, analysisStatus: 'parsed', supported: true, analysisComplete: true,
    dependenciesConfigComplete: true,
  }, {
    id: 'file:helper.ts', kind: 'file', name: 'helper.ts', path: 'src/helper.ts', hash: 'hash:helper',
    lineCount: 20, analysisStatus: 'parsed', supported: true, analysisComplete: true,
    dependenciesConfigComplete: true,
  }, {
    id: 'file:a.ts', kind: 'file', name: 'a.ts', path: 'src/a.ts', hash: 'hash:a', lineCount: 5,
  }, {
    id: 'file:b.ts', kind: 'file', name: 'b.ts', path: 'src/b.ts', hash: 'hash:b', lineCount: 5,
  });
  current.refs = [{
    id: 'edge:helper-data', sourceId: 'file:helper.ts', targetId: 'file:a.ts', basis: 'extracted',
    type: 'runtime-import', kind: 'import', specifier: '@data', bindings: ['value'],
    resolution: 'internal', moduleLoad: 'runtime',
  }];
  const assessment = {
    id: 'assessment:responsibility', kind: 'assessment', requirementId: 'change:responsibility',
    outcome: 'supported', text: 'The implementation has this responsibility.', designRevision: value.revision,
    snapshotRevision: current.snapshotRevision, stateRevision: current.stateRevision,
    designFingerprint: designFingerprint(value), evidence: [
      { fileId: 'file:checkout.ts', startLine: 1, endLine: 8 },
      { fileId: 'file:helper.ts', startLine: 1, endLine: 8 },
    ],
    ruleIds: ['rule:linked'],
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  assessment.assessmentFingerprint = assessmentContextFingerprint(value, assessment, current);
  value.agentResults = [assessment];

  const unrelatedWorkspaceChange = { ...current, stateRevision: 'state:unrelated', snapshotRevision: 'snapshot:unrelated' };
  const stillCurrent = designAction(value, unrelatedWorkspaceChange);
  assert.equal(stillCurrent.agentResults[0].stale, false);
  assert.equal(stillCurrent.results[0].status, 'implemented');
  assert.equal(stillCurrent.results[0].title, 'Responsibility of Checkout');
  assert.deepEqual(stillCurrent.results[0].evidence.citations, assessment.evidence,
    'shared review output exposes the exact source citations behind an agent verdict');

  const upgraded = structuredClone(unrelatedWorkspaceChange);
  upgraded.refs[0].bindings = [{ imported: 'value', local: 'value', name: 'value', typeOnly: false }];
  assert.equal(designAction(value, upgraded).agentResults[0].stale, false,
    'A simple binding can reproduce the legacy fingerprint when its cited source hash matches');
  const aliased = structuredClone(upgraded);
  aliased.refs[0].bindings[0].imported = 'differentExport';
  assert.equal(designAction(value, aliased).agentResults[0].stale, true);
  const modified = structuredClone(upgraded);
  modified.nodes.find(node => node.id === 'file:helper.ts').hash = 'hash:modified';
  assert.equal(designAction(value, modified).agentResults[0].stale, true);

  const unrelatedRuleChanged = structuredClone(unrelatedWorkspaceChange);
  unrelatedRuleChanged.rules.find(rule => rule.id === 'rule:unrelated').fingerprint = 'sha256:changed';
  assert.equal(designAction(value, unrelatedRuleChanged).agentResults[0].stale, false,
    'An assessment remains current when a Poteto rule it did not rely on changes');

  const linkedRuleRemoved = { ...unrelatedWorkspaceChange,
    rules: unrelatedWorkspaceChange.rules.filter(rule => rule.id !== 'rule:linked') };
  assert.equal(designAction(value, linkedRuleRemoved).agentResults[0].stale, true);

  const citedDependencyChanged = structuredClone(unrelatedWorkspaceChange);
  citedDependencyChanged.refs[0].targetId = 'file:b.ts';
  assert.equal(designAction(value, citedDependencyChanged).agentResults[0].stale, true,
    'Changing the resolved target of a dependency from a cited helper invalidates its assessment');

  const citedSourceChanged = structuredClone(unrelatedWorkspaceChange);
  citedSourceChanged.nodes.find(node => node.id === 'file:checkout.ts').hash = 'hash:two';
  const stale = designAction(value, citedSourceChanged);
  assert.equal(stale.agentResults[0].stale, true);
  assert.equal(stale.results[0].status, 'unverifiable');
});

test('persisted checkpoints detect proposed-module drift as a regression', () => {
  const value = design();
  value.modules[0].responsibility = '';
  value.changes = [];
  value.bindings['proposed:order-service'] = service.id;
  value.verification = {
    implementedIds: ['proposed:order-service'], results: [], designFingerprint: 'sha256:design',
    designRevision: value.revision,
  };
  const drifted = catalog([]);
  const report = verifyDesign(value, drifted, { designFingerprint: 'sha256:design' });
  assert.equal(report.results[0].status, 'outstanding');
  assert.equal(report.results[0].regressed, true);
  assert.equal(report.summary.regressed, 1);
});
