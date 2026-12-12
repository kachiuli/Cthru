import { splitSourceLines } from '../source-lines.js';

/** @typedef {import('./source-navigation.types.js').SourceExcerpt} SourceExcerpt */
/** @typedef {import('./source-navigation.types.js').SourcePosition} SourcePosition */
/** @typedef {import('./source-navigation.types.js').SourceSearchLimitReason} SourceSearchLimitReason */
/** @typedef {import('./source-navigation.types.js').SourceSearchMatch} SourceSearchMatch */
/** @typedef {import('./source-navigation.types.js').SourceSearchResult} SourceSearchResult */
/** @typedef {import('./source-navigation.types.js').SourceTextPage} SourceTextPage */

export const SOURCE_TEXT_BYTE_LIMIT = 32 * 1024;
export const SEARCH_MATCH_LIMIT = 80;
export const SEARCH_MATCH_TEXT_BYTE_LIMIT = 512;
export const SEARCH_MATCHES_BYTE_LIMIT = 48 * 1024;

const encoder = new TextEncoder();
// These are arbitrary source chunks. A leading U+FEFF can be part of the text.
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/** @param {Uint8Array} bytes */
function base64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** @param {Readonly<Record<string, unknown>>} value */
export function encodeCursor(value) {
  return base64Url(encoder.encode(JSON.stringify({ version: 1, ...value })));
}

/** @param {Uint8Array} buffer @param {number} start @param {number} maximumBytes */
function bytePrefix(buffer, start, maximumBytes) {
  let end = Math.min(buffer.length, start + maximumBytes);
  while (end > start && end < buffer.length && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return buffer.subarray(start, end);
}

/**
 * Page one normalized source range. Complete lines are kept together whenever
 * possible; a byte offset is used only when one line cannot fit by itself.
 * @param {SourceExcerpt} excerpt
 * @param {number} [startByte]
 * @param {number} [maximumBytes]
 * @returns {SourceTextPage}
 */
export function pageSourceText(
  excerpt,
  startByte = 0,
  maximumBytes = SOURCE_TEXT_BYTE_LIMIT
) {
  if (!Number.isSafeInteger(startByte) || startByte < 0)
    throw new Error('Source byte offset must be a non-negative integer.');
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 4)
    throw new Error('Source byte limit must be at least four bytes.');

  const lines = splitSourceLines(excerpt.text);
  /** @type {string[]} */
  const parts = [];
  let used = 0;
  let index = 0;
  let offset = startByte;
  let endLine = excerpt.startLine;
  let endByte = startByte;
  let endLineComplete = false;
  /** @type {SourcePosition | null} */
  let nextPosition = null;

  while (index < lines.length) {
    const lineNumber = excerpt.startLine + index;
    const line = encoder.encode(lines[index]);
    if (offset > line.length)
      throw new Error(`Source byte offset exceeds line ${lineNumber}.`);
    if (offset < line.length && offset > 0 && (line[offset] & 0xc0) === 0x80)
      throw new Error(`Source byte offset splits a UTF-8 character on line ${lineNumber}.`);
    const remaining = maximumBytes - used;
    const hasFollowingLine = index + 1 < lines.length;
    const lineBytes = line.length - offset;
    const separatorBytes = hasFollowingLine ? 1 : 0;

    if (lineBytes + separatorBytes <= remaining) {
      parts.push(decoder.decode(line.subarray(offset)));
      used += lineBytes;
      endLine = lineNumber;
      endByte = line.length;
      endLineComplete = true;
      if (hasFollowingLine) {
        parts.push('\n');
        used += 1;
      }
      index += 1;
      offset = 0;
      continue;
    }

    if (parts.length > 0) {
      nextPosition = { line: lineNumber, byteOffset: offset };
      break;
    }

    // The line itself fits but its separator does not. Return the complete line;
    // the cursor resumes at end-of-line so the next page emits that separator.
    if (lineBytes <= remaining) {
      parts.push(decoder.decode(line.subarray(offset)));
      used += lineBytes;
      endLine = lineNumber;
      endByte = line.length;
      endLineComplete = true;
      nextPosition = hasFollowingLine
        ? { line: lineNumber, byteOffset: line.length }
        : null;
      break;
    }

    const chunk = bytePrefix(line, offset, remaining);
    if (chunk.length === 0)
      throw new Error(`Source byte limit cannot advance through line ${lineNumber}.`);
    parts.push(decoder.decode(chunk));
    used += chunk.length;
    endLine = lineNumber;
    endByte = offset + chunk.length;
    endLineComplete = endByte === line.length;
    nextPosition = endLineComplete
      ? hasFollowingLine
        ? { line: lineNumber, byteOffset: line.length }
        : null
      : { line: lineNumber, byteOffset: endByte };
    break;
  }

  return {
    startLine: excerpt.startLine,
    startByte,
    endLine,
    endByte,
    endLineComplete,
    requestedEndLine: excerpt.endLine,
    text: parts.join(''),
    textBytes: used,
    textByteLimit: maximumBytes,
    byteTruncated: nextPosition !== null,
    nextPosition,
  };
}

/**
 * @param {string} line
 * @param {number} index
 * @param {number} literalLength
 * @returns {Omit<SourceSearchMatch, 'line' | 'column'>}
 */
function matchSnippet(line, index, literalLength) {
  const buffer = encoder.encode(line);
  const matchStart = encoder.encode(line.slice(0, index)).byteLength;
  const matchEnd = matchStart + encoder.encode(line.slice(index, index + literalLength)).byteLength;
  const matchBytes = matchEnd - matchStart;
  let start = matchStart;
  let end = Math.min(buffer.length, matchEnd);
  if (matchBytes < SEARCH_MATCH_TEXT_BYTE_LIMIT) {
    const surrounding = SEARCH_MATCH_TEXT_BYTE_LIMIT - matchBytes;
    const before = Math.min(matchStart, Math.floor(surrounding / 2));
    const after = Math.min(buffer.length - matchEnd, surrounding - before);
    start = matchStart - Math.min(matchStart, surrounding - after);
    end = matchEnd + after;
  } else {
    end = Math.min(buffer.length, matchStart + SEARCH_MATCH_TEXT_BYTE_LIMIT);
  }
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start += 1;
  while (end > start && end < buffer.length && (buffer[end] & 0xc0) === 0x80) end -= 1;
  const text = decoder.decode(buffer.subarray(start, end));
  const textStartColumn = decoder.decode(buffer.subarray(0, start)).length + 1;
  return {
    text,
    textBytes: end - start,
    textStartColumn,
    textEndColumn: textStartColumn + Math.max(0, text.length - 1),
    textTruncated: start > 0 || end < buffer.length,
  };
}

/** @param {string} value */
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Return at most one bounded result per matching line and exact inspected coverage.
 * @param {SourceExcerpt} excerpt
 * @param {string} literal
 * @returns {SourceSearchResult}
 */
export function searchSourceText(excerpt, literal) {
  if (typeof literal !== 'string' || literal.length === 0)
    throw new Error('Search literal must not be empty.');
  if (encoder.encode(literal).byteLength > 4 * 1024)
    throw new Error('Search literal must be at most 4 KiB.');

  const pattern = new RegExp(escapeRegExp(literal), 'iu');
  const lines = splitSourceLines(excerpt.text);
  /** @type {SourceSearchMatch[]} */
  const matches = [];
  let matchesBytes = 2;
  let inspectedEndLine = excerpt.startLine - 1;
  /** @type {SourcePosition | null} */
  let nextPosition = null;
  /** @type {SourceSearchLimitReason | null} */
  let limitReason = null;

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = excerpt.startLine + index;
    if (matches.length >= SEARCH_MATCH_LIMIT) {
      nextPosition = { line: lineNumber, byteOffset: 0 };
      limitReason = 'match-count';
      break;
    }
    const line = lines[index];
    const found = pattern.exec(line);
    if (found) {
      const columnIndex = found.index;
      const match = {
        line: lineNumber,
        column: columnIndex + 1,
        ...matchSnippet(line, columnIndex, found[0].length),
      };
      const size = encoder.encode(JSON.stringify(match)).byteLength + (matches.length ? 1 : 0);
      if (matchesBytes + size > SEARCH_MATCHES_BYTE_LIMIT) {
        nextPosition = { line: lineNumber, byteOffset: 0 };
        limitReason = 'match-bytes';
        break;
      }
      matches.push(match);
      matchesBytes += size;
    }
    inspectedEndLine = lineNumber;
  }

  return {
    startLine: excerpt.startLine,
    endLine: inspectedEndLine,
    requestedEndLine: excerpt.endLine,
    matches,
    matched: matches.length,
    matchLimit: SEARCH_MATCH_LIMIT,
    matchesBytes,
    matchesByteLimit: SEARCH_MATCHES_BYTE_LIMIT,
    matchesTruncated: nextPosition !== null,
    limitReason,
    nextPosition,
  };
}
