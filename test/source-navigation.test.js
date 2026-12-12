import assert from 'node:assert/strict';
import test from 'node:test';

import { encodeCursor, pageSourceText, searchSourceText } from '../src/server/source-navigation.js';

test('source cursors preserve Unicode in unpadded base64url JSON', () => {
  const cursor = encodeCursor({ selectionId: 'symbol:🙂', line: 3 });
  assert.doesNotMatch(cursor, /[+/=]/);
  assert.deepEqual(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')), {
    version: 1,
    selectionId: 'symbol:🙂',
    line: 3,
  });
});

test('a Unicode character at a page boundary remains part of the source', () => {
  const text = '1234\uFEFFq';
  const page = pageSourceText({ startLine: 1, endLine: 1, text }, 4, 4);
  assert.equal(page.text, text.slice(4));
  assert.equal(page.textBytes, Buffer.byteLength(page.text));
});

test('source pages preserve complete lines, separators, and UTF-8 cursor boundaries', () => {
  const excerpt = { startLine: 1, endLine: 2, text: 'abcd\nx' };
  const first = pageSourceText(excerpt, 0, 4);
  assert.equal(first.text, 'abcd');
  assert.deepEqual(first.nextPosition, {
    line: 1,
    byteOffset: 4,
  });
  const second = pageSourceText(excerpt, first.nextPosition.byteOffset, 4);
  assert.equal(first.text + second.text, excerpt.text);
  assert.equal(second.nextPosition, null);

  const lines = { startLine: 10, endLine: 12, text: 'aa\nbb\ncc' };
  const complete = pageSourceText(lines, 0, 5);
  assert.equal(complete.text, 'aa\n');
  assert.deepEqual(complete.nextPosition, {
    line: 11,
    byteOffset: 0,
  });

  const multibyte = { startLine: 1, endLine: 1, text: '🙂🙂' };
  const emoji = pageSourceText(multibyte, 0, 4);
  assert.equal(emoji.text, '🙂');
  assert.equal(emoji.textBytes, 4);
  assert.equal(emoji.nextPosition.byteOffset, 4);
  assert.equal(pageSourceText(multibyte, 4, 4).text, '🙂');
  assert.throws(() => pageSourceText(multibyte, 1, 4), /splits a UTF-8 character/);
});

test('search stops exactly at its match cap and reports original Unicode indices', () => {
  const lines = ['🙂 İ target', ...Array.from({ length: 99 }, (_, index) => `line ${index} target`)];
  const result = searchSourceText(
    { startLine: 1, endLine: lines.length, text: lines.join('\n') },
    'target'
  );
  assert.equal(result.matches.length, 80);
  assert.equal(result.endLine, 80);
  assert.deepEqual(result.nextPosition, { line: 81, byteOffset: 0 });
  assert.equal(result.limitReason, 'match-count');
  assert.equal(result.matches[0].column, 6);
  assert.match(result.matches[0].text, /target/);
  assert.ok(result.matches.every((match) => match.textBytes <= 512));
  assert.ok(result.matchesBytes <= result.matchesByteLimit);

  const dotted = searchSourceText({ startLine: 7, endLine: 7, text: '🙂 İ' }, 'İ');
  assert.equal(dotted.matches[0].column, 4);
  assert.equal(dotted.nextPosition, null);
});
