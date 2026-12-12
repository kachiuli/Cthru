/** @param {string} root */
export const isWindowsRepository = root => /^[A-Za-z]:|^\\\\/.test(root);

/** @param {unknown} value @param {boolean} windows */
export function shellLiteral(value, windows) {
  return "'" + String(value).replaceAll("'", windows ? "''" : "'\\''") + "'";
}

/** @param {unknown} value @param {boolean} windows */
export function quoted(value, windows) {
  const text = String(value);
  if (/^[\w.:/%@+~-]+$/.test(text)) return JSON.stringify(text);
  return shellLiteral(text, windows);
}

/** @param {{cliPath?: string}} viewer @param {boolean} windows */
export function cliCommand(viewer = {}, windows = false) {
  return typeof viewer.cliPath === 'string' && viewer.cliPath
    ? `node ${shellLiteral(viewer.cliPath, windows)}`
    : 'cthru';
}
