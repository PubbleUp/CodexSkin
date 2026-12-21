// Shared by the settings recorder and the injected sidebar listener.
export default function shortcutFromEvent(event) {
  const { key, ctrlKey, altKey, shiftKey, metaKey } = event;
  if (!key || event.isComposing || event.keyCode === 229 || event.getModifierState('AltGraph')) return;
  if (/^(Control|Shift|Alt|Meta|OS|AltGraph|CapsLock|NumLock|ScrollLock|Fn|FnLock|Escape|Dead|Process|Unidentified|Compose)$/.test(key)) return;
  const main = key === ' ' ? 'Space' : key === '+' ? 'Plus' : key.length === 1 ? key.toUpperCase() : key;
  return [ctrlKey && 'Ctrl', altKey && 'Alt', shiftKey && 'Shift', metaKey && 'Cmd', main].filter(Boolean).join('+');
}
