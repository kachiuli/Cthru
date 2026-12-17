import assert from 'node:assert/strict';
import test from 'node:test';

import {extractDiagramFacts} from '../src/analysis/diagram-facts.js';

const file = {id:'file:compose.yaml', path:'compose.yaml'};

test('Compose deployment diagrams resolve direct service aliases with source evidence', () => {
  const text = [
    'x-template: &app',
    '  image: example',
    '  depends_on: [db]',
    'services:',
    '  db: { image: example }',
    '  api: *app',
    '  worker:',
    '    <<: *app',
  ].join('\n');

  const [diagram] = extractDiagramFacts({kind:'deployment', file, text});

  assert.deepEqual(diagram.edges.map(edge => [edge.source, edge.target]), [
    ['service:api', 'service:db'],
    ['service:worker', 'service:db'],
  ]);
  assert.deepEqual(diagram.edges.map(edge => edge.evidence.map(item => item.startLine)), [
    [3, 6],
    [3, 8],
  ]);
});

test('Compose deployment diagrams report unsafe direct service aliases as uncertain', () => {
  const text = [
    'x-invalid: &invalid not-a-service-map',
    'services:',
    '  db: { image: example }',
    '  api: *invalid',
  ].join('\n');

  const [diagram] = extractDiagramFacts({kind:'deployment', file, text});

  assert.deepEqual(diagram.edges, []);
  assert.match(diagram.notes.join(' '), /service mappings could not be resolved safely.*api/i);
});

test('Compose deployment diagrams resolve inherited depends_on while preserving direct declarations and overrides', () => {
  const text = [
    'x-app: &app',
    '  depends_on:',
    '    db:',
    '      condition: service_started',
    'services:',
    '  db:',
    '    image: postgres:17',
    '  web:',
    '    <<: *app',
    '    image: example/web',
    '  worker:',
    '    <<: *app',
    '    depends_on: {}',
    '    image: example/worker',
    '  admin:',
    '    depends_on: [db]',
  ].join('\n');

  const [diagram] = extractDiagramFacts({kind:'deployment', file, text});

  assert.deepEqual(diagram.edges.map(edge => [edge.source, edge.target]), [
    ['service:web', 'service:db'],
    ['service:admin', 'service:db'],
  ]);
  assert.deepEqual(diagram.edges[0].evidence, [
    {fileId:file.id, startLine:3, endLine:3},
    {fileId:file.id, startLine:9, endLine:9},
  ]);
  assert.deepEqual(diagram.edges[1].evidence, [
    {fileId:file.id, startLine:16, endLine:16},
  ]);
});

test('Compose deployment diagrams report cyclic and excessive inherited dependencies as uncertain', () => {
  const cyclic = [
    'x-loop: &loop',
    '  <<: *loop',
    'services:',
    '  web:',
    '    <<: *loop',
  ].join('\n');
  const [cyclicDiagram] = extractDiagramFacts({kind:'deployment', file, text:cyclic});
  assert.deepEqual(cyclicDiagram.edges, []);
  assert.match(cyclicDiagram.notes.join(' '), /inherited depends_on.*web.*cyclic, invalid or excessive/i);

  const chain = ['x-base-0: &base0 {}'];
  for (let index = 1; index <= 18; index++) {
    chain.push(`x-base-${index}: &base${index}`, `  <<: *base${index - 1}`);
  }
  chain.push(
    'services:',
    '  worker:',
    '    <<: *base18',
    '  direct:',
    '    depends_on: [db]',
    '  db:',
    '    image: postgres:17',
  );
  const [excessiveDiagram] = extractDiagramFacts({kind:'deployment', file, text:chain.join('\n')});
  assert.deepEqual(excessiveDiagram.edges.map(edge => [edge.source, edge.target]), [
    ['service:direct', 'service:db'],
  ]);
  assert.match(excessiveDiagram.notes.join(' '),
    /inherited depends_on.*services: worker\..*cyclic, invalid or excessive/i);
});

test('Compose deployment diagrams do not treat a quoted merge-looking key as inheritance', () => {
  const text = [
    'x-app: &app',
    '  depends_on: [db]',
    'services:',
    '  db:',
    '    image: postgres:17',
    '  web:',
    '    "<<": *app',
  ].join('\n');

  const [diagram] = extractDiagramFacts({kind:'deployment', file, text});

  assert.deepEqual(diagram.edges, []);
  assert.doesNotMatch(diagram.notes.join(' '), /could not be resolved safely/i);
});

test('Compose deployment diagrams resolve an aliased inherited depends_on value', () => {
  const text = [
    'x-deps: &deps',
    '  - db',
    'x-app: &app',
    '  depends_on: *deps',
    'services:',
    '  db:',
    '    image: postgres:17',
    '  web:',
    '    <<: *app',
  ].join('\n');

  const [diagram] = extractDiagramFacts({kind:'deployment', file, text});

  assert.deepEqual(diagram.edges.map(edge => [edge.source, edge.target]), [
    ['service:web', 'service:db'],
  ]);
  assert.deepEqual(diagram.edges[0].evidence.map(item => item.startLine), [2, 4, 9]);
});

test('Compose deployment diagrams cite the selected alias in a multiline merge sequence', () => {
  const text = [
    'x-base: &base',
    '  image: example/base',
    'x-app: &app',
    '  depends_on: [db]',
    'services:',
    '  db:',
    '    image: postgres:17',
    '  web:',
    '    <<:',
    '      - *base',
    '      - *app',
  ].join('\n');

  const [diagram] = extractDiagramFacts({kind:'deployment', file, text});

  assert.deepEqual(diagram.edges[0].evidence.map(item => item.startLine), [4, 11]);
});

test('Compose merge limits do not make unrelated plain services uncertain', () => {
  const text = Array.from({length:1100}, (_, index) => `x-empty-${index}: &empty${index} {}`);
  text.push('services:', '  web:', '    <<:');
  text.push(...Array.from({length:1100}, (_, index) => `      - *empty${index}`));
  text.push('  direct:', '    depends_on: [db]', '  db: {}');

  const [diagram] = extractDiagramFacts({kind:'deployment', file, text:text.join('\n')});

  assert.deepEqual(diagram.edges.map(edge => [edge.source, edge.target]), [
    ['service:direct', 'service:db'],
  ]);
  assert.match(diagram.notes.join(' '), /inherited depends_on.*services: web\./i);
});
