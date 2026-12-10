import assert from 'node:assert/strict';
import test from 'node:test';

import {
  dependencyBindingNames,
  dependencyBundleLabel,
  dependencyDetail,
  dependencyRoute,
  dependencyTypeLabel,
} from '../src/dependency-description.js';

test('describes imports with their route, bindings, line and runtime certainty', () => {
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

test('bundle labels keep reference and member counts distinct', () => {
  const imports = [
    { type: 'runtime-import', bindings: ['one', 'two', 'three'] },
    { type: 'runtime-import', bindingNames: ['four', 'five'] },
  ];
  assert.equal(dependencyBundleLabel(imports), '2 imports · 5 members');
  assert.equal(dependencyBundleLabel([
    { type: 'runtime-import', bindings: ['submitOrder'] },
    { type: 'runtime-import', bindings: ['readReceipt'] },
  ]), '2 imports · submitOrder, readReceipt');
});
