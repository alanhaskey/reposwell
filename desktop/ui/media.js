import { btn, el, div, icon, small, space } from './elements.js';

// One viewport observer and one bounded queue for the entire workspace. Detached
// trees (including the PDF renderer) never register. URLs are revoked on decode.
let running = 0;
const queue = new Map();
const pending = new Map();
const blobs = new Map();
let bytes = 0;
const budget = 128 * 1024 * 1024;
export async function cachedMedia(name, url, fetch) {
  const key = JSON.stringify([name.toLowerCase(), url]);
  if (blobs.has(key)) {
    const hit = blobs.get(key);
    blobs.delete(key);
    blobs.set(key, hit);
    return hit;
  }
  if (pending.has(key)) return pending.get(key);
  const job = fetch()
    .then((blob) => {
      while (blobs.size && (bytes + blob.size > budget || blobs.size >= 64)) {
        const first = blobs.keys().next().value;
        bytes -= blobs.get(first).size;
        blobs.delete(first);
      }
      if (blob.size <= budget) {
        bytes += blob.size;
        blobs.set(key, blob);
      }
      return blob;
    })
    .finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}
function visible(host) {
  if (
    !host.isConnected ||
    document.hidden ||
    !host.closest('#content') ||
    document.querySelector('dialog[open]')
  )
    return false;
  const frame = document.querySelector('#scroll').getBoundingClientRect();
  const rect = host.getBoundingClientRect();
  return (
    rect.height > 0 &&
    rect.width > 0 &&
    rect.bottom > frame.top &&
    rect.top < frame.bottom &&
    rect.right > frame.left &&
    rect.left < frame.right
  );
}
function pump() {
  for (const [host, manual] of queue) {
    if (running >= 3) return;
    queue.delete(host);
    if (!host.isConnected || (!manual && (!host.inViewport || !visible(host)))) continue;
    running++;
    host.start().finally(() => {
      running--;
      pump();
    });
  }
}
function enqueue(host, manual) {
  if (host.loading || host.loaded) return;
  queue.set(host, manual);
  pump();
}
let viewer;
const observer = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting, intersectionRatio } of entries) {
      if (!target.observed) continue;
      target.inViewport = isIntersecting && intersectionRatio > 0;
      if (target.inViewport) enqueue(target, false);
      else if (!queue.get(target)) queue.delete(target);
    }
  },
  { threshold: [0, 0.001] },
);
const observed = new Set();
let enabled = true;
export function syncMedia(auto = enabled) {
  enabled = auto;
  observer.disconnect();
  for (const host of observed) {
    host.observed = host.inViewport = false;
    queue.delete(host);
  }
  observed.clear();
  if (document.hidden || viewer?.open) return;
  const selector = enabled
    ? '#content .read .markdown .media-host, #content .file-media .media-host'
    : '#content .file-media .media-host';
  for (const host of document.querySelectorAll(selector)) {
    if (!host.start || host.loaded || host.failed || (host.manualOnly && !host.closest('.file-media')))
      continue;
    host.observed = true;
    observed.add(host);
    observer.observe(host);
  }
}
document.addEventListener('visibilitychange', () => syncMedia());
function inspect(node, host, label) {
  if (viewer?.open || !host.isConnected) return;
  const image = node.tagName === 'IMG';
  const scroll = document.querySelector('#scroll'),
    y = scroll.scrollTop;
  const stage = div('viewer-stage');
  const level = el('span', 'zoom-level');
  let zoom = 1;
  function scale(factor) {
    zoom = Math.max(0.25, Math.min(8, factor));
    const fit = Math.min(stage.clientWidth / node.naturalWidth, stage.clientHeight / node.naturalHeight, 1);
    node.style.width = `${Math.max(1, node.naturalWidth * fit * zoom)}px`;
    level.textContent = `${Math.round(zoom * 100)}%`;
  }
  const close = small('X', '关闭预览', () => viewer.close());
  const bar = div(
    'viewer-bar',
    el('b', '', label),
    space(),
    image && [
      btn('icon', '缩小', () => scale(zoom / 1.3), '−'),
      level,
      small('Plus', '放大', () => scale(zoom * 1.3)),
      btn('link', '适应窗口', () => scale(1)),
    ],
    close,
  );
  viewer = el('dialog', 'media-viewer', bar, stage);
  const dialog = viewer;
  dialog.setAttribute('aria-label', label);
  const w = host.offsetWidth,
    h = host.offsetHeight;
  host.style.width = w + 'px';
  host.style.height = h + 'px';
  if (!image) node.pause();
  stage.append(node);
  document.body.append(dialog);
  dialog.showModal();
  syncMedia();
  const resize = () => {
    if (image) scale(zoom);
  };
  if (image) {
    scale(1);
    window.addEventListener('resize', resize);
    node.ondblclick = () => scale(zoom === 1 ? 2 : 1);
  }
  dialog.onkeydown = (e) => {
    e.stopPropagation();
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'w') {
      e.preventDefault();
      dialog.close();
    }
    if (!image) return;
    if (['+', '=', '-', '0'].includes(e.key)) {
      e.preventDefault();
      scale(e.key === '0' ? 1 : e.key === '-' ? zoom / 1.3 : zoom * 1.3);
    }
  };
  dialog.onclick = (e) => {
    if (e.target === dialog || e.target === stage) dialog.close();
  };
  dialog.onclose = () => {
    window.removeEventListener('resize', resize);
    if (!image) node.pause();
    node.style.width = '';
    node.ondblclick = null;
    host.style.width = host.style.height = '';
    host.prepend(node);
    dialog.remove();
    if (viewer === dialog) viewer = null;
    if (host.isConnected) scroll.scrollTop = y;
    syncMedia();
  };
}
export function closeViewer() {
  if (!viewer?.open) return false;
  viewer.close();
  return true;
}
export function mediaPreview(url, alt, load, fallback) {
  const label = alt || url.split('/').pop();
  const host = el('span', 'media-host');
  host.sourceUrl = url;
  host.manualOnly = /\.(mp3|m4a|wav|ogg|flac)$/i.test(url);
  const button = btn(
    'md-image',
    `预览：${label}`,
    () => enqueue(host, true),
    icon('Eye', 15),
    label,
    icon('ArrowDownToLine', 14),
  );
  host.append(button);
  function fail(message) {
    host.failed = true;
    host.loaded = false;
    host.replaceChildren(el('span', 'media-error', message), button);
    if (fallback)
      host.append(btn('link media-fallback', '在原站查看', fallback, '在原站查看', icon('ArrowUpRight', 13)));
  }
  host.start = async () => {
    if (host.loading || host.loaded) return;
    host.loading = true;
    host.failed = false;
    host.replaceChildren(el('span', 'media-state', icon('LoaderCircle', 15), '正在加载…'));
    try {
      const blob = await load(url);
      if (!host.isConnected) return;
      const kind = blob.type.split('/')[0];
      const image = kind === 'image';
      const node = el(image ? 'img' : kind, 'preview-media');
      const object = URL.createObjectURL(blob);
      const release = () => {
        URL.revokeObjectURL(object);
        clearTimeout(timer);
      };
      const timer = setTimeout(release, 60000);
      node.onerror = () => {
        release();
        fail('系统不支持该媒体编码');
      };
      node.setAttribute('aria-label', label);
      if (image) {
        node.alt = label;
        node.onload = release;
        node.onclick = (e) => {
          e.stopPropagation();
          if (host.contains(node)) inspect(node, host, label);
        };
      } else {
        node.controls = true;
        node.playsInline = true;
        node.preload = 'auto';
        node.autoplay = false;
        node.onloadeddata = release;
      }
      host.loaded = true;
      host.replaceChildren(node);
      if (kind !== 'audio')
        host.append(
          small(
            'ArrowUpRight',
            image ? '放大图片' : '单独查看视频',
            () => inspect(node, host, label),
            'media-expand',
          ),
        );
      node.src = object;
    } catch (e) {
      fail(String(e));
    } finally {
      host.loading = false;
      if (!host.loaded && !host.failed) {
        host.replaceChildren(button);
        if (host.observed && host.inViewport) enqueue(host, false);
      }
    }
  };
  return host;
}
