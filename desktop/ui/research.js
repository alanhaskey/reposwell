import { act, btn, div, el, icon, muted, small, space, toast } from './elements.js';
import { fileUrl, platform, repoLabel, slug } from './platform.js';
import { renderMarkdown } from './markdown.js';
import { chord, isMac } from './os.js';

// A file preview and the matching repository share a conversation, never a
// selection from a different document. Only Rust can save an explicitly selected turn.
export function createResearch({ invoke, nextId, active, settings, configure, external, resize, save, taskCenter }) {
  const panel = document.querySelector('#research');
  const threads = new Map();
  const jobs = new Map();
  taskCenter.register('research', () =>
    [...jobs.values()].flatMap((thread) => {
      const job = thread.job;
      if (!job) return [];
      return [
        {
          id: `research:${job.id}`,
          title: '问项目',
          detail: repoLabel(job.request.name),
          icon: 'ScanSearch',
          state: 'running',
          message: job.message,
          progress: null,
          actions: [{ action: 'cancel', label: '停止研究', run: () => cancel(thread) }],
        },
      ];
    }),
  );
  const context = (t) => {
    const r = t?.kind === 'repo' ? t.data : t?.fileRepo;
    if (!r?.branch) return null;
    const { name, branch, revision = null } = r;
    const path = t.filePath || (t.pane === 'readme' ? t.language || r.readmePath || 'README.md' : null);
    return { name, branch, revision, path, key: JSON.stringify([name.toLowerCase(), branch, revision]) };
  };
  const engineReady = () => settings().hasKey || settings().researchEngine === 'codex';
  const stored = new Map();
  let saveWarning = false;
  function restoreThread(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.turns)) return null;
    const turns = [];
    for (const row of data.turns.slice(-24)) {
      if (!row || typeof row.question !== 'string' || typeof row.answer !== 'string') continue;
      turns.push({
        question: row.question,
        answer: row.answer,
        status: typeof row.status === 'string' ? row.status : 'grounded',
        revision: typeof row.revision === 'string' ? row.revision : '',
        files: Array.isArray(row.files) ? row.files.filter((value) => typeof value === 'string') : [],
        citations: Array.isArray(row.citations) ? row.citations : [],
        name: typeof row.name === 'string' ? row.name : '',
        ...(typeof row.engine === 'string' ? { engine: row.engine } : {}),
        ...(row.sourcesOpen === true ? { sourcesOpen: true } : {}),
      });
    }
    return {
      turns,
      dshSession: typeof data.dshSession === 'string' ? data.dshSession : null,
      codexSession: typeof data.codexSession === 'string' ? data.codexSession : null,
      wide: data.wide === true,
    };
  }
  function threadData(thread) {
    return {
      v: 1,
      turns: thread.turns.map((turn) => ({
        question: turn.question,
        answer: turn.answer,
        status: turn.status,
        revision: turn.revision,
        files: turn.files,
        citations: turn.citations,
        name: turn.name,
        ...(turn.engine ? { engine: turn.engine } : {}),
        ...(turn.sourcesOpen ? { sourcesOpen: true } : {}),
      })),
      dshSession: thread.dshSession || null,
      codexSession: thread.codexSession || null,
      wide: !!thread.wide,
    };
  }
  function rememberThread(thread) {
    if (!thread.key) return;
    const data = threadData(thread);
    stored.set(thread.key, data);
    thread.writes = (thread.writes || Promise.resolve())
      .then(() => invoke('save_research_thread', { key: thread.key, data }))
      .catch(() => {
        if (!saveWarning) {
          saveWarning = true;
          toast('无法保存问项目对话');
        }
      });
  }
  function forgetThread(thread) {
    if (!thread.key) return;
    stored.delete(thread.key);
    thread.writes = (thread.writes || Promise.resolve())
      .then(() => invoke('delete_research_thread', { key: thread.key }))
      .catch(() => toast('无法删除本机对话'));
  }
  let current, doc;
  let confirmed = false,
    mutating = false;
  const dialog = document.querySelector('#dialog');
  function confirmSample(clear) {
    if (dialog.open) return false;
    return new Promise((resolve) => {
      const cancel = btn('action', '取消', () => dialog.close());
      const accept = btn('primary', clear ? '确认清空' : '保存本轮', () => dialog.close('confirm'));
      dialog.returnValue = '';
      dialog.setAttribute('aria-describedby', 'sample-message');
      dialog.className = 'discard sample-confirm';
      const title = clear ? '清空本机问答样本？' : '保存本轮问答用于改进？';
      dialog.setAttribute('aria-label', title);
      dialog.replaceChildren(
        el('h3', '', title),
        el(
          'p',
          '',
          clear
            ? '将删除本机保存的所有问答样本，无法撤销。当前对话不受影响。'
            : '仅将本轮问题与回答保留在本机 14 天，不上传。其他问答不会自动保存。',
        ),
        div('actions', cancel, accept),
      );
      dialog.querySelector('p').id = 'sample-message';
      dialog.addEventListener(
        'close',
        () => {
          dialog.removeAttribute('aria-label');
          dialog.removeAttribute('aria-describedby');
          resolve(dialog.returnValue === 'confirm');
        },
        { once: true },
      );
      dialog.showModal();
      cancel.focus();
    });
  }
  function refreshSamples() {
    if (!settings().metrics) confirmed = false;
    for (const thread of threads.values())
      for (const turn of thread.turns) {
        const b = turn.control;
        if (!b) continue;
        // Pausing statistics discards the backend's pending handles. A previously
        // saved sample can still be removed, but its handle cannot be reused.
        if (!settings().metrics) turn.expired = true;
        const paused = !settings().metrics && !turn.saved;
        b.hidden = !!turn.expired && !turn.saved && !paused;
        const title = turn.saved
          ? '撤销本机样本保存'
          : paused
            ? '统计已暂停，无法保存样本'
            : '保存本轮问答到本机，用于改进';
        b.title = title;
        b.setAttribute('aria-label', title);
        b.setAttribute('aria-pressed', String(!!turn.saved));
        b.disabled = paused || mutating;
        b.replaceChildren(icon(turn.busy ? 'LoaderCircle' : 'Flag', 15));
      }
  }
  // Serialise writes across tabs. Mutations carry a backend-issued opaque ID only.
  async function changeSample(turn) {
    if (mutating || (!turn.saved && (turn.expired || !settings().metrics))) return;
    if (!turn.saved && !confirmed && !(await confirmSample(false))) return;
    if (mutating || (!turn.saved && (turn.expired || !settings().metrics)) || !turn.control.isConnected)
      return;
    mutating = turn.busy = true;
    refreshSamples();
    try {
      await invoke(turn.saved ? 'remove_research_sample' : 'save_research_sample', {
        sampleId: turn.sampleId,
      });
      turn.saved = !turn.saved;
      if (turn.saved) confirmed = true;
      toast(turn.saved ? '已保存本机样本' : '已撤销保存');
    } catch (error) {
      if (!turn.saved && String(error).includes('已失效')) turn.expired = true;
      throw error;
    } finally {
      mutating = turn.busy = false;
      refreshSamples();
    }
  }
  function sampleControl(turn) {
    if (typeof turn.sampleId !== 'string' || !turn.sampleId.trim()) return null;
    turn.control ??= small(
      'Flag',
      '保存本轮问答到本机，用于改进',
      () => changeSample(turn),
      'icon sample-toggle',
    );
    return turn.control;
  }
  function clearButton() {
    const b = small('Trash2', '清空问答样本', async () => {
      if (mutating) return toast('正在更新样本，请稍后再试');
      if (!(await confirmSample(true)) || mutating) return;
      b.disabled = mutating = true;
      refreshSamples();
      try {
        await invoke('clear_research_samples');
        for (const thread of threads.values()) for (const turn of thread.turns) turn.saved = false;
        confirmed = false;
        toast('已清空本机问答样本');
      } finally {
        b.disabled = mutating = false;
        refreshSamples();
      }
    }, 'icon clear-samples');
    return b;
  }
  function information() {
    const trigger = el('summary', '', icon('Info', 15));
    trigger.title = '发送范围与用量';
    trigger.setAttribute('aria-label', trigger.title);
    const info = el(
      'details',
      'menu ask-info',
      trigger,
      div(
        'popup',
        el('b', '', trigger.title),
        el('p', '', '提问时，问题、近期对话、选区和必要的公开源码片段会发送给当前研究引擎（内建模型、本机 DSH 或 Codex）。'),
        el('p', '', '内建模式可能多次调用模型，消耗 Token，可在「Token 统计」查看；DSH 和 Codex 的用量不计入本应用的 Token 统计，Codex 使用本机 CLI 的登录与默认模型。'),
        el('p', '', '问项目对话会保留在本机，关闭项目页签或重启后仍可继续，直到你点「清空对话」或「清空问项目对话」。'),
        el('p', '', '仅手动标记的问答会作为改进样本保留在本机 14 天，不上传。可在设置中清空。'),
      ),
    );
    info.onkeydown = (e) => {
      if (info.open && e.key === 'Escape') {
        e.stopPropagation();
        info.open = false;
        trigger.focus();
      }
    };
    info.onfocusout = (e) => {
      if (e.relatedTarget && !info.contains(e.relatedTarget)) info.open = false;
    };
    return info;
  }
  function evidence(turn) {
    const { status, files, revision } = turn;
    const caution = status === 'partial' ? '部分有据' : status === 'insufficient' ? '证据不足' : null;
    const engine = turn.engine === 'dsh' ? 'DSH' : turn.engine === 'codex' ? 'Codex' : null;
    const source = Object.assign(
      el(
        'span',
        'ask-files',
        icon('CodeXml', 14),
        status === 'insufficient' ? revision.slice(0, 7) : `${files.length} 个文件 · ${revision.slice(0, 7)}`,
      ),
      { title: files.join('\n') || revision },
    );
    return div(
      'ask-meta',
      engine && el('span', 'ask-engine', engine),
      caution && el('span', 'ask-caution', caution),
      source,
      space(),
      sampleControl(turn),
    );
  }
  const toggle = small('Sparkles', '问项目', () => open(!active().asking), 'icon ask-toggle');
  toggle.setAttribute('aria-controls', 'research');
  function open(on, selection) {
    const t = active();
    if (!t || (on && !context(t))) return;
    resize(() => {
      t.asking = on;
      sync();
    });
    if (on) {
      if (selection) {
        const chars = Array.from(selection);
        if (chars.length > 3000) toast('已附上选区的前 3,000 字');
        current.selection = chars.slice(0, 3000).join('');
        current.selectionPath = doc.path;
        current.renderContext();
      }
      if (engineReady()) current.input.focus({ preventScroll: true });
    }
    save();
  }
  function citation(c, i, name) {
    const lines = c.line === c.end ? `L${c.line}` : `L${c.line}–${c.end}`;
    const details = el(
      'details',
      'citation',
      el(
        'summary',
        '',
        el('span', 'num', String(i + 1)),
        Object.assign(el('span', 'cite-path', el('bdi', '', c.path)), { title: c.path }),
        el('span', 'cite-range', lines),
        icon('ChevronDown', 14),
      ),
      el(
        'pre',
        '',
        c.quote
          .split('\n')
          .map((line, n) => div('cite-line', muted(String(c.line + n)), el('code', '', line))),
      ),
      act('ArrowUpRight', `在 ${platform(name)} 查看源码`, () => external(c.url), 'link'),
    );
    return details;
  }
  function conversation(c, saved) {
    const initial = restoreThread(saved);
    const thread = {
      key: c.key,
      turns: initial?.turns || [],
      dshSession: initial?.dshSession || null,
      codexSession: initial?.codexSession || null,
      wide: !!initial?.wide,
    };
    const input = (thread.input = el('textarea'));
    input.setAttribute('aria-label', '项目问题');
    input.maxLength = 4000;
    input.rows = 2;
    input.placeholder = '询问项目实现…';
    const history = div('ask-log');
    const contextBar = div('ask-context');
    const progress = div('ask-progress');
    progress.setAttribute('role', 'status');
    const send = small('ArrowUp', '发送问题', () => submit(), 'icon primary');
    send.title = isMac() ? '发送问题 · ↵　换行 · ⇧↵' : '发送问题 · Enter 发送 · Shift+Enter 换行';
    const stop = btn('action', '停止研究', () => cancel(thread), '停止');
    const clear = small('Trash2', '清空对话', () => {
      thread.turns = [];
      thread.failure = null;
      thread.dshSession = null;
      thread.codexSession = null;
      thread.wide = false;
      forgetThread(thread);
      render();
      sync();
    });
    const wide = small('Maximize2', '全宽显示问项目', () => {
      thread.wide = !thread.wide;
      rememberThread(thread);
      sync();
    }, 'icon ask-wide');
    const guide = btn('action', '配置模型', configure);
    const pathLabel = el('span', 'ask-path');
    const composer = div('ask-composer', input, div('line', contextBar, space(), stop, send));
    const foot = div('ask-footer', guide, composer);
    const info = information();
    thread.root = div(
      'ask-thread',
      div(
        'ask-head',
        icon('Sparkles', 17),
        el('b', '', '问项目'),
        info,
        space(),
        wide,
        clear,
        small('X', '收起问项目', () => open(false)),
      ),
      div('ask-branch', badgeText(c.name), icon('GitBranch', 14), el('span', '', c.branch)),
      history,
      progress,
      foot,
    );
    function badgeText(name) {
      const label = el('b', '', slug(name));
      label.title = platform(name) + ' · ' + slug(name);
      return label;
    }
    const suggestions = ['项目从哪里启动？', '核心模块之间如何协作？', '本地运行需要哪些配置？'];
    function answerNode(turn, sources) {
      const repo = {
        name: turn.name,
        branch: c.branch,
        revision: turn.revision || c.revision,
        readmePath: c.path || 'README.md',
      };
      const root = renderMarkdown(turn.answer, {
        repo,
        path: c.path || 'README.md',
        external,
        lineBreaks: true,
        openDocument: (path, hash) =>
          external(fileUrl(repo, path) + (hash ? '#' + hash : '')).catch(toast),
      });
      root.classList.add('ask-answer');
      // Numeric references remain citations, not Markdown links. Decorate them
      // after parsing so code samples are never rewritten into controls.
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const node of nodes) {
        if (node.parentElement?.closest('pre, code, a')) continue;
        const parts = node.nodeValue.split(/(\[\d{1,2}\])/g);
        if (parts.length === 1) continue;
        const fragment = document.createDocumentFragment();
        let linked = false;
        parts.forEach((part, i) => {
          if (i % 2 === 0) {
            fragment.append(part);
            return;
          }
          const index = Number(part.slice(1, -1)) - 1;
          const details = sources[index];
          if (!details) {
            fragment.append(part);
            return;
          }
          const ref = turn.citations[index];
          fragment.append(
            btn(
              'cite-ref',
              `核对引用 ${index + 1} · ${ref.path}:${ref.line}`,
              () => {
                const list = details.closest('details.ask-sources');
                if (list) list.open = true;
                details.open = true;
                details.scrollIntoView({ block: 'nearest' });
                details.firstChild.focus({ preventScroll: true });
              },
              String(index + 1),
            ),
          );
          linked = true;
        });
        if (linked) node.replaceWith(fragment);
      }
      return root;
    }
    function sourceList(turn, sources) {
      const list = el('details', 'ask-sources');
      list.open = !!turn.sourcesOpen;
      list.append(
        el(
          'summary',
          '',
          icon('ListTree', 14),
          el('b', '', '引用文件'),
          el('span', 'ask-sources-count', `${sources.length} 项`),
          icon('ChevronRight', 14),
        ),
        div('ask-source-list', sources),
      );
      list.addEventListener('toggle', () => {
        turn.sourcesOpen = list.open;
        rememberThread(thread);
      });
      return list;
    }
    function render() {
      const expanded = [...history.querySelectorAll('.citation')].map((n) => n.open);
      const rows = thread.turns.map((turn) => {
        const { question, citations, name } = turn;
        const sources = citations.map((item, i) => citation(item, i, name));
        const sourceBlock = sources.length ? sourceList(turn, sources) : null;
        return div(
          'ask-turn',
          el('p', 'ask-question', question),
          answerNode(turn, sources),
          evidence(turn),
          sourceBlock,
        );
      });
      if (thread.job) {
        rows.push(el('p', 'ask-question', thread.job.question));
        if (thread.job.draft)
          rows.push(
            div(
              'ask-draft',
              div('ask-draft-label', icon('LoaderCircle', 14), el('span', '', '实时预览 · 尚未核验')),
              div('ask-draft-text', thread.job.draft),
            ),
          );
      }
      if (thread.failure) {
        const { request, error } = thread.failure;
        rows.push(
          div(
            'ask-error',
            el('p', 'ask-question', request.question),
            Object.assign(el('p', 'ask-feedback', error), { title: error }),
            btn('link', '重试提问', () => submit(request), '重试'),
            request.selection && btn('link', '不带选区重试', () => submit({ ...request, selection: null })),
          ),
        );
      }
      if (!rows.length)
        rows.push(
          div(
            'ask-welcome',
            el('h3', '', '从源码了解项目'),
            suggestions.map((q) =>
              btn(
                'suggestion',
                q,
                () => {
                  input.value = q;
                  input.focus();
                  update();
                },
                q,
                icon('ArrowUpRight', 14),
              ),
            ),
          ),
        );
      history.replaceChildren(...rows);
      refreshSamples();
      history.querySelectorAll('.citation').forEach((n, i) => {
        if (expanded[i]) n.open = true;
      });
      update();
      const latest = history.lastElementChild;
      if (thread.root.isConnected && latest) history.scrollTop = latest.offsetTop;
      else thread.y = null;
    }
    function update() {
      const running = !!thread.job;
      const wideTitle = thread.wide ? '返回项目页分栏' : '全宽显示问项目';
      const wideIcon = thread.wide ? 'Minimize2' : 'Maximize2';
      if (wide.dataset.icon !== wideIcon) {
        wide.replaceChildren(icon(wideIcon));
        wide.dataset.icon = wideIcon;
      }
      wide.title = wideTitle;
      wide.setAttribute('aria-label', wideTitle);
      wide.setAttribute('aria-pressed', String(!!thread.wide));
      clear.disabled = running || (!thread.turns.length && !thread.failure);
      send.disabled = !input.value.trim();
      send.hidden = running;
      stop.hidden = !running;
      composer.hidden = !engineReady() && !running;
      guide.hidden = !composer.hidden;
      progress.hidden = !running;
      if (running)
        progress.replaceChildren(
          icon('LoaderCircle', 14),
          Object.assign(el('span', '', thread.job.message), { title: thread.job.message }),
        );
    }
    thread.renderContext = () => {
      contextBar.replaceChildren();
      const path = thread.selection ? thread.selectionPath : doc.path;
      if (path) {
        pathLabel.textContent = path;
        pathLabel.title = path;
        contextBar.append(icon('FileText', 13), pathLabel);
      }
      if (thread.selection) {
        const label = el('span', 'ask-selection', `选中 ${Array.from(thread.selection).length} 字`);
        label.title = thread.selection;
        contextBar.append(
          label,
          small('X', '移除选区', () => {
            thread.selection = null;
            thread.renderContext();
          }),
        );
      }
      contextBar.hidden = !contextBar.childElementCount;
      update();
    };
    thread.mount = () => {
      panel.replaceChildren(thread.root);
      thread.renderContext();
      history.scrollTop = thread.y ?? history.lastElementChild?.offsetTop ?? 0;
    };
    thread.detach = () => {
      info.open = false;
      thread.y = history.scrollTop;
    };
    thread.update = update;
    input.oninput = update;
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        void submit();
      }
    };
    async function submit(retry) {
      if (current !== thread || thread.job || !engineReady()) return;
      const question = retry?.question || input.value.trim();
      if (!question) return;
      const request = retry || {
        name: doc.name,
        branch: doc.branch,
        revision: doc.revision,
        question,
        history: thread.turns.slice(-6).map(({ question, answer }) => ({ question, answer })),
        path: thread.selection ? thread.selectionPath : doc.path,
        selection: thread.selection || null,
        dshSession: thread.dshSession || null,
        codexSession: thread.codexSession || null,
      };
      if (!retry) {
        input.value = '';
        thread.selection = null;
        thread.renderContext();
      }
      const id = nextId();
      thread.failure = null;
      thread.job = { id, request, question, message: '正在定位相关源码…', draft: '' };
      jobs.set(id, thread);
      render();
      taskCenter.changed();
      try {
        const result = await invoke('ask_project', { ...request, id });
        if (thread.job?.id !== id) return;
        thread.turns.push({ ...result, question, name: request.name });
        if (result.engine === 'codex') {
          thread.codexSession = result.sessionId || thread.codexSession || null;
          thread.dshSession = null;
        } else if (result.sessionId) {
          thread.dshSession = result.sessionId;
          thread.codexSession = null;
        }
        if (thread.turns.length > 24) thread.turns.shift();
        rememberThread(thread);
      } catch (e) {
        if (thread.job?.id === id) thread.failure = { request, error: String(e) };
      } finally {
        jobs.delete(id);
        if (thread.job?.id === id) {
          thread.job = null;
          render();
        }
        taskCenter.changed();
      }
    }
    thread.render = render;
    render();
    return thread;
  }
  async function cancel(thread) {
    const job = thread.job;
    if (!job) return;
    try {
      await invoke('cancel_research', { id: job.id });
      if (thread.job === job) {
        jobs.delete(job.id);
        thread.job = null;
        thread.failure = { request: job.request, error: '已停止研究' };
        thread.render();
        taskCenter.changed();
      }
    } catch (e) {
      if (thread.job === job) toast(String(e));
    }
  }
  function sync() {
    const t = active();
    doc = context(t);
    toggle.hidden = !doc;
    const visible = !!(doc && t.asking);
    toggle.classList.toggle('active', visible);
    toggle.setAttribute('aria-expanded', String(visible));
    let next;
    if (visible) {
      if (!threads.has(doc.key)) threads.set(doc.key, conversation(doc, stored.get(doc.key)));
      next = threads.get(doc.key);
    }
    if (next !== current) {
      current?.detach();
      current = next;
      if (!current) panel.replaceChildren();
    }
    panel.hidden = !visible;
    document.body.classList.toggle('inquiring', visible);
    document.body.classList.toggle('research-wide', !!(visible && current?.wide));
    syncFinder();
    if (current) {
      if (!current.root.isConnected) current.mount();
      else current.renderContext();
    }
  }
  function syncFinder() {
    const b = document.querySelector('#toggle button');
    if (!b) return;
    const shown = !document.body.classList.contains('folded') && !(current && innerWidth <= 1280);
    b.title = (shown ? '收起搜索栏 · ' : '展开搜索栏 · ') + chord('Mod', 'B');
    b.setAttribute('aria-label', b.title);
    b.setAttribute('aria-expanded', String(shown));
  }
  window.addEventListener('resize', syncFinder);
  function progress({ id, message }) {
    const thread = jobs.get(id);
    if (thread?.job?.id === id) {
      thread.job.message = message;
      thread.update();
      taskCenter.changed();
    }
  }
  function stream({ id, text }) {
    const thread = jobs.get(id);
    if (!thread || thread.job?.id !== id || typeof text !== 'string' || !text) return;
    const draft = `${thread.job.draft || ''}${text}`;
    thread.job.draft = draft.length > 20000 ? draft.slice(-20000) : draft;
    thread.render();
  }
  function release(t, tabs) {
    const name = (t.repoId || t.name).toLowerCase();
    if (tabs.some((other) => (other.repoId || other.name).toLowerCase() === name)) return;
    for (const [key, thread] of threads)
      if (JSON.parse(key)[0] === name && thread.job) void cancel(thread);
  }
  async function loadStoredThreads() {
    try {
      const rows = await invoke('research_threads');
      if (Array.isArray(rows))
        for (const row of rows) {
          if (!row || typeof row.key !== 'string') continue;
          const data = restoreThread(row.data);
          if (data) stored.set(row.key, data);
        }
    } catch {
      return;
    }
    for (const [key, thread] of threads) {
      if (thread.turns.length || thread.job || thread.failure) continue;
      const data = restoreThread(stored.get(key));
      if (!data) continue;
      thread.turns = data.turns;
      thread.dshSession = data.dshSession;
      thread.codexSession = data.codexSession;
      thread.wide = data.wide;
      thread.render();
    }
    sync();
  }
  function clearConversations() {
    stored.clear();
    for (const thread of threads.values()) {
      if (thread.job) {
        const job = thread.job;
        jobs.delete(job.id);
        thread.job = null;
        void invoke('cancel_research', { id: job.id }).catch(() => {});
      }
      thread.turns = [];
      thread.failure = null;
      thread.dshSession = null;
      thread.codexSession = null;
      thread.wide = false;
      thread.render();
    }
    taskCenter.changed();
    sync();
  }
  void loadStoredThreads();
  return {
    sync,
    toggle,
    open,
    progress,
    stream,
    release,
    clearButton,
    refreshSamples,
    clearConversations,
  };
}
