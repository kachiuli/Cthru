import assert from 'node:assert/strict';
import test from 'node:test';

import {extractDiagramFacts} from '../src/analysis/diagram-facts.js';

const file = {id:'file:schema.prisma', path:'schema.prisma'};

test('Prisma entity diagrams ignore attributes in comments and strings and resolve named relations', () => {
  const text = [
    'model Person {',
    '  id Int @id',
    '  posts Post[] @relation("Author")',
    '}',
    'model Post {',
    '  id Int @id',
    '  authorId Int',
    '  author Person @relation("Author", fields: [authorId], references: [id])',
    '  note String // example @id',
    '  code String @default("@id")',
    '}',
  ].join('\n');

  const [diagram] = extractDiagramFacts({kind:'entity', file, text});

  assert.deepEqual(diagram.nodes.map(node => [node.label, node.members]), [
    ['Person', ['id: Int [PK]', 'posts: Post[]']],
    ['Post', ['id: Int [PK]', 'authorId: Int', 'author: Person', 'note: String', 'code: String']],
  ]);
  assert.deepEqual(diagram.edges.map(edge => ({
    source:edge.source,
    target:edge.target,
    label:edge.label,
    evidence:edge.evidence,
  })), [{
    source:'entity:Post',
    target:'entity:Person',
    label:'authorId → id',
    evidence:[{fileId:file.id, startLine:8, endLine:8}],
  }]);
});

test('Prisma entity diagrams retain unnamed explicit relations', () => {
  const text = [
    'model User {',
    '  id Int @id',
    '  entries Entry[]',
    '}',
    'model Entry {',
    '  id Int @id',
    '  userId Int',
    '  user User @relation(fields: [userId], references: [id])',
    '}',
  ].join('\n');

  const [diagram] = extractDiagramFacts({kind:'entity', file, text});

  assert.deepEqual(diagram.edges.map(edge => [edge.source, edge.target, edge.label]), [
    ['entity:Entry', 'entity:User', 'userId → id'],
  ]);
});

test('Prisma entity diagrams read named relation arguments independently of order', () => {
  for (const [args,label] of [
    ['fields: [parentId], references: [id], onDelete: Cascade', 'parentId → id'],
    ['onDelete: Cascade, fields: [parentId], references: [id]', 'parentId → id'],
    ['references: [tenantId, id], fields: [tenantId, parentId]', 'tenantId, parentId → tenantId, id'],
  ]) {
    const text = [
      'model Parent {',
      '  tenantId Int',
      '  id Int',
      '  children Child[]',
      '}',
      'model Child {',
      '  tenantId Int',
      '  parentId Int',
      `  parent Parent @relation("Family", ${args})`,
      '}',
    ].join('\n');

    const [diagram] = extractDiagramFacts({kind:'entity', file, text});
    assert.deepEqual(diagram.edges.map(edge => edge.label), [label], args);
  }
});

test('Prisma entity diagrams ignore malformed relation column arguments', () => {
  for (const args of [
    'fields: parentId, references: [id]',
    'fields: [parentId, other], references: [id]',
    'fields: [parentId], fields: [other], references: [id]',
    'fields: [parentId] references: [id]',
    'fields: [,parentId], references: [id]',
  ]) {
    const [diagram] = extractDiagramFacts({kind:'entity', file, text:`
    model Parent {
      id Int @id
      children Child[]
    }
    model Child {
      parentId Int
      parent Parent @relation(${args})
    }
  `});
    assert.deepEqual(diagram.edges, [], args);
  }
});
