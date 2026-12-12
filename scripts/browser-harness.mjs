import { access } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

export async function findChrome() {
  const candidates = process.env.CHROME_PATH ? [process.env.CHROME_PATH] : [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ];
  for (const path of candidates) {
    try { await access(path); return path; } catch { /* Try the next installation. */ }
  }
}

export async function requireChrome() {
  const path = await findChrome();
  if (!path) throw new Error('Chrome is required. Set CHROME_PATH or run npm run check -- --allow-no-browser for an explicit skip.');
  return path;
}

export async function waitFor(check, label) {
  let last;
  for (let attempt = 0; attempt < 250; attempt++) {
    try { const result = await check(); if (result) return result; } catch (error) { last = error; }
    await pause(100);
  }
  throw new Error('Timed out waiting for ' + label + (last ? '. ' + last.message : ''));
}

// A DOM click succeeds even if another control covers the intended target.
export function pointerClick(send, evaluate) {
  return async selector => {
    const point = await evaluate(`(async () => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      await new Promise(requestAnimationFrame);
      const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return el.contains(hit) ? { x, y } : { blocker: hit?.outerHTML.slice(0, 150) ?? 'off screen' };
    })()`);
    if (!point || point.blocker) throw new Error(selector + ' is blocked by ' + (point?.blocker ?? 'a missing control'));
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
  };
}
