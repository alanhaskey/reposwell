import { btn, div, el, icon, muted, space } from './elements.js';
import { repoLabel } from './platform.js';

// No secret or login is copied into settings, the session, or usage metrics.
export function connection(invoke, provider, saved, input, clear) {
  let epoch = 0,
    busy = false;
  const status = el('span', 'connection-state');
  status.setAttribute('role', 'status');
  const control = btn('link', '验证连接', verify);
  const node = div('token-connection', status, control);
  node.dataset.provider = provider;
  control.setAttribute('aria-label', `验证 ${provider === 'github' ? 'GitHub' : 'Gitee'} 连接`);
  const eligible = () => saved && !input.value && !clear.checked;
  function reset() {
    epoch++;
    busy = false;
    control.disabled = !eligible();
    control.textContent = '验证连接';
    status.className = 'connection-state';
    status.textContent = clear.checked
      ? '待清除'
      : input.value
        ? '保存后可验证'
        : saved
          ? '已保存 · 未验证'
          : '未配置';
  }
  async function verify() {
    if (busy || !eligible() || !node.isConnected) return;
    const id = ++epoch;
    busy = control.disabled = true;
    status.className = 'connection-state';
    status.replaceChildren(icon('LoaderCircle', 13), '正在验证…');
    try {
      const { login } = await invoke(provider === 'github' ? 'verify_github' : 'verify_gitee');
      if (id !== epoch || !eligible()) return;
      if (!login?.trim()) throw '未收到账号信息，请重试';
      status.classList.add('positive');
      status.replaceChildren(icon('CircleCheck', 14), `已验证 · @${login}`);
    } catch (error) {
      if (id !== epoch || !eligible()) return;
      status.classList.add('caution');
      status.replaceChildren(icon('CircleAlert', 14), String(error));
    } finally {
      if (id === epoch) {
        busy = false;
        control.disabled = !eligible();
      }
    }
  }
  input.addEventListener('input', reset);
  clear.addEventListener('change', reset);
  reset();
  return {
    node,
    reset,
    suspend: () => {
      if (busy) reset();
    },
  };
}

// A trial connection for the model settings form. It can validate an unsaved
// endpoint/model/key; a blank key reuses the saved key only for the same host.
export function modelConnection(invoke, { endpoint, model, key, reset, saved }) {
  let epoch = 0,
    busy = false;
  const status = el('span', 'connection-state');
  status.setAttribute('role', 'status');
  const control = btn('link', '验证 API Key', verify);
  control.setAttribute('aria-label', '验证模型 API Key');
  const node = div('token-connection model-connection', status, control);
  const snapshot = () => ({
    endpoint: endpoint.value.trim(),
    model: model.value.trim(),
    key: key.value.trim(),
  });
  const sameEndpoint = (a, b) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
  const eligible = () => {
    if (busy || reset.checked) return false;
    const current = snapshot();
    if (!current.endpoint || !current.model) return false;
    if (current.key) return true;
    const previous = saved();
    return !!(previous.hasKey && sameEndpoint(previous.endpoint, current.endpoint));
  };
  function resetState() {
    epoch++;
    busy = false;
    control.disabled = !eligible();
    status.className = 'connection-state';
    const current = snapshot();
    const previous = saved();
    if (reset.checked) status.textContent = '待清除';
    else if (!current.endpoint || !current.model) status.textContent = '填写接口和模型后可验证';
    else if (current.key) status.textContent = '填写后可验证';
    else if (previous.hasKey && sameEndpoint(previous.endpoint, current.endpoint))
      status.textContent = '已保存 Key · 未验证';
    else if (previous.hasKey) status.textContent = '接口已更改，请重新填写 Key';
    else status.textContent = '未配置';
  }
  async function verify() {
    if (busy || !eligible() || !node.isConnected) return;
    const id = ++epoch;
    busy = control.disabled = true;
    status.className = 'connection-state';
    status.replaceChildren(icon('LoaderCircle', 13), '正在验证…');
    try {
      const current = snapshot();
      await invoke('verify_model', {
        endpoint: current.endpoint,
        model: current.model,
        key: current.key || null,
      });
      if (id !== epoch || !node.isConnected) return;
      status.classList.add('positive');
      status.replaceChildren(icon('CircleCheck', 14), '已验证 · 模型可用');
    } catch (error) {
      if (id !== epoch || !node.isConnected) return;
      status.classList.add('caution');
      status.replaceChildren(icon('CircleAlert', 14), String(error));
    } finally {
      if (id === epoch) {
        busy = false;
        control.disabled = !eligible();
      }
    }
  }
  endpoint.addEventListener('input', resetState);
  model.addEventListener('input', resetState);
  key.addEventListener('input', resetState);
  reset.addEventListener('change', resetState);
  resetState();
  return {
    node,
    reset: resetState,
    suspend: () => {
      if (busy) resetState();
    },
  };
}

const required = (checks) => checks.filter((c) => c.required);
const hits = (checks) => checks.filter((c) => !c.negative && c.quote?.trim()).length;
const license = (item) =>
  ['', 'NOASSERTION', 'NONE', 'UNKNOWN'].includes((item.license || '').trim().toUpperCase())
    ? null
    : item.license.trim();
const recent = 90 * 86400000;
function activity(item) {
  if (item.archived === true) return 'archived';
  const ts = Date.parse(item.pushed);
  if (!Number.isFinite(ts)) return 'unknown';
  return Date.now() - ts <= recent ? 'recent' : 'older';
}
const periods = { recent: '90 天内推送', older: '90 天前推送', archived: '已归档', unknown: '推送时间未知' };
function picker(label, options, value, change) {
  const select = el('select');
  select.setAttribute('aria-label', label);
  for (const [k, v] of options) select.append(new Option(v, k));
  select.value = value;
  select.onchange = () => change(select.value);
  return select;
}
function requirements(constraints) {
  const { required = [], preferred = [] } = constraints || {};
  if (!required.length && !preferred.length) return null;
  return div(
    'requirements',
    ...[
      ['必需', required],
      ['偏好', preferred],
    ]
      .filter(([, labels]) => labels.length)
      .map(([label, values]) => div('', muted(label), el('span', '', values.join(' · ')))),
  );
}
function score(item) {
  if (!item || item.error) return -1;
  if (!item.readme) return 0;
  const checks = required(item.checks || []);
  return checks.length ? hits(checks) / checks.length : 0;
}
// This state belongs only to its search trail entry, independent of editable drafts.
export function candidateReview(entry, invoke, changed) {
  const { items, constraints } = entry.data;
  const namesForBatch = () =>
    items
      .slice(0, 8)
      .map((r) => r.name)
      .filter((name, i, all) => all.findIndex((n) => n.toLowerCase() === name.toLowerCase()) === i);
  let checked = null,
    busy = false,
    error = '',
    original = false,
    licenseKey = '',
    period = '';
  const expanded = new Set();
  const needs = requirements(constraints);
  async function run() {
    if (busy || checked) return;
    const names = namesForBatch();
    busy = true;
    error = '';
    changed();
    try {
      const result = await invoke('verify_candidates', {
        names,
        query: entry.q,
        constraints: constraints || { required: [], preferred: [] },
      });
      const batch = new Map(result.items.filter((r) => names.includes(r.name)).map((r) => [r.name, r]));
      for (const name of names) if (!batch.has(name)) batch.set(name, { name, error: '未收到核验结果' });
      checked = batch;
    } catch (e) {
      error = String(e);
    } finally {
      busy = false;
      changed();
    }
  }
  function reset() {
    licenseKey = period = '';
    original = true;
    changed();
  }
  function results() {
    if (!checked) return items;
    const list = items.filter((r) => {
      const item = checked.get(r.name);
      if (!licenseKey && !period) return true;
      if (!item || item.error) return false;
      return (!licenseKey || (license(item) ?? '?') === licenseKey) && (!period || activity(item) === period);
    });
    if (!original) list.sort((a, b) => score(checked.get(b.name)) - score(checked.get(a.name)));
    return list;
  }
  function tools() {
    const root = div('candidate-tools', needs);
    if (!checked) {
      const button = btn(
        'link verify-candidates',
        error ? '重试核验' : '核验候选',
        run,
        icon(busy ? 'LoaderCircle' : 'ScanSearch', 14),
        busy ? '正在核验…' : error ? '重试核验' : '核验候选',
      );
      button.disabled = busy;
      root.append(div('review-bar', button, space(), muted(`前 ${namesForBatch().length} 项 · 不调用模型`)));
      if (error) root.append(el('p', 'caution', error));
      return root;
    }
    const good = [...checked.values()].filter((v) => !v.error);
    const licenses = [...new Set(good.map(license))].sort((a, b) => (a ?? '~').localeCompare(b ?? '~'));
    const order = btn(
      'link review-order',
      original ? '按必需项线索排序' : '还原全部',
      () => {
        if (original) {
          original = false;
          changed();
        } else reset();
      },
      original ? '线索优先' : '还原全部',
    );
    const unverified = items.length - checked.size;
    const incomplete = checked.size - good.filter((v) => v.readme).length;
    root.append(
      div(
        'review-bar',
        el('span', 'review-tally', `核验 ${checked.size} 项`),
        incomplete > 0 && el('span', 'caution', `不完整 ${incomplete}`),
        unverified > 0 && el('span', 'muted', `未核验 ${unverified}`),
        space(),
        order,
      ),
    );
    if (good.length)
      root.append(
        div(
          'review-filters',
          picker(
            '许可证',
            [['', '全部许可证'], ...licenses.map((v) => [v ?? '?', v ?? '许可未知'])],
            licenseKey,
            (v) => {
              licenseKey = v;
              original = false;
              changed();
            },
          ),
          picker('活跃度', [['', '全部活跃度'], ...Object.entries(periods)], period, (v) => {
            period = v;
            original = false;
            changed();
          }),
        ),
      );
    if (!good.length)
      root.append(
        btn('link', '重试核验', () => {
          checked = null;
          return run();
        }),
      );
    return root;
  }
  function detail(r) {
    if (!checked) return null;
    const item = checked.get(r.name);
    if (!item) return div('review-skip', '未核验 · 本批仅核验前 8 项');
    if (item.error) return div('review-skip caution', '读取失败 · ' + item.error);
    const checks = item.checks || [],
      must = required(checks);
    const title = !item.readme
      ? '未读取到 README'
      : must.length
        ? `必需项线索 ${hits(must)}/${must.length}`
        : checks.length
          ? `原文线索 ${hits(checks)}/${checks.length}`
          : '已读取 README';
    const state = activity(item);
    const info = el(
      'details',
      'evidence',
      el(
        'summary',
        '',
        icon('ChevronRight', 13),
        el('span', '', title),
        checks.some((c) => c.negative) && el('span', 'caution', '含否定'),
        item.mirrorOf && el('span', 'mirror', '可能镜像'),
      ),
      item.mirrorOf && div('mirror-ref', '可能镜像 · 关联仓库：' + repoLabel(item.mirrorOf)),
      div(
        'source-facts',
        `最近推送：${Number.isFinite(Date.parse(item.pushed)) ? new Date(item.pushed).toLocaleDateString('zh-CN') : '未知'} · ${item.archived == null ? '归档状态未知' : item.archived ? '已归档' : '未归档'}`,
      ),
      !item.readme &&
        el('p', 'caution', item.readmeError ? `未读取到 README：${item.readmeError}` : '未读取到 README'),
      item.readme &&
        checks.map((c) =>
          div(
            'evidence-line',
            div('', muted(c.required ? '必需' : '偏好'), el('strong', '', c.label)),
            c.negative && el('span', 'caution', '原文含否定表述，需核对'),
            c.quote?.trim() ? el('blockquote', '', c.quote) : el('span', 'no-quote', '未找到依据'),
          ),
        ),
      r.quote && div('evidence-line', muted('搜索原文'), el('blockquote', '', r.quote)),
    );
    info.open = expanded.has(r.name);
    info.ontoggle = () => {
      if (!info.isConnected) return;
      if (info.open) expanded.add(r.name);
      else expanded.delete(r.name);
    };
    return div(
      'review-detail',
      div('review-meta', el('span', '', license(item) || '许可未知'), el('span', '', periods[state])),
      info,
    );
  }
  return { results, tools, detail, reset, ranked: () => !checked || original };
}
