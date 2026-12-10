import assert from 'node:assert/strict';
import { checkout, receipt } from './checkout/checkout.js';

assert.equal(receipt('absent'), null);
assert.deepEqual(checkout({ id: 'A', total: 25 }), { id: 'A', total: 25 });
assert.deepEqual(receipt('A'), { id: 'A', total: 25 });
assert.throws(() => checkout({ total: 25 }), /order ID/);
console.log('Order submission, receipt retrieval and missing IDs checked.');
