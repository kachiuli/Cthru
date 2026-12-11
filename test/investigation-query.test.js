import assert from 'node:assert/strict';
import test from 'node:test';

import { queryWorkspace } from '../src/server/query.js';

const client = {
  id: 'file:client',
  path: 'apps/web/client.ts',
  packageId: 'package:web',
  componentId: 'component:web',
  supported: true,
  analysisStatus: 'parsed',
  analysisComplete: true,
  dependenciesConfigComplete: false,
  configContext: { status: 'incomplete', complete: false, path: 'apps/web/tsconfig.json' },
  symbols: [{
    id: 'symbol:client%23function%3Aload%3A1',
    name: 'load',
    qualifiedName: 'load',
    kind: 'function',
    startLine: 8,
    endLine: 10,
  }],
};
const partial = {
  id: 'file:partial',
  path: 'apps/web/partial.ts',
  packageId: 'package:web',
  componentId: 'component:web',
  supported: true,
  analysisStatus: 'partial',
  analysisComplete: false,
  dependenciesConfigComplete: true,
  symbols: [],
};
const handler = {
  id: 'file:handler',
  path: 'apps/api/handler.ts',
  packageId: 'package:api',
  componentId: 'component:api',
  supported: true,
  analysisStatus: 'parsed',
  analysisComplete: true,
  dependenciesConfigComplete: true,
  configContext: { status: 'matched', complete: true, path: 'apps/api/tsconfig.json' },
  symbols: [],
};
const edges = [
  {
    id: 'edge:computed',
    sourceId: client.id,
    targetId: null,
    kind: 'dynamic-import',
    specifier: '<computed>',
    resolution: 'unresolved',
    computed: true,
    moduleLoad: 'runtime',
    line: 3,
  },
  {
    id: 'edge:missing',
    sourceId: client.id,
    targetId: null,
    kind: 'import',
    specifier: '#missing',
    resolution: 'unresolved',
    reason: 'package-import-not-defined',
    moduleLoad: 'runtime',
    line: 4,
  },
  {
    id: 'edge:uncertain',
    sourceId: client.id,
    targetId: handler.id,
    kind: 'import',
    specifier: '@api/handler',
    resolution: 'internal',
    moduleLoad: 'uncertain',
    moduleLoadReason: 'compiler-options-incomplete',
    line: 5,
  },
  {
    id: 'edge:cross-boundary',
    sourceId: client.id,
    targetId: handler.id,
    kind: 'import',
    specifier: '@api/handler',
    resolution: 'internal',
    moduleLoad: 'runtime',
    line: 6,
  },
];

function analysis(overrides = {}) {
  return {
    groups: overrides.groups ?? [],
    roles: [
      {
        nodeId: client.id,
        title: 'Old client role',
        responsibility: 'Old',
        basis: 'inferred',
        stale: true,
        staleReasons: ['Supporting source changed.'],
        evidence: [{ fileId: client.id, startLine: 1, endLine: 2 }],
      },
      ...(overrides.roles ?? []),
    ],
    relationships: overrides.relationships ?? [],
    assessments: [],
  };
}

function state(agentAnalysis = analysis()) {
  return {
    repositoryId: 'repository:fixture',
    stateRevision: 'state:1',
    snapshot: {
      name: 'fixture',
      root: 'C:\\fixture',
      revision: 'sha256:fixture',
      files: [client, partial, handler],
      edges,
      components: [
        { id: 'component:web', name: 'web', fileIds: [client.id, partial.id] },
        { id: 'component:api', name: 'api', fileIds: [handler.id] },
      ],
      packages: [
        { id: 'package:web', name: 'web', path: 'apps/web', fileIds: [client.id, partial.id] },
        { id: 'package:api', name: 'api', path: 'apps/api', fileIds: [handler.id] },
      ],
      coverage: { inventoryTruncated: false },
    },
    agentAnalysis,
    rules: [{
      name: 'verified-behavior.yaml',
      rule: {
        id: 'verified-behavior',
        title: 'Verify client behavior',
        requirement: 'Verify the client behavior.',
        categories: ['Verification'],
      },
      evaluation: {
        included: [client.id],
        excluded: [],
        status: 'not-evaluated',
        findings: [],
      },
      stale: false,
    }],
    verificationRuns: [],
    validationErrors: [],
  };
}

const request = (value, offset = 0, limit = 200) =>
  queryWorkspace(value, {
    collection: 'investigations',
    selection: { kind: 'package', id: 'package:web' },
    offset,
    limit,
  });

test('one-sided requests retain a provider investigation even when the client knows its expected output', () => {
  const record = { id: 'relationship:client-only', type: 'api', sourceId: client.id, targetId: null,
    operation: 'GET /items', basis: 'inferred', outputs: ['Expected items'],
    evidence: [{ fileId: client.id, startLine: 6, endLine: 6 }] };
  record.contractSides = { source: { summary: 'Client expects items', evidence: record.evidence } };
  const pending = request(state(analysis({ relationships: [record] }))).items;
  assert.match(pending.find(item => item.selectionId === record.id && item.category === 'contract').reason, /provider/);
  const stale = request(state(analysis({ relationships: [{ ...record, stale: true }] }))).items;
  assert.equal(stale.find(item => item.selectionId === record.id)?.category, 'refresh');
  const provider = { summary: 'Returns the item list', evidence: [{ fileId: handler.id, startLine: 1, endLine: 3 }] };
  const complete = { ...record, targetId: handler.id, outputs: [], evidence: [...record.evidence, ...provider.evidence],
    contractSides: { ...record.contractSides, target: provider } };
  const later = request(state(analysis({ relationships: [complete] }))).items;
  assert.equal(later.some(item => item.category === 'contract' && item.selectionId === record.id), false);
});

test('a stale team-rule assertion re-enters the attached area’s investigation queue', () => {
  const view = state();
  const link = { id: 'evidence:client-return', kind: 'test-assertion', title: 'Client return contract',
    nodeId: client.id, ruleIds: ['verified-behavior'], stale: true,
    staleReasons: ['Rule changed.'], evidence: [{ fileId: handler.id, startLine: 1, endLine: 1 }] };
  view.agentAnalysis.evidenceLinks = [link];
  const from = id => queryWorkspace(view, { collection: 'investigations', selection: { kind: 'file', id }, category: 'refresh' });
  assert.ok(from(client.id).items.some(item => item.title.includes(link.title) && item.selectionId === client.id));
  assert.ok(from(handler.id).items.every(item => !item.title.includes(link.title)));
  link.stale = false;
  assert.ok(from(client.id).items.every(item => !item.title.includes(link.title)));
});

test('verification investigation freshness follows the relevant rule in a multi-rule run', () => {
  const view = state();
  view.verificationRuns = [{
    id: 'verification:multi-rule',
    snapshotRevision: view.snapshot.revision,
    scope: {
      kind: 'files', fileIds: [client.id],
      ruleIds: ['verified-behavior', 'other-rule'],
    },
    staleRuleIds: ['other-rule'],
    untrackedRuleIds: [],
  }];
  const verificationItems = () => request(view).items.filter((item) =>
    item.id === 'investigation:verification:verified-behavior');
  assert.equal(verificationItems().length, 0);
  view.verificationRuns[0].staleRuleIds = ['verified-behavior'];
  assert.equal(verificationItems().length, 1);
});

test('investigation queries page honest dependency, contract, freshness, coverage, and rule gaps', () => {
  const first = request(state(), 0, 3);
  assert.equal(first.returned, 3);
  assert.equal(first.nextOffset, 3);
  assert.equal(first.selection.title, 'web');
  const full = request(state());
  assert.deepEqual(
    new Set(full.items.map((entry) => entry.category)),
    new Set([
      'dependency',
      'contract',
      'explanation',
      'refresh',
      'coverage',
      'rule-assessment',
      'verification',
    ])
  );
  assert.equal(full.items.find((entry) => entry.selectionId === 'edge:computed').selectionKind, 'edge');
  assert.equal(full.items.find((entry) => entry.selectionId === 'edge:missing').priority, 'high');
  assert.ok(full.items.find((entry) => entry.selectionId === 'edge:uncertain'));
  assert.ok(full.items.find((entry) => entry.category === 'contract').reason.includes('does not establish'));
  assert.ok(full.items.find((entry) => entry.category === 'refresh').evidence.length);
  assert.equal(new Set(full.items.map((entry) => entry.id)).size, full.items.length);
  assert.deepEqual(
    request(state(), 3, 3).items.map((entry) => entry.id),
    full.items.slice(3, 6).map((entry) => entry.id)
  );
});

test('reviewed unknowns and current contracts clear queue items until their evidence becomes stale', () => {
  const unresolvedRole = {
    nodeId: 'edge:computed',
    title: 'Computed target remains unsupported',
    responsibility: 'The bounded source does not establish a finite module target.',
    basis: 'unresolved',
    stale: false,
    staleReasons: [],
    evidence: [{ fileId: client.id, startLine: 3, endLine: 3 }],
  };
  const relationship = {
    id: 'relationship:web-api',
    sourceId: 'package:web',
    targetId: 'package:api',
    type: 'api',
    operation: 'Documented web-to-API request',
    description: 'The client calls the API.',
    basis: 'documented',
    inputs: ['Client request'],
    outputs: ['API response'],
    effects: [],
    errors: [],
    stale: false,
    staleReasons: [],
    evidence: [
      { fileId: client.id, startLine: 6, endLine: 6 },
      { fileId: handler.id, startLine: 1, endLine: 1 },
    ],
  };
  const reviewed = request(state(analysis({
    roles: [unresolvedRole],
    relationships: [relationship],
  })));
  assert.equal(reviewed.items.some((entry) => entry.selectionId === 'edge:computed'), false);
  assert.equal(reviewed.items.some((entry) => entry.category === 'contract'), false);
  assert.equal(state(analysis({ roles: [unresolvedRole] })).snapshot.dependencyResolutionComplete, undefined);

  const noContractRole = {
    ...unresolvedRole,
    nodeId: 'edge:cross-boundary',
    title: 'No supported communication contract',
    responsibility: 'The import is structural; bounded source does not establish a separate call or contract.',
    evidence: [{ fileId: client.id, startLine: 6, endLine: 6 }],
  };
  const negativeConclusion = request(state(analysis({ roles: [noContractRole] })));
  assert.equal(negativeConclusion.items.some((entry) => entry.category === 'contract'), false);
  const staleNegative = request(state(analysis({
    roles: [{ ...noContractRole, stale: true, staleReasons: ['Supporting source changed.'] }],
  })));
  assert.ok(staleNegative.items.find((entry) => entry.category === 'contract'));

  const stale = request(state(analysis({
    roles: [{ ...unresolvedRole, stale: true, staleReasons: ['Supporting source changed.'] }],
    relationships: [{
      ...relationship,
      stale: true,
      staleReasons: ['Resolved dependencies or contracts changed.'],
    }],
  })));
  assert.ok(stale.items.find((entry) => entry.selectionId === 'edge:computed'));
  assert.ok(stale.items.find((entry) => entry.category === 'contract'));
  assert.equal(
    stale.items.filter((entry) => entry.category === 'refresh').length,
    3
  );
});

test('investigation categories filter before paging and reject unsupported values', () => {
  const value = state();
  const contracts = queryWorkspace(value, {
    collection: 'investigations',
    selection: { kind: 'package', id: 'package:web' },
    category: 'contract',
    offset: 0,
    limit: 1,
  });
  assert.equal(contracts.total, 1);
  assert.equal(contracts.returned, 1);
  assert.equal(contracts.nextOffset, null);
  assert.equal(contracts.items[0].category, 'contract');
  assert.throws(
    () => queryWorkspace(value, { collection: 'investigations', category: 'unknown' }),
    /supported investigation category/
  );
  assert.throws(
    () => queryWorkspace(value, { collection: 'files', category: 'coverage' }),
    /only supported for investigation/
  );
});

test('incomplete communication and stale semantic records remain distinct and clickable', () => {
  const staleGroup = {
    id: 'group:stale-feature',
    title: 'Stale feature',
    parentId: 'repository',
    fileIds: [client.id],
    stale: true,
    staleReasons: ['Membership changed.'],
    evidence: [{ fileId: client.id, startLine: 1, endLine: 1 }],
  };
  const staleGroupRole = {
    nodeId: staleGroup.id,
    title: 'Stale feature role',
    responsibility: 'Old feature role.',
    basis: 'inferred',
    stale: true,
    staleReasons: ['Membership changed.'],
    evidence: [{ fileId: client.id, startLine: 1, endLine: 1 }],
  };
  const missingRole = {
    nodeId: 'file:removed',
    title: 'Removed file role',
    responsibility: 'The old file was removed.',
    basis: 'inferred',
    stale: true,
    staleReasons: ['Referenced node is missing.'],
    evidence: [{ fileId: client.id, startLine: 2, endLine: 2 }],
  };
  const vagueRelationship = {
    id: 'relationship:vague',
    sourceId: 'package:web',
    targetId: 'package:api',
    type: 'api',
    description: 'The applications communicate somehow.',
    operation: '',
    basis: 'unresolved',
    inputs: [],
    outputs: [],
    effects: [],
    errors: [],
    stale: false,
    staleReasons: [],
    evidence: [{ fileId: client.id, startLine: 6, endLine: 6 }],
  };
  const result = request(state(analysis({
    groups: [staleGroup],
    roles: [staleGroupRole, missingRole],
    relationships: [vagueRelationship],
  })));
  const refresh = result.items.filter((entry) => entry.category === 'refresh');
  assert.equal(new Set(refresh.map((entry) => entry.id)).size, refresh.length);
  assert.ok(refresh.find((entry) => entry.selectionId === staleGroup.id));
  assert.ok(refresh.find((entry) => entry.selectionId === client.id && entry.title.includes('Removed')));
  assert.ok(result.items.find((entry) =>
    entry.category === 'contract' && entry.selectionId === vagueRelationship.id
  ));
  assert.ok(result.items.find((entry) =>
    entry.category === 'contract' && entry.selectionId === 'edge:cross-boundary'
  ));
});

test('explanation category exposes the selected area and its direct unexplained children', () => {
  const value = state();
  const repository = queryWorkspace(value, {
    collection: 'investigations',
    selection: { kind: 'repository', id: 'repository' },
    category: 'explanation',
    offset: 0,
    limit: 20,
  });
  assert.deepEqual(
    new Set(repository.items.map((entry) => entry.selectionId)),
    new Set(['package:web', 'package:api'])
  );

  const selectedPackage = queryWorkspace(value, {
    collection: 'investigations',
    selection: { kind: 'package', id: 'package:web' },
    category: 'explanation',
    offset: 0,
    limit: 20,
  });
  assert.equal(selectedPackage.items[0].selectionId, 'package:web');
  assert.ok(selectedPackage.items.find((entry) => entry.selectionId === partial.id));
  assert.equal(selectedPackage.items.some((entry) => entry.selectionId === handler.id), false);

  const selectedFile = queryWorkspace(value, {
    collection: 'investigations',
    selection: { kind: 'file', id: client.id },
    category: 'explanation',
    offset: 0,
    limit: 20,
  });
  assert.deepEqual(selectedFile.items.map((entry) => entry.selectionId), [client.symbols[0].id]);
  assert.equal(selectedFile.items[0].evidence[0].startLine, 8);
});

test('repository explanations fall back to physical children in a flat single-package project', () => {
  const value = state({ groups: [], roles: [], relationships: [], assessments: [] });
  value.snapshot = {
    ...value.snapshot,
    files: [
      { ...client, path: 'entry.ts', packageId: 'package:root', componentId: 'component:root' },
      { ...handler, path: 'src/handler.ts', packageId: 'package:root', componentId: 'component:root' },
    ],
    edges: [],
    packages: [{ id: 'package:root', name: 'flat', path: '.', fileIds: [client.id, handler.id] }],
    components: [{ id: 'component:root', name: 'root', path: '.', fileIds: [client.id, handler.id] }],
  };
  const result = queryWorkspace(value, {
    collection: 'investigations',
    selection: { kind: 'repository', id: 'repository' },
    category: 'explanation',
    offset: 0,
    limit: 20,
  });
  assert.deepEqual(
    result.items.map((entry) => entry.selectionId),
    ['directory:src', client.id]
  );
});
