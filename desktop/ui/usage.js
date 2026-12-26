import { icon, el, div, btn, small, muted, space, segment, head, notice, loading } from './elements.js';
const metricLabels = {
  inbox: '消息中心',
  notice_open: '打开项目动态',
  taste: '懂我',
  recommend_open: '打开推荐',
  translate: '翻译 README',
  translate_first: '首段译文',
  preview_cached: '显示缓存快照',
  preview_readme: 'README 可读',
  research: '旧版问项目完成',
  research_dsh: 'DSH 研究',
  research_codex: 'Codex 研究',
  research_grounded: '有据回答',
  research_partial: '部分有据',
  research_insufficient: '证据不足',
  research_retry: '补查',
  research_cancel: '取消研究',
  research_incomplete: '调用失败',
  front: '新开项目',
  background: '后台打开',
  seen: '后台首次查看',
  unseen: '未看即关',
  closed_pending: '解析中关闭',
  switch: '切换页签',
  picked: '搜索后有选择',
  file: '查看文件',
  download: '下载发布文件',
  download_start: '开始下载',
  download_cancel: '取消下载',
  download_error: '下载失败',
  update_check: '检查更新',
  update_download: '下载更新',
  update_download_cancel: '取消更新下载',
  update_download_error: '更新下载失败',
  update_open: '打开更新包',
  clone_start: '克隆开始',
  clone: '克隆完成',
  clone_cancel: '克隆取消',
  clone_error: '克隆失败',
  source_index_hit: '源码索引命中',
  source_index_build: '源码索引构建',
  source_index_fallback: '源码按需读取',
  readme: '阅读 README',
  github: '前往 GitHub',
  gitee: '前往 Gitee',
  search_gitee: 'Gitee 搜索',
  search_all: '跨平台搜索',
  search_more: '加载更多结果',
  verify_candidates: '核验候选',
  verify_partial: '部分核验未完成',
  retry: '重新解析',
  discover: '发现',
  history: '历史',
  trending: '趋势',
  saved: '收藏列表',
  stars: '标星列表',
  saved_search: '收藏内搜索',
  saved_pick: '收藏搜索后打开',
  stars_search: '标星内搜索',
  stars_pick: '标星搜索后打开',
  bookmark: '新增收藏',
  model: '项目解读',
  profile: '基础档案',
  brief_hit: '解读缓存命中',
  repo_error: '抓取失败',
  brief_error: '解读失败',
  search_error: '搜索失败',
  empty: '搜索无结果',
  semantic: '语义搜索',
  keyword: '关键词检索',
};
const purposes = {
  brief: '项目解读',
  intro: '中文简介',
  release: '版本摘要',
  plan: '检索词生成',
  rank: '结果排序',
  translate: 'README 翻译',
  research: '问项目',
};
const groups = { task: '按用途', model: '按模型', day: '按日' };
const number = new Intl.NumberFormat('zh-CN');
const sum = (rows, key) => rows.reduce((acc, r) => acc + (r[key] ?? 0), 0);
// Missing fields are not zero. The provider can return different fields for
// different requests, including on the same day and model.
function figure(rows, key) {
  const known = rows.filter((r) => r[key] != null);
  if (!known.length) return el('span', 'unknown', '—');
  const value = el('span', '', number.format(sum(known, key)));
  if (known.length !== rows.length) {
    const title = `${sum(known, 'n')} / ${sum(rows, 'n')} 次调用有此明细`;
    value.title = title;
    value.append(el('sup', '', '*'));
  }
  return value;
}
function summary(rows) {
  const columns = [
    ['total', '总 Token'],
    ['input', '输入'],
    ['output', '输出'],
    ['n', '调用次数'],
  ];
  const detail = [
    ['hit', '输入缓存命中'],
    ['miss', '未命中'],
    ['reasoning', '推理 Token'],
  ];
  return div(
    'token-summary',
    div(
      'token-kpis',
      columns.map(([key, name]) => div('', muted(name), el('strong', key, figure(rows, key)))),
    ),
    div(
      'token-parts',
      detail.map(([key, name]) => div('', muted(name), figure(rows, key))),
    ),
  );
}
function breakdown(rows, by) {
  const keys = ['n', 'input', 'output', 'total'];
  const labels = {
    task: '用途',
    model: '模型',
    day: '日期',
    n: '调用',
    input: '输入',
    output: '输出',
    total: '总 Token',
  };
  const groups = new Map();
  for (const row of rows) {
    const key = row[by];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const sorted = [...groups];
  if (by !== 'day') sorted.sort((a, b) => sum(b[1], 'total') - sum(a[1], 'total'));
  const total = sum(rows, 'total');
  const body = el('tbody');
  for (const [key, list] of sorted) {
    const label = by === 'task' ? purposes[key] : key;
    const bar = el('i');
    bar.style.width = `${total ? (sum(list, 'total') / total) * 100 : 0}%`;
    const item = el('th', '', label, total > 0 && div('meter', bar));
    item.scope = 'row';
    body.append(el('tr', '', item, ...keys.map((k) => el('td', '', figure(list, k)))));
  }
  return div(
    'token-scroll',
    el(
      'table',
      'token-table',
      el(
        'thead',
        '',
        el(
          'tr',
          '',
          [by, ...keys].map((key) => el('th', '', labels[key])),
        ),
      ),
      body,
    ),
  );
}
function balance(invoke, cfg, settings) {
  const box = div('balance');
  if (!cfg.hasKey)
    return div('balance', muted('未配置模型 API Key'), space(), btn('link', '打开设置', settings));
  if (!cfg.canQueryBalance)
    return div('balance', muted('此接口暂不支持查询余额'), space(), btn('link', '模型设置', settings));
  const message = div('balance-data', muted('DeepSeek 账户余额'));
  message.setAttribute('role', 'status');
  const query = btn('action', '查询余额', async () => {
    query.disabled = true;
    query.textContent = '查询中…';
    try {
      const { accounts, available } = await invoke('account_balance');
      message.replaceChildren(
        el(
          'div',
          'line',
          muted('DeepSeek 账户余额'),
          available
            ? muted(new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }))
            : el('span', 'caution', '余额不可用'),
        ),
        ...accounts.map((a) =>
          div(
            'amount',
            el('strong', '', `${a.currency} ${a.total}`),
            muted(`充值 ${a.paid}`),
            muted(`赠金 ${a.grant}`),
          ),
        ),
      );
      query.title = '刷新余额';
    } catch (e) {
      message.replaceChildren(el('span', 'caution', String(e)));
      query.title = '重新查询';
    } finally {
      query.disabled = false;
      query.textContent = query.title;
      query.setAttribute('aria-label', query.title);
    }
  });
  box.append(message, space(), query);
  return box;
}
export function usagePage(invoke, cfg, settings) {
  let days = 7,
    group = 'task';
  const controls = div('line');
  const panel = div('token-report');
  const page = div(
    'surface usage',
    head('Token 统计', controls),
    balance(invoke, cfg, settings),
    div('usage-pause'),
    panel,
  );
  page.preferences = (next, resetBalance) => {
    if (resetBalance) page.querySelector('.balance').replaceWith(balance(invoke, next, settings));
    page
      .querySelector('.usage-pause')
      .replaceChildren(...(next.metrics ? [] : [notice('本机统计已暂停', btn('link', '设置', settings))]));
  };
  page.preferences(cfg, false);
  let request = 0;
  function render({ events, rows }) {
    const clear = small('Trash2', '清空统计', async () => {
      if (!clear.classList.contains('confirming')) {
        clear.classList.add('confirming');
        clear.title = '确认清空全部统计';
        clear.setAttribute('aria-label', clear.title);
        setTimeout(() => {
          if (!clear.isConnected) return;
          clear.classList.remove('confirming');
          clear.title = '清空统计';
          clear.setAttribute('aria-label', '清空统计');
        }, 5000);
        return;
      }
      clear.disabled = true;
      try {
        await invoke('clear_usage');
        await load();
      } finally {
        if (clear.isConnected) clear.disabled = false;
      }
    }, 'icon usage-clear');
    const entries = Object.entries(events).filter(([k]) => k !== 'tokens');
    const more = el(
      'details',
      'other-usage',
      el('summary', '', icon('ChevronRight', 15), '使用次数与耗时'),
      entries.length
        ? div(
            'usagegrid',
            entries.map(([k, [n, total]]) =>
              div(
                '',
                metricLabels[k] || k,
                muted(`${n} 次${total ? ' · 平均 ' + (total / n / 1000).toFixed(2) + ' 秒' : ''}`),
              ),
            ),
          )
        : muted('暂无记录'),
    );
    const footer = div('usage-footer', more, clear);
    if (!rows.length) {
      panel.replaceChildren(div('no-usage', muted('这段时间没有 Token 记录')), footer);
      return;
    }
    const table = div('token-breakdown');
    function show() {
      table.replaceChildren(
        div(
          'sectionhead',
          el('h3', '', '用量明细'),
          space(),
          segment(groups, group, (k) => {
            group = k;
            show();
          }),
        ),
        breakdown(rows, group),
      );
      if (panel.querySelector('sup')) table.append(muted('* 仅统计有该明细的调用'));
    }
    panel.replaceChildren(summary(rows), table, footer);
    show();
  }
  async function load() {
    const id = ++request;
    controls.replaceChildren(
      segment({ 1: '今天', 7: '7 天', 30: '30 天', 90: '90 天' }, String(days), (k) => {
        days = Number(k);
        load();
      }),
      small('RefreshCw', '刷新用量', load),
    );
    panel.replaceChildren(loading('正在读取用量…'));
    try {
      const report = await invoke('usage', { days });
      if (id === request) render(report);
    } catch (e) {
      if (id === request) panel.replaceChildren(notice(String(e), btn('link', '重试', load)));
    }
  }
  load();
  return page;
}
