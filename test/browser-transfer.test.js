import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../src/server/http.js';

test('large browser responses negotiate gzip and deliver identical decoded JSON', async t => {
  const state = {
    snapshot: {
      revision: 'fixture',
      files: Array.from({ length: 600 }, (_, i) => ({ id: 'file:' + i, path: 'src/module-' + i + '.ts', symbols: [] })),
      edges: [],
    },
  };
  const server = createApp({ state: () => state });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/browser-state';
  const plain = await fetch(url, { headers: { 'Accept-Encoding': 'gzip;q=0' } });
  assert.equal(plain.status, 200);
  assert.equal(plain.headers.get('Content-Encoding'), null);
  const json = await plain.text();
  const compressed = await fetch(url, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(compressed.headers.get('Content-Encoding'), 'gzip');
  assert.equal(compressed.headers.get('Vary'), 'Accept-Encoding');
  assert.ok(Number(compressed.headers.get('Content-Length')) < Buffer.byteLength(json));
  assert.equal(await compressed.text(), json);
});
