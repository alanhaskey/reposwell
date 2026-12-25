// Presentation-only OS facts. The value comes from the Rust settings payload,
// never from navigator.platform or the webview user agent. GitHub/Gitee hosting
// labels stay in platform.js.
const names = ['macos', 'windows', 'linux'];
let current = 'macos';

export function setOS(value) {
  current = names.includes(value) ? value : 'macos';
  document.documentElement.dataset.os = current;
  return current;
}
export const os = () => current;
export const isMac = () => current === 'macos';

const MAC_KEYS = { Mod: '⌘', Shift: '⇧', Enter: '↵' };
const OTHER_KEYS = { Mod: 'Ctrl', Shift: 'Shift', Enter: 'Enter' };
const keyLabel = (key, map) => map[key] || key;

// Inline shortcut text: chord('Mod', 'Shift', 'T') -> ⌘⇧T / Ctrl+Shift+T.
export function chord(...keys) {
  const map = isMac() ? MAC_KEYS : OTHER_KEYS;
  return keys.map((key) => keyLabel(key, map)).join(isMac() ? '' : '+');
}

// Keyboard-cap text: keycap('Mod', 'K') -> ⌘ K / Ctrl+K.
export function keycap(...keys) {
  const map = isMac() ? MAC_KEYS : OTHER_KEYS;
  return keys.map((key) => keyLabel(key, map)).join(isMac() ? ' ' : '+');
}

// Pick copy for the current OS. macOS strings stay verbatim. Values are read
// at call time, after setOS(cfg.os).
export function byOS(values) {
  return values[current] ?? values.macos;
}
