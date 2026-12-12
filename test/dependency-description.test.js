import assert from 'node:assert/strict';
import test from 'node:test';

import {
  dependencyBindingLabel,
  dependencyBindingNames,
  dependencyBundleCountLabel,
  dependencyBundleCountExplanation,
  dependencyBundleCounts,
  dependencyBundleLabel,
  dependencyReferenceGroups,
  dependencyDetail,
  dependencyReferenceLabel,
  dependencyRoute,
  dependencyTypeLabel,
} from '../src/dependency-description.js';

test('Renamed imports and re-exports show both the original and local names', () => {
  assert.equal(dependencyBindingLabel({
    name: 'readReceipt', imported: 'savedReceipt', local: 'readReceipt', typeOnly: false,
  }), 'savedReceipt as readReceipt');
  assert.equal(dependencyBindingLabel({
    name: 'PublicReceipt', imported: 'Receipt', exported: 'PublicReceipt', typeOnly: true,
  }), 'Receipt as PublicReceipt (type only)');
});

test('Two imports from the same file are distinguishable by their local names', () => {
  const base = {
    type: 'runtime-import', kind: 'import', specifier: '../storage/storage.js', line: 4,
  };
  assert.equal(dependencyReferenceLabel({
    ...base, bindings: [{ imported: 'readReceipt', local: 'readPrimary' }],
  }), 'readReceipt as readPrimary · Runtime import · line 4 · ../storage/storage.js');
  assert.equal(dependencyReferenceLabel({
    ...base, bindings: [{ imported: 'readReceipt', local: 'readFallback' }],
  }), 'readReceipt as readFallback · Runtime import · line 4 · ../storage/storage.js');
});

test('An import shows which file uses what, on which line, and whether it can run', () => {
  const runtime = {
    sourcePath: 'checkout/checkout.js', targetPath: 'storage/storage.js',
    specifier: '../storage/storage.js', kind: 'import', moduleLoad: 'runtime',
    bindings: [{ name: 'submitOrder' }], line: 1,
  };
  assert.deepEqual(dependencyBindingNames(runtime), ['submitOrder']);
  assert.equal(dependencyRoute(runtime), 'checkout/checkout.js → storage/storage.js');
  assert.equal(dependencyDetail(runtime), 'Runtime import · submitOrder · line 1');

  assert.equal(dependencyTypeLabel({ ...runtime, moduleLoad: 'uncertain' }),
    'Import with uncertain runtime status');
  assert.equal(dependencyTypeLabel({ ...runtime, moduleLoad: 'erased', typeOnly: false }),
    'Import erased from runtime');
  assert.equal(dependencyTypeLabel({ ...runtime, moduleLoad: 'erased', typeOnly: true }),
    'Type-only import');
});

test('One import of three names is counted differently from three imports', () => {
  const imports = [
    { id: 'edge:one', sourceId: 'file:a', sourcePath: 'src/a.js', type: 'runtime-import', bindings: ['one', 'two', 'three'] },
    { id: 'edge:two', sourceId: 'file:b', sourcePath: 'src/b.js', type: 'runtime-import', bindingNames: ['four', 'five'] },
  ];
  assert.equal(dependencyBundleLabel(imports), '2 imports · 5 members');
  assert.equal(dependencyBundleLabel([
    { type: 'runtime-import', bindings: ['submitOrder'] },
    { type: 'runtime-import', bindings: ['readReceipt'] },
  ]), '2 imports · submitOrder, readReceipt');
  assert.deepEqual(dependencyBundleCounts(imports), {
    sourceFiles: 2,
    statements: 2,
    distinctMembers: 5,
    editableOccurrences: 5,
  });
  assert.equal(dependencyBundleCountLabel(imports),
    '2 source files · 2 source statements · 5 distinct names · 5 editable occurrences');
  assert.match(dependencyBundleCountExplanation(imports),
    /Selecting “one, two, three” changes only that row/);
  assert.deepEqual(dependencyReferenceGroups([
    { ...imports[0], id: 'edge:one:binding:one', bindings: ['one'] },
    { ...imports[0], id: 'edge:one:binding:two', bindings: ['two'] },
    imports[1],
  ]).map(file => ({ label: file.label, occurrences: file.referenceIds.length,
    statements: file.statements.map(statement => statement.referenceIds.length) })), [
    { label: 'src/a.js', occurrences: 2, statements: [2] },
    { label: 'src/b.js', occurrences: 1, statements: [1] },
  ]);
  assert.deepEqual(dependencyBundleCounts([
    { id: 'relationship:submit', type: 'api', operation: 'POST /orders' },
    { id: 'relationship:receipt', type: 'api', operation: 'GET /receipts' },
  ]), { sourceFiles: 2, statements: 2, distinctMembers: 2, editableOccurrences: 2 });
});
