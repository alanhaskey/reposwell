import { el } from './elements.js';

// Each tab retains its DOM. Only the mounted feed can start a batch; the other
// feeds pick up the preference and any new translations when they resume.
export function createIntros(invoke, settings) {
  const cache = new Map(),
    attempted = new Set();
  let generation = 0,
    working = false;
  const current = () => document.querySelector('#content [data-intro-feed]');
  const enabled = () => settings().autoIntro !== false;
  const key = (r) => JSON.stringify([r.name.toLowerCase(), r.description]);
  const source = (r) => r.description?.trim() || '';
  const chinese = (r) =>
    r.intro?.trim() || cache.get(key(r)) || (/\p{Script=Han}/u.test(source(r)) ? source(r) : '');
  function paint(p) {
    const r = p.introItem,
      original = source(r);
    const value = (enabled() && chinese(r)) || original || '暂无项目简介';
    if (p.textContent !== value) p.textContent = value;
    p.title = original;
  }
  function paragraph(r) {
    const p = el('p', 'intro-text');
    p.introItem = r;
    paint(p);
    return p;
  }
  function bind(root) {
    const lines = [...root.querySelectorAll('.intro-text')];
    if (!lines.length) return;
    root.dataset.introFeed = '';
    root.introLines = lines;
    queueMicrotask(() => {
      if (root.isConnected) resume();
    });
  }
  function resume() {
    const root = current();
    if (!root) return;
    root.introLines.forEach(paint);
    if (enabled() && settings().hasKey && !working) void generate(root);
  }
  async function generate(root) {
    const lines = root.introLines,
      id = generation;
    const unique = new Map();
    for (const p of lines) {
      const r = p.introItem;
      if (source(r) && !chinese(r) && !attempted.has(key(r))) unique.set(r.name.toLowerCase(), r);
    }
    if (!unique.size) return;
    working = true;
    try {
      const entries = [...unique.values()];
      for (let i = 0; i < entries.length; i += 20) {
        if (
          id !== generation ||
          !enabled() ||
          !settings().hasKey ||
          !root.isConnected ||
          root.introLines !== lines
        )
          break;
        const batch = entries.slice(i, i + 20);
        batch.forEach((r) => attempted.add(key(r)));
        const result = await invoke('project_intros', {
          items: batch.map(({ name, description }) => ({ name, description })),
        });
        if (id !== generation) break;
        const byName = new Map(result.items.map((r) => [r.name.toLowerCase(), r.intro?.trim()]));
        for (const r of batch) {
          const intro = byName.get(r.name.toLowerCase());
          if (intro) cache.set(key(r), intro);
        }
        lines.forEach(paint);
      }
    } catch {
      // The original description is already visible. Do not retry on every tab switch.
    } finally {
      working = false;
      while (attempted.size > 1000) {
        const k = attempted.values().next().value;
        attempted.delete(k);
        cache.delete(k);
      }
      if (current()?.introLines !== lines || id !== generation) resume();
    }
  }
  function reset() {
    generation++;
    cache.clear();
    attempted.clear();
  }
  return { paragraph, bind, resume, reset };
}
