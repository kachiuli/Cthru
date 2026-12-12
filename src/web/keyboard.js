// Restore keyboard position after a controller replaces the activated button.
// A new dialog, an explicit target or a later user action takes precedence.
export async function keepKeyboardFocus(event, root, handle) {
  const button = event.target.closest('button');
  const keyboard = button && !event.detail && document.activeElement === button;
  await handle();
  if (!keyboard || (button.isConnected && button.offsetWidth) || !root.isConnected ||
      document.activeElement !== document.body || document.querySelector('dialog[open]')) return;
  const { action } = button.dataset;
  let replacement;
  if (action === 'drill-graph') replacement = root.querySelector('.crumbs [aria-current="location"]');
  if (['select', 'locate', 'inspect-graph', 'select-graph'].includes(action))
    replacement = root.querySelector('.inspector-body h2');
  if (!replacement) {
    const keys = Object.entries(button.dataset);
    if (keys.length) {
      const selector = keys.map(([key, value]) =>
        '[data-' + key.replace(/[A-Z]/g, c => '-' + c.toLowerCase()) + '="' + CSS.escape(value) + '"]').join('');
      replacement = [...root.querySelectorAll('button' + selector)].find(el => !el.disabled && el.offsetWidth);
    }
  }
  const target = replacement?.offsetWidth ? replacement : root.querySelector('.design-name,main h1');
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
