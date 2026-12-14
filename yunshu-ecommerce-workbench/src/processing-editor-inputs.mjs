export function parseEditorTimecode(input, fps = 30) {
  const text = String(input).trim();
  if (!Number.isFinite(fps) || fps <= 0) return null;
  if (/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) {
    const seconds = Number(text);
    return Number.isFinite(seconds) ? seconds : null;
  }
  const parts = /^(\d{1,3}):(\d{2}):(\d{2})$/.exec(text);
  if (!parts) return null;
  const [,minutes,seconds,frames] = parts.map(Number);
  if (seconds >= 60 || frames >= fps) return null;
  return minutes * 60 + seconds + frames / fps;
}

// Return commands only while the timeline owns keyboard focus. Inputs and media
// controls keep their native interactions; dialogs never mutate a hidden track.
export function editorShortcutAction(event, context = {}) {
  if (event.defaultPrevented || event.isComposing || event.altKey || context.blocked) return null;
  const key = String(event.key || '').toLowerCase();
  const command = event.metaKey || event.ctrlKey;
  if (command && key === 's') return 'save';
  if (context.editable || context.nativePreview) return null;
  if (event.code === 'Space' && !command && !context.interactive) return 'play';
  if (!command && (key === 'arrowleft' || key === 'arrowright')) return (key === 'arrowleft' ? 'previous' : 'next') + (event.shiftKey ? 'Second' : 'Frame');
  if (command && key === 'b') return 'cut';
  if (command && key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (!command && (key === 'delete' || key === 'backspace')) return 'delete';
  return null;
}
