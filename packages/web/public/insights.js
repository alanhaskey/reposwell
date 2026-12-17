// 不接收业务对象。只上报固定事件代码和可选耗时，聚合失败不能阻塞操作。
export function createMetrics() {
  let pending = [];
  let timer;
  let enabled = true;
  let sending = Promise.resolve();
  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!pending.length) return sending;
    const events = pending;
    pending = [];
    const post = fetch('/api/v1/track', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events }), keepalive: true, referrerPolicy: 'no-referrer',
    }).catch(() => {});
    sending = Promise.all([sending, post]).then(() => {});
    return sending;
  }
  function track(key, ms) {
    if (!enabled) return;
    const timed = Number.isFinite(ms) && ms >= 0 && ms <= 3_600_000;
    pending.push(timed ? { key, ms: Math.round(ms) } : { key });
    if (pending.length >= 48) return void flush();
    timer ??= setTimeout(flush, 450);
    timer.unref?.();
  }
  function setEnabled(value) {
    enabled = value;
    if (!enabled) pending = [];
  }
  globalThis.addEventListener?.('pagehide', flush);
  document.addEventListener?.('visibilitychange', () => { if (document.hidden) void flush(); });
  return { track, flush, setEnabled };
}
