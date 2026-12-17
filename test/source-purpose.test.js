import assert from 'node:assert/strict';
import test from 'node:test';

import { sourcePurpose } from '../src/source-purpose.js';

test('classifies colocated end-to-end specs as tests without hiding ordinary source', () => {
  for (const extension of ['js','jsx','mjs','cjs','ts','tsx','mts','cts']) {
    const file = 'features/checkout/verification/browser/cart.e2e.' + extension;
    assert.equal(sourcePurpose(file), 'tests', file);
  }
  assert.equal(sourcePurpose('features/checkout/e2e-client.ts'), 'application');
  assert.equal(sourcePurpose('features/checkout/cart.ts'), 'application');
});
