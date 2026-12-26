import { paths } from './icons.js';
function icon(name, size = 17) {
  const n = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.8,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': true,
  }))
    n.setAttribute(k, v);
  n.innerHTML = paths[name] || '';
  if (name === 'LoaderCircle') {
    n.classList.add('spin', 'activity-ring');
    const track = document.createElementNS(n.namespaceURI, 'circle');
    track.setAttribute('cx', '12');
    track.setAttribute('cy', '12');
    track.setAttribute('r', '9');
    track.setAttribute('opacity', '0.18');
    n.prepend(track);
  }
  return n;
}
function el(tag, cls, ...children) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.append(...children.flat(Infinity).filter((v) => v !== false && v != null));
  return n;
}
const div = (cls, ...kids) => el('div', cls, ...kids),
  space = () => div('space'),
  muted = (s) => el('span', 'muted', s);
function btn(cls, label, fn, ...kids) {
  const b = el('button', cls, ...(kids.length ? kids : [label]));
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.onclick = (e) => {
    e.stopPropagation();
    Promise.resolve(fn(e)).catch(toast);
  };
  return b;
}
const small = (name, label, fn, cls = 'icon') => btn(cls, label, fn, icon(name)),
  act = (name, label, fn, cls = 'action') => btn(cls, label, fn, icon(name, 15), label);
function clickable(n, fn) {
  n.tabIndex = 0;
  n.setAttribute('role', 'button');
  n.onclick = fn;
  n.onkeydown = (e) => {
    if (e.target === n && e.key === 'Enter') fn();
  };
  return n;
}
function head(label, ...more) {
  return div('sectionhead', el('h1', '', label), space(), ...more);
}
function segment(opts, key, choose) {
  return div(
    'seg',
    Object.entries(opts).map(([k, v]) => btn(k === key ? 'on' : '', v, () => choose(k))),
  );
}
const box = (ico, name, ...kids) => div('panel', el('h3', '', icon(ico), name), ...kids);
const notice = (message, button) => div('notice', icon('Info', 16), el('span', '', message), button);
const empty = (message, action, ico = 'Compass') =>
  div('empty', icon(ico, 30), el('h3', '', message), action);
function translationActions(label, toggle, dual, pressed) {
  const primary = act('Languages', label, toggle, 'action translation-action');
  if (!dual) return [primary];
  const compare = act('Columns2', '双语对照', dual, 'action translation-action dual-toggle');
  compare.setAttribute('aria-pressed', String(!!pressed));
  return [primary, compare];
}
function loading(label = '正在加载…', inline = false) {
  const spinner = icon('LoaderCircle', inline ? 15 : 26);
  const text = el('span', 'loading-label');
  const n = el('span', inline ? 'loading-animation loading-inline' : 'loading-animation', spinner, text);
  n.setAttribute('role', 'status');
  n.setLabel = (value) => {
    text.textContent = value;
    n.setAttribute('aria-label', value);
    n.title = value;
  };
  n.setLabel(label);
  return n;
}
const busy = (s = '正在加载…') => loading(s);
const fmt = (n) =>
  n == null
    ? '—'
    : new Intl.NumberFormat('en', {
        notation: n >= 1000 ? 'compact' : 'standard',
        maximumFractionDigits: 1,
      }).format(n);
const tints = [
  ['#568ef9', '#3445c9'],
  ['#fbb850', '#eb6f44'],
  ['#9f8aff', '#6753d8'],
  ['#4ed9c5', '#198f80'],
  ['#ff92a5', '#e54b89'],
  ['#8187a3', '#292d46'],
];
function avatar(name) {
  const seed = [...name].reduce((z, c) => (z * 31 + c.charCodeAt(0)) >>> 0, 0);
  const marks = [
    'ScanLine',
    'Layers',
    'CodeXml',
    'Boxes',
    'CircuitBoard',
    'FileText',
    'Database',
    'FolderGit2',
    'Globe',
    'Zap',
    'GitBranch',
    'Telescope',
    'Radar',
  ];
  const glyph = marks[seed % marks.length];
  const a = div('avatar', icon(glyph));
  const [x, y] = tints[(seed >>> 5) % tints.length];
  a.style.setProperty('--a', x);
  a.style.setProperty('--b', y);
  return a;
}
function info(r, starsFirst = false) {
  const lang = r.language;
  const dot = el('i', 'dot');
  dot.style.setProperty(
    '--dot',
    {
      Rust: '#d36f3f',
      Python: '#327ec2',
      TypeScript: '#367ad5',
      JavaScript: '#d7aa21',
      Go: '#1bbac9',
      Swift: '#ed6943',
      Java: '#bc6931',
      'C++': '#ec6092',
    }[lang] || '#8c81dd',
  );
  const language = lang && el('span', '', dot, lang),
    stars = r.stars != null && el('span', '', icon('Star', 14), fmt(r.stars).replace('K', 'k'));
  return div(
    'info',
    ...(starsFirst ? [stars, language] : [language, stars]),
    r.growth != null && el('span', 'rise', icon('TrendingUp', 14), `+${fmt(r.growth)}`),
    r.license && r.license !== 'NOASSERTION' && el('span', '', icon('Scale', 14), r.license),
    r.brief && el('span', '', verdicts[r.brief.verdict]),
  );
}
let toastTimer;
function toast(s) {
  const n = document.querySelector('#toast');
  clearTimeout(toastTimer);
  n.textContent = String(s);
  n.hidden = false;
  toastTimer = setTimeout(() => (n.hidden = true), 3200);
}
// Async clipboard access is missing or refused in some WebKitGTK builds.
// Fall back to a temporary selection so copy buttons never reject unhandled.
async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the selection fallback.
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '0';
    area.style.left = '-9999px';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  } catch {
    return false;
  }
}
const verdicts = { worth: '值得看', watch: '观望', skip: '不建议', insufficient: '证据不足' };

export {
  icon,
  el,
  div,
  space,
  muted,
  btn,
  small,
  act,
  clickable,
  head,
  segment,
  box,
  notice,
  empty,
  loading,
  translationActions,
  busy,
  fmt,
  avatar,
  info,
  toast,
  copyText,
  verdicts,
};
