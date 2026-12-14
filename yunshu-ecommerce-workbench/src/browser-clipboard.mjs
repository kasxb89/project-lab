function legacyCopy(text, doc) {
  if (!doc?.body || typeof doc.execCommand !== 'function') throw new Error('Clipboard unavailable');
  const focused = doc.activeElement;
  const inputSelection = typeof focused?.selectionStart === 'number'
    ? { start: focused.selectionStart, end: focused.selectionEnd, direction: focused.selectionDirection }
    : null;
  const selection = doc.getSelection?.();
  const ranges = [];
  if (selection) for (let index = 0; index < selection.rangeCount; index++) ranges.push(selection.getRangeAt(index).cloneRange());
  const field = doc.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.tabIndex = -1;
  field.setAttribute('aria-hidden', 'true');
  Object.assign(field.style, { position: 'fixed', top: '0', left: '-9999px', fontSize: '16px', opacity: '0' });
  try {
    doc.body.appendChild(field);
    field.focus({ preventScroll: true });
    field.select();
    field.setSelectionRange(0, text.length);
    if (!doc.execCommand('copy')) throw new Error('Clipboard copy was rejected');
  } finally {
    field.remove();
    try { if (focused?.isConnected !== false) focused?.focus?.({ preventScroll: true }); } catch {}
    try {
      if (selection) {
        selection.removeAllRanges();
        for (const range of ranges) selection.addRange(range);
      }
      if (inputSelection) focused.setSelectionRange(inputSelection.start, inputSelection.end, inputSelection.direction);
    } catch {}
  }
}

// LAN HTTP pages do not expose navigator.clipboard. Keep the legacy copy in the
// click handler's activation, and restore the editor's focus/selection afterward.
export async function copyBrowserText(text, environment = globalThis) {
  if (typeof text !== 'string') throw new TypeError('Clipboard content must be text');
  try {
    const clipboard = environment.navigator?.clipboard;
    if (typeof clipboard?.writeText === 'function') {
      await clipboard.writeText(text);
      return;
    }
  } catch {}
  legacyCopy(text, environment.document);
}
