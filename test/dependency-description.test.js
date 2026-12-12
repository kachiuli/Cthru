import assert from 'node:assert/strict';
import test from 'node:test';

import {
  dependencyBindingLabel,
  dependencyBindingNames,
  dependencyBundleCountLabel,
  dependencyBundleCounts,
  dependencyBundleLabel,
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
    { type: 'runtime-import', bindings: ['one', 'two', 'three'] },
    { type: 'runtime-import', bindingNames: ['four', 'five'] },
  ];
  assert.equal(dependencyBundleLabel(imports), '2 imports · 5 members');
  assert.equal(dependencyBundleLabel([
    { type: 'runtime-import', bindings: ['submitOrder'] },
    { type: 'runtime-import', bindings: ['readReceipt'] },
  ]), '2 imports · submitOrder, readReceipt');
  assert.deepEqual(dependencyBundleCounts(imports), {
    statements: 2,
    distinctMembers: 5,
    editableOccurrences: 5,
  });
  assert.equal(dependencyBundleCountLabel(imports),
    '2 source statements · 5 distinct names · 5 editable occurrences');
  assert.deepEqual(dependencyBundleCounts([
    { id: 'relationship:submit', type: 'api', operation: 'POST /orders' },
    { id: 'relationship:receipt', type: 'api', operation: 'GET /receipts' },
  ]), { statements: 2, distinctMembers: 2, editableOccurrences: 2 });
});
