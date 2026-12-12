/**
 * Split source text with the same line terminators JavaScript and TypeScript accept.
 * @param {unknown} source
 */
export function splitSourceLines(source) {
  return String(source).split(/\r\n|[\n\r\u2028\u2029]/);
}
