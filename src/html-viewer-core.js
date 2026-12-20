import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
} from '@codemirror/view';
import { EditorState, Compartment } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { html as htmlLang } from '@codemirror/lang-html';
import {
  syntaxHighlighting,
  defaultHighlightStyle,
  bracketMatching,
  foldGutter,
  foldKeymap,
} from '@codemirror/language';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { oneDark } from '@codemirror/theme-one-dark';

const CONSOLE_BRIDGE_INLINE = `<script data-agy-html-preview-bridge="1">
(function(){
  if (window.__AGY_HTML_BRIDGE__) return;
  window.__AGY_HTML_BRIDGE__ = true;
  function post(type, payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(Object.assign({ __agyHtmlPreview: true, type: type }, payload), '*');
      }
    } catch (_) {}
  }
  function fmt(v) {
    if (typeof v === 'string') return v;
    if (v instanceof Error) return v.stack || (v.name + ': ' + v.message);
    try { return JSON.stringify(v); } catch (_) { return String(v); }
  }
  ['log', 'info', 'warn', 'error'].forEach(function(level) {
    var orig = console[level];
    console[level] = function() {
      var args = Array.prototype.slice.call(arguments);
      post('console', { level: level, text: args.map(fmt).join(' '), ts: Date.now() });
      if (orig) return orig.apply(console, args);
    };
  });
  window.addEventListener('error', function(e) {
    var loc = e.filename ? (' (' + e.filename.split('/').pop() + ':' + e.lineno + ':' + e.colno + ')') : '';
    var msg = (e.message || 'Runtime Error') + loc;
    if (!e.message && e.target && (e.target.src || e.target.href)) {
      msg = 'Failed to load resource: ' + (e.target.src || e.target.href);
    }
    post('console', { level: 'error', text: msg, ts: Date.now() });
  }, true);
  window.addEventListener('unhandledrejection', function(e) {
    post('console', { level: 'error', text: 'Unhandled Promise Rejection: ' + fmt(e.reason), ts: Date.now() });
  });
})();
</script>`;

export function buildEnhancedSrcdoc(rawHtml, baseHref = '') {
  const src = String(rawHtml ?? '');
  const hasBase = /<base\s/i.test(src);
  const inject =
    (baseHref && !hasBase ? `<base href="${baseHref.replace(/"/g, '&quot;')}">` : '') +
    CONSOLE_BRIDGE_INLINE;
  const headMatch = src.match(/<head(?:\s[^>]*)?>/i);
  if (headMatch && headMatch.index !== undefined) {
    const idx = headMatch.index + headMatch[0].length;
    return src.slice(0, idx) + inject + src.slice(idx);
  }
  const htmlMatch = src.match(/<html(?:\s[^>]*)?>/i);
  if (htmlMatch && htmlMatch.index !== undefined) {
    const idx = htmlMatch.index + htmlMatch[0].length;
    return src.slice(0, idx) + `<head>${inject}</head>` + src.slice(idx);
  }
  return inject + src;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isHostDarkTheme() {
  const root = document.documentElement;
  if (root.dataset.theme === 'light' || root.classList.contains('light')) return false;
  if (root.dataset.theme === 'dark' || root.classList.contains('dark')) return true;
  const bg = getComputedStyle(document.body || root).backgroundColor || '';
  const m = bg.match(/(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (m) {
    const lum = (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
    return lum < 0.55;
  }
  return true;
}

const lightEditorTheme = EditorView.theme(
  {
    '&': { backgroundColor: '#ffffff', color: '#1f2328' },
    '.cm-gutters': { backgroundColor: '#f6f8fa', color: '#6e7781', borderRight: '1px solid #d0d7de' },
    '.cm-activeLineGutter': { backgroundColor: '#eaeef2' },
    '.cm-activeLine': { backgroundColor: 'rgba(234, 238, 242, 0.55)' },
  },
  { dark: false }
);

export function createHtmlViewer(rootEl, adapter) {
  const state = {
    doc: null, // { name, path?, fileUri?, content, savedContent, writable, iframeUrl?, cleanUrl?, baseHref?, watchStamp? }
    mode: 'preview', // 'preview' | 'code' | 'split'
    defaultMode: 'preview',
    autoReload: true,
    wordWrap: true,
    viewport: 'responsive', // 'responsive' | '1280' | '768' | '390'
    backdrop: 'light', // 'light' | 'dark' | 'checker'
    splitRatio: 0.48,
    showConsole: false,
    logs: [],
    errorCount: 0,
    editorView: null,
    themeCompartment: new Compartment(),
    wrapCompartment: new Compartment(),
    readOnlyCompartment: new Compartment(),
    suppressEditorChange: false,
    livePreviewTimer: null,
    pollTimer: null,
  };

  rootEl.innerHTML = `
    <div class="hp-toolbar">
      <div class="hp-group" style="min-width:0;flex:1;">
        <button class="hp-btn hp-btn-icon hidden" id="btn-back" title="返回工作区 HTML 列表">☰</button>
        <span class="hp-badge" id="lbl-ext">HTML</span>
        <span class="hp-title" id="lbl-title">HTML Live Preview</span>
        <span class="hp-dirty-dot hidden" id="dot-dirty" title="有未保存的代码修改"></span>
        <span class="hp-badge hp-badge-meta hidden" id="lbl-size"></span>
      </div>

      <div class="hp-group" id="grp-modes">
        <div class="hp-segmented" role="tablist" aria-label="HTML 视图模式">
          <button class="hp-seg-btn active" data-mode="preview" id="seg-preview" title="渲染网页预览 (Cmd/Ctrl+Shift+V)">👁️ 预览</button>
          <button class="hp-seg-btn" data-mode="code" id="seg-code" title="查看与编辑 HTML 源码 (Cmd/Ctrl+Shift+V)">&lt;/&gt; 代码</button>
          <button class="hp-seg-btn" data-mode="split" id="seg-split" title="左侧源码 + 右侧实时热预览">◫ 分屏</button>
        </div>
        <button class="hp-btn hp-btn-icon" id="btn-pin-mode" title="将当前视图设为打开 HTML 的默认模式">📌</button>
      </div>

      <div class="hp-group" id="grp-actions">
        <button class="hp-btn hp-btn-primary hidden" id="btn-save" title="保存修改到文件 (Cmd/Ctrl+S)">💾 保存</button>
        <button class="hp-btn hp-btn-icon hidden" id="btn-wrap" title="切换代码自动换行">↵</button>

        <button class="hp-btn hp-btn-icon" id="btn-reload" title="刷新预览画面">↻</button>
        <button class="hp-btn hidden" id="btn-autoreload" title="磁盘文件或同目录 CSS/JS 修改后自动热刷新">⚡ 热重载</button>

        <select class="hp-select" id="sel-viewport" title="响应式视口尺寸">
          <option value="responsive">自适应宽度</option>
          <option value="1280">桌面 1280px</option>
          <option value="768">平板 768px</option>
          <option value="390">手机 390px</option>
        </select>

        <select class="hp-select" id="sel-backdrop" title="预览画布底色">
          <option value="light">浅色白底</option>
          <option value="dark">深色暗底</option>
          <option value="checker">透明棋盘格</option>
        </select>

        <button class="hp-btn" id="btn-console" title="查看页面 Console 输出与报错">&gt;_ <span id="lbl-console-cnt">0</span></button>
        <button class="hp-btn hidden" id="btn-quote" title="将选中代码或 Console 报错引用到对话">💬 引用</button>
        <button class="hp-btn hidden" id="btn-builtin-browser" title="在 Antigravity 内置浏览器标签页打开">🌐 内置浏览器</button>
        <button class="hp-btn hp-btn-icon hidden" id="btn-ext-browser" title="在系统默认浏览器 (Chrome/Safari) 打开">↗</button>
        <button class="hp-btn hp-btn-icon hidden" id="btn-reveal" title="在 Finder 中显示">📁</button>
      </div>
    </div>

    <div class="hp-workspace" id="hp-workspace">
      <div class="hp-code-pane hidden" id="hp-code-pane">
        <div class="hp-cm-host" id="hp-cm-host"></div>
      </div>
      <div class="hp-splitter hidden" id="hp-splitter"></div>
      <div class="hp-preview-col" id="hp-preview-col">
        <div class="hp-preview-stage backdrop-light" id="hp-preview-stage">
          <div class="hp-iframe-wrap" id="hp-iframe-wrap">
            <iframe
              class="hp-preview-iframe"
              id="hp-iframe"
              sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
            ></iframe>
          </div>
        </div>
        <div class="hp-console hidden" id="hp-console">
          <div class="hp-console-head">
            <span>页面 Console &amp; 运行时错误监控</span>
            <div style="display:flex;gap:6px;">
              <button class="hp-btn" style="height:21px;font-size:11px;" id="btn-quote-err">💬 发送报错给 AI</button>
              <button class="hp-btn" style="height:21px;font-size:11px;" id="btn-clear-console">清空</button>
              <button class="hp-btn hp-btn-icon" style="height:21px;" id="btn-close-console">✕</button>
            </div>
          </div>
          <div class="hp-console-body" id="hp-console-body"></div>
        </div>
      </div>
    </div>

    <div class="hp-browser hidden" id="hp-browser"></div>
    <input type="file" id="inp-local-html" accept=".html,.htm" style="display:none;" />
  `;

  const el = {
    btnBack: rootEl.querySelector('#btn-back'),
    lblExt: rootEl.querySelector('#lbl-ext'),
    lblTitle: rootEl.querySelector('#lbl-title'),
    dotDirty: rootEl.querySelector('#dot-dirty'),
    lblSize: rootEl.querySelector('#lbl-size'),
    grpModes: rootEl.querySelector('#grp-modes'),
    grpActions: rootEl.querySelector('#grp-actions'),
    segBtns: Array.from(rootEl.querySelectorAll('.hp-seg-btn')),
    btnPinMode: rootEl.querySelector('#btn-pin-mode'),
    btnSave: rootEl.querySelector('#btn-save'),
    btnWrap: rootEl.querySelector('#btn-wrap'),
    btnReload: rootEl.querySelector('#btn-reload'),
    btnAutoReload: rootEl.querySelector('#btn-autoreload'),
    selViewport: rootEl.querySelector('#sel-viewport'),
    selBackdrop: rootEl.querySelector('#sel-backdrop'),
    btnConsole: rootEl.querySelector('#btn-console'),
    lblConsoleCnt: rootEl.querySelector('#lbl-console-cnt'),
    btnQuote: rootEl.querySelector('#btn-quote'),
    btnBuiltinBrowser: rootEl.querySelector('#btn-builtin-browser'),
    btnExtBrowser: rootEl.querySelector('#btn-ext-browser'),
    btnReveal: rootEl.querySelector('#btn-reveal'),
    workspace: rootEl.querySelector('#hp-workspace'),
    codePane: rootEl.querySelector('#hp-code-pane'),
    cmHost: rootEl.querySelector('#hp-cm-host'),
    splitter: rootEl.querySelector('#hp-splitter'),
    previewCol: rootEl.querySelector('#hp-preview-col'),
    previewStage: rootEl.querySelector('#hp-preview-stage'),
    iframeWrap: rootEl.querySelector('#hp-iframe-wrap'),
    iframe: rootEl.querySelector('#hp-iframe'),
    consoleDrawer: rootEl.querySelector('#hp-console'),
    consoleBody: rootEl.querySelector('#hp-console-body'),
    btnQuoteErr: rootEl.querySelector('#btn-quote-err'),
    btnClearConsole: rootEl.querySelector('#btn-clear-console'),
    btnCloseConsole: rootEl.querySelector('#btn-close-console'),
    browserView: rootEl.querySelector('#hp-browser'),
    inpLocalHtml: rootEl.querySelector('#inp-local-html'),
  };

  let toastTimer = null;
  function showToast(msg) {
    let t = rootEl.querySelector('.hp-toast');
    if (!t) {
      t = document.createElement('div');
      t.className = 'hp-toast';
      rootEl.appendChild(t);
    }
    t.textContent = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.remove(), 2200);
  }

  function setHidden(node, hidden) {
    node?.classList.toggle('hidden', Boolean(hidden));
  }

  function isDirty() {
    return Boolean(state.doc && state.doc.content !== state.doc.savedContent);
  }

  // ==================== CodeMirror 6 Setup ====================
  function ensureEditor(initialDoc = '') {
    if (state.editorView) return state.editorView;
    const dark = isHostDarkTheme();
    const startState = EditorState.create({
      doc: initialDoc,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        foldGutter(),
        drawSelection(),
        bracketMatching(),
        highlightSelectionMatches(),
        htmlLang({ matchClosingTags: true, autoCloseTags: true }),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        state.themeCompartment.of(dark ? oneDark : lightEditorTheme),
        state.wrapCompartment.of(state.wordWrap ? EditorView.lineWrapping : []),
        state.readOnlyCompartment.of(EditorState.readOnly.of(false)),
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              void saveCurrentDocument();
              return true;
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
          ...foldKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !state.suppressEditorChange && state.doc) {
            state.doc.content = update.state.doc.toString();
            syncToolbarState();
            if (state.mode === 'split') {
              clearTimeout(state.livePreviewTimer);
              state.livePreviewTimer = setTimeout(() => renderPreviewFrame(false), 260);
            }
          }
        }),
      ],
    });

    state.editorView = new EditorView({
      state: startState,
      parent: el.cmHost,
    });
    return state.editorView;
  }

  function setEditorText(text, writable = true) {
    const view = ensureEditor(text);
    state.suppressEditorChange = true;
    try {
      const cur = view.state.doc.toString();
      if (cur !== text) {
        view.dispatch({
          changes: { from: 0, to: cur.length, insert: text },
        });
      }
      view.dispatch({
        effects: state.readOnlyCompartment.reconfigure(EditorState.readOnly.of(!writable)),
      });
    } finally {
      state.suppressEditorChange = false;
    }
  }

  function refreshEditorTheme() {
    if (!state.editorView) return;
    const dark = isHostDarkTheme();
    state.editorView.dispatch({
      effects: state.themeCompartment.reconfigure(dark ? oneDark : lightEditorTheme),
    });
  }

  // ==================== Preview Rendering ====================
  function clearLogs() {
    state.logs = [];
    state.errorCount = 0;
    el.consoleBody.innerHTML = '';
    syncConsoleBadge();
  }

  function syncConsoleBadge() {
    el.lblConsoleCnt.textContent = String(state.logs.length);
    el.btnConsole.classList.toggle('hp-btn-err', state.errorCount > 0);
  }

  function appendConsoleEntry(level, text) {
    state.logs.push({ level, text });
    if (level === 'error') state.errorCount++;
    if (state.logs.length > 200) state.logs.shift();

    const row = document.createElement('div');
    row.className = `hp-log-row ${level === 'error' ? 'hp-log-error' : level === 'warn' ? 'hp-log-warn' : ''}`;
    const tag = level === 'error' ? '✖' : level === 'warn' ? '⚠' : '›';
    row.textContent = `${tag} ${text}`;
    el.consoleBody.appendChild(row);
    el.consoleBody.scrollTop = el.consoleBody.scrollHeight;
    syncConsoleBadge();
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.__agyHtmlPreview !== true) return;
    if (d.type === 'console') {
      appendConsoleEntry(d.level || 'log', d.text || '');
    }
  });

  function renderPreviewFrame(clearConsoleFirst = true) {
    if (!state.doc) return;
    if (clearConsoleFirst) clearLogs();

    // When clean and backed by the isolated local HTTP static server, load via real HTTP URL
    // so multi-page links, ES modules, fetch('./data.json'), and History API work 100% natively!
    // When user has unsaved edits in Code/Split mode (or in pure in-memory/SSH mode), render via
    // enhanced `srcdoc` with `<base href>` pointing to the isolated static server so relative
    // `./style.css`, `./app.js`, and `./images` STILL resolve live while typing!
    if (!isDirty() && state.doc.iframeUrl) {
      el.iframe.removeAttribute('srcdoc');
      const sep = state.doc.iframeUrl.includes('?') ? '&' : '?';
      el.iframe.src = `${state.doc.iframeUrl}${sep}_t=${Date.now()}`;
    } else {
      el.iframe.removeAttribute('src');
      el.iframe.srcdoc = buildEnhancedSrcdoc(state.doc.content, state.doc.baseHref || '');
    }
  }

  // ==================== Mode & Layout ====================
  function applyModeLayout(nextMode) {
    state.mode = nextMode;
    el.segBtns.forEach((b) => b.classList.toggle('active', b.dataset.mode === nextMode));

    const showCode = nextMode === 'code' || nextMode === 'split';
    const showPreview = nextMode === 'preview' || nextMode === 'split';
    const isSplit = nextMode === 'split';

    setHidden(el.codePane, !showCode);
    setHidden(el.splitter, !isSplit);
    setHidden(el.previewCol, !showPreview);

    if (isSplit) {
      el.codePane.style.width = `${Math.round(state.splitRatio * 100)}%`;
      el.codePane.style.flex = 'none';
    } else if (showCode) {
      el.codePane.style.width = '100%';
      el.codePane.style.flex = '1';
    }

    if (showCode && state.doc) {
      setEditorText(state.doc.content, state.doc.writable !== false);
    }
    if (showPreview && state.doc) {
      renderPreviewFrame(false);
    }

    syncToolbarState();
  }

  function syncToolbarState() {
    const hasDoc = Boolean(state.doc);
    const showCode = hasDoc && (state.mode === 'code' || state.mode === 'split');
    const showPreview = hasDoc && (state.mode === 'preview' || state.mode === 'split');
    const dirty = isDirty();

    setHidden(el.grpModes, !hasDoc);
    setHidden(el.grpActions, !hasDoc);
    setHidden(el.btnBack, !(hasDoc && adapter.canBrowseWorkspace));
    setHidden(el.dotDirty, !dirty);

    setHidden(el.btnSave, !(hasDoc && state.doc?.writable && (showCode || dirty)));
    if (el.btnSave) {
      el.btnSave.disabled = !dirty;
      el.btnSave.textContent = dirty ? '💾 保存' : '已保存';
      el.btnSave.classList.toggle('hp-btn-primary', dirty);
    }

    setHidden(el.btnWrap, !showCode);
    el.btnWrap.classList.toggle('hp-btn-active', state.wordWrap);

    setHidden(el.btnReload, !showPreview);
    setHidden(el.btnAutoReload, !(showPreview && adapter.supportsHotReload && state.doc?.path));
    el.btnAutoReload.classList.toggle('hp-btn-active', state.autoReload);

    setHidden(el.selViewport, !showPreview);
    setHidden(el.selBackdrop, !showPreview);
    setHidden(el.btnConsole, !showPreview);

    setHidden(el.btnQuote, !(hasDoc && adapter.canQuoteToChat));
    setHidden(el.btnBuiltinBrowser, !(hasDoc && state.doc?.cleanUrl && adapter.openInBuiltinBrowser));
    setHidden(el.btnExtBrowser, !(hasDoc && (state.doc?.cleanUrl || state.doc?.path) && adapter.triggerSystemAction));
    setHidden(el.btnReveal, !(hasDoc && state.doc?.path && adapter.triggerSystemAction));

    el.btnPinMode.classList.toggle('hp-btn-active', state.mode === state.defaultMode);
    el.btnPinMode.title =
      state.mode === state.defaultMode
        ? `当前已是默认打开视图 (${modeLabel(state.mode)})`
        : `点击将「${modeLabel(state.mode)}」设为打开 HTML 的默认视图`;
  }

  function modeLabel(m) {
    return m === 'code' ? '代码' : m === 'split' ? '分屏' : '预览';
  }

  function applyViewportAndBackdrop() {
    el.previewStage.classList.remove('backdrop-light', 'backdrop-dark', 'backdrop-checker', 'viewport-framed');
    el.previewStage.classList.add(`backdrop-${state.backdrop}`);
    if (state.viewport === 'responsive') {
      el.iframeWrap.style.width = '100%';
      el.iframeWrap.style.maxWidth = 'none';
    } else {
      el.previewStage.classList.add('viewport-framed');
      el.iframeWrap.style.width = `${state.viewport}px`;
      el.iframeWrap.style.maxWidth = '100%';
    }
  }

  // ==================== Save & Hot-Reload ====================
  async function saveCurrentDocument() {
    if (!state.doc || !state.doc.writable || !adapter.saveDocument) return;
    try {
      const res = await adapter.saveDocument({
        target: state.doc,
        content: state.doc.content,
      });
      state.doc.savedContent = state.doc.content;
      if (res?.watchStamp) state.doc.watchStamp = res.watchStamp;
      if (res?.size !== undefined) {
        state.doc.size = res.size;
        el.lblSize.textContent = formatBytes(res.size);
      }
      syncToolbarState();
      if (state.mode !== 'code') {
        renderPreviewFrame(false);
      }
      showToast('已保存 HTML 文件并刷新预览');
    } catch (err) {
      showToast(`保存失败: ${err?.message || err}`);
    }
  }

  function startHotReloadPolling() {
    stopHotReloadPolling();
    if (!adapter.pollDocument || !state.doc?.path) return;
    state.pollTimer = setInterval(async () => {
      if (!state.autoReload || !state.doc?.path || document.hidden) return;
      try {
        const res = await adapter.pollDocument(state.doc.path);
        if (res?.watchStamp && state.doc.watchStamp && res.watchStamp !== state.doc.watchStamp) {
          state.doc.watchStamp = res.watchStamp;
          if (!isDirty()) {
            const reloaded = await adapter.loadDocument({ path: state.doc.path, name: state.doc.name });
            state.doc.content = reloaded.content;
            state.doc.savedContent = reloaded.content;
            state.doc.size = reloaded.size;
            el.lblSize.textContent = formatBytes(reloaded.size || 0);
            if (state.mode === 'code' || state.mode === 'split') {
              setEditorText(reloaded.content, state.doc.writable !== false);
            }
            if (state.mode === 'preview' || state.mode === 'split') {
              renderPreviewFrame(true);
            }
          } else if (state.mode === 'preview' || state.mode === 'split') {
            // Sibling CSS/JS changed while HTML has unsaved buffer: refresh preview preserving buffer!
            renderPreviewFrame(false);
          }
        }
      } catch {}
    }, 1200);
  }

  function stopHotReloadPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  // ==================== Open Document & Browser ====================
  async function openTarget(target, { initialMode } = {}) {
    stopHotReloadPolling();
    setHidden(el.browserView, true);
    setHidden(el.workspace, false);

    try {
      const loaded = await adapter.loadDocument(target);
      if (loaded.prefs) {
        if (loaded.prefs.defaultMode) state.defaultMode = loaded.prefs.defaultMode;
        if (typeof loaded.prefs.autoReload === 'boolean') state.autoReload = loaded.prefs.autoReload;
        if (['light', 'dark', 'checker'].includes(loaded.prefs.backdrop)) {
          state.backdrop = loaded.prefs.backdrop;
          el.selBackdrop.value = state.backdrop;
        }
      }

      state.doc = {
        ...loaded,
        savedContent: loaded.content,
      };

      const ext = (loaded.name || '').toLowerCase().endsWith('.htm') ? 'HTM' : 'HTML';
      el.lblExt.textContent = ext;
      setHidden(el.lblExt, false);
      el.lblTitle.textContent = loaded.name || 'Untitled.html';
      el.lblTitle.title = loaded.path || loaded.name || '';

      if (loaded.size !== undefined) {
        el.lblSize.textContent = formatBytes(loaded.size);
        setHidden(el.lblSize, false);
      } else {
        setHidden(el.lblSize, true);
      }

      adapter.setTabTitle?.(loaded.name);
      applyViewportAndBackdrop();
      clearLogs();
      applyModeLayout(initialMode || state.defaultMode || 'preview');
      renderPreviewFrame(true);
      startHotReloadPolling();
    } catch (err) {
      showToast(`加载失败: ${err?.message || err}`);
    }
  }

  function openScratchpad() {
    const starter = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Live HTML Scratchpad</title>
  <style>
    body { font-family: system-ui, sans-serif; padding: 28px; background: linear-gradient(135deg, #eff6ff, #eef2ff); color: #0f172a; }
    .card { max-width: 480px; margin: 0 auto; background: #fff; border-radius: 14px; padding: 22px; box-shadow: 0 10px 28px rgba(15, 23, 42, 0.08); }
    button { background: #2563eb; color: #fff; border: 0; border-radius: 8px; padding: 8px 14px; cursor: pointer; font-weight: 600; }
  </style>
</head>
<body>
  <div class="card">
    <h2>✨ HTML 实时演练场</h2>
    <p>在左侧修改代码，右侧画面将实时热更新！</p>
    <button onclick="console.log('按钮点击时间:', new Date().toLocaleTimeString()); this.textContent='已触发 Console 日志 ✓'">测试交互与 Console</button>
  </div>
</body>
</html>`;
    void openTarget(
      { kind: 'inline-string', name: 'scratchpad.html', content: starter },
      { initialMode: 'split' }
    );
  }

  async function showWorkspaceBrowser() {
    stopHotReloadPolling();
    state.doc = null;
    setHidden(el.workspace, true);
    setHidden(el.browserView, false);
    el.lblTitle.textContent = 'HTML 渲染与实时预览中心';
    setHidden(el.lblExt, true);
    setHidden(el.lblSize, true);
    setHidden(el.dotDirty, true);
    syncToolbarState();

    el.browserView.innerHTML = `
      <div style="display:flex;gap:10px;margin-bottom:14px;flex-wrap:wrap;">
        <div class="hp-dropzone" id="hp-dropzone" style="flex:1;margin-bottom:0;min-width:240px;">
          <div style="font-size:22px;margin-bottom:4px;">🌐</div>
          <div style="font-weight:600;color:var(--hp-fg);margin-bottom:3px;">拖入或点击打开本地 .html / .htm 文件</div>
          <div style="font-size:11.5px;color:var(--hp-muted);">也可直接从工作区文件树点击任意 HTML 文件自动开启「预览 / 代码 / 分屏」</div>
        </div>
        <div class="hp-dropzone" id="hp-scratch-btn" style="width:210px;margin-bottom:0;display:flex;flex-direction:column;justify-content:center;">
          <div style="font-size:22px;margin-bottom:4px;">✨</div>
          <div style="font-weight:600;color:var(--hp-fg);margin-bottom:3px;">新建实时演练场</div>
          <div style="font-size:11.5px;color:var(--hp-muted);">左侧写 HTML/CSS/JS，右侧实时渲染</div>
        </div>
      </div>
      <div style="display:flex;gap:8px;margin-bottom:12px;">
        <input class="hp-input" id="inp-filter" type="text" placeholder="筛选工作区 HTML 文件或输入本地绝对路径回车打开..." style="flex:1;" />
        <button class="hp-btn" id="btn-go-path">打开路径</button>
      </div>
      <div class="hp-file-list" id="hp-ws-list">
        <div style="text-align:center;padding:18px;color:var(--hp-muted);">正在扫描工作区 HTML 文件...</div>
      </div>
    `;

    el.browserView.querySelector('#hp-dropzone')?.addEventListener('click', () => el.inpLocalHtml.click());
    el.browserView.querySelector('#hp-scratch-btn')?.addEventListener('click', openScratchpad);

    const inpFilter = el.browserView.querySelector('#inp-filter');
    const btnGoPath = el.browserView.querySelector('#btn-go-path');
    const listEl = el.browserView.querySelector('#hp-ws-list');

    let files = [];
    function renderList(q = '') {
      const kw = q.trim().toLowerCase();
      const filtered = kw
        ? files.filter((f) => f.name.toLowerCase().includes(kw) || (f.relPath || '').toLowerCase().includes(kw))
        : files;
      if (filtered.length === 0) {
        listEl.innerHTML = `<div style="text-align:center;padding:24px;color:var(--hp-muted);">当前工作区暂无匹配的 HTML 文件，可点击上方「新建实时演练场」或拖入文件。</div>`;
        return;
      }
      listEl.innerHTML = filtered
        .map(
          (f) => `
          <div class="hp-file-row" data-path="${escapeHtml(f.path)}">
            <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1;">
              <span class="hp-badge">HTML</span>
              <div style="min-width:0;flex:1;">
                <div style="font-weight:500;color:var(--hp-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(f.name)}</div>
                <div style="font-size:11px;color:var(--hp-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(f.relPath || f.path)}</div>
              </div>
            </div>
            <span style="font-size:11.5px;color:var(--hp-muted);">${formatBytes(f.size)}</span>
          </div>`
        )
        .join('');

      listEl.querySelectorAll('.hp-file-row').forEach((row) => {
        row.addEventListener('click', () => {
          const p = row.dataset.path;
          void openTarget({ kind: 'path', path: p, name: p.split('/').pop() });
        });
      });
    }

    const tryOpenTyped = () => {
      const v = inpFilter?.value.trim() || '';
      if (v.startsWith('/') || v.startsWith('~/') || v.startsWith('file://')) {
        void openTarget({ kind: 'path', path: v, name: v.split('/').pop() });
        return true;
      }
      return false;
    };

    inpFilter?.addEventListener('input', () => renderList(inpFilter.value));
    inpFilter?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !tryOpenTyped()) {
        listEl.querySelector('.hp-file-row')?.click();
      }
    });
    btnGoPath?.addEventListener('click', () => {
      if (!tryOpenTyped()) showToast('请输入以 / 或 ~/ 开头的 HTML 文件路径');
    });

    if (adapter.listWorkspaceFiles) {
      try {
        const res = await adapter.listWorkspaceFiles();
        files = res.files || [];
        if (res.prefs?.defaultMode) state.defaultMode = res.prefs.defaultMode;
        renderList(inpFilter?.value || '');
      } catch {
        renderList('');
      }
    } else {
      renderList('');
    }
  }

  // ==================== UI Controls & Events ====================
  el.btnBack.addEventListener('click', () => void showWorkspaceBrowser());

  el.segBtns.forEach((btn) => {
    btn.addEventListener('click', () => applyModeLayout(btn.dataset.mode));
  });

  el.btnPinMode.addEventListener('click', async () => {
    state.defaultMode = state.mode;
    syncToolbarState();
    await adapter.savePrefs?.({ defaultMode: state.mode });
    showToast(`已将「${modeLabel(state.mode)}」设为打开 HTML 的默认视图`);
  });

  el.btnSave.addEventListener('click', () => void saveCurrentDocument());

  el.btnWrap.addEventListener('click', () => {
    state.wordWrap = !state.wordWrap;
    el.btnWrap.classList.toggle('hp-btn-active', state.wordWrap);
    state.editorView?.dispatch({
      effects: state.wrapCompartment.reconfigure(state.wordWrap ? EditorView.lineWrapping : []),
    });
  });

  el.btnReload.addEventListener('click', () => renderPreviewFrame(true));

  el.btnAutoReload.addEventListener('click', async () => {
    state.autoReload = !state.autoReload;
    syncToolbarState();
    await adapter.savePrefs?.({ autoReload: state.autoReload });
    showToast(state.autoReload ? '已开启文件保存自动热重载' : '已暂停自动热重载');
  });

  el.selViewport.addEventListener('change', () => {
    state.viewport = el.selViewport.value;
    applyViewportAndBackdrop();
  });

  el.selBackdrop.addEventListener('change', async () => {
    state.backdrop = el.selBackdrop.value;
    applyViewportAndBackdrop();
    await adapter.savePrefs?.({ backdrop: state.backdrop });
  });

  el.btnConsole.addEventListener('click', () => {
    state.showConsole = !state.showConsole;
    setHidden(el.consoleDrawer, !state.showConsole);
    el.btnConsole.classList.toggle('hp-btn-active', state.showConsole);
  });
  el.btnCloseConsole.addEventListener('click', () => {
    state.showConsole = false;
    setHidden(el.consoleDrawer, true);
    el.btnConsole.classList.remove('hp-btn-active');
  });
  el.btnClearConsole.addEventListener('click', clearLogs);

  el.btnQuoteErr.addEventListener('click', async () => {
    if (!state.doc || !adapter.quoteToChat) return;
    const errs = state.logs
      .filter((l) => l.level === 'error' || l.level === 'warn')
      .map((l) => `[${l.level.toUpperCase()}] ${l.text}`)
      .join('\n');
    const payload = errs || state.logs.map((l) => `[${l.level}] ${l.text}`).join('\n') || '无控制台输出';
    await adapter.quoteToChat({
      text: `HTML 页面《${state.doc.name}》运行日志/报错：\n${payload}`,
      fileName: state.doc.name,
      fileUri: state.doc.fileUri || state.doc.path || state.doc.name,
    });
    showToast('已将 Console 日志附加到对话输入框');
  });

  el.btnQuote.addEventListener('click', async () => {
    if (!state.doc || !adapter.quoteToChat) return;
    let selected = '';
    if (state.editorView && (state.mode === 'code' || state.mode === 'split')) {
      const sel = state.editorView.state.selection.main;
      if (!sel.empty) {
        selected = state.editorView.state.sliceDoc(sel.from, sel.to);
      }
    }
    if (!selected) {
      selected = (window.getSelection?.()?.toString() || '').trim();
    }
    await adapter.quoteToChat({
      text: selected || state.doc.content.slice(0, 1500),
      fileName: state.doc.name,
      fileUri: state.doc.fileUri || state.doc.path || state.doc.name,
    });
    showToast(selected ? '已将选中代码引用到对话输入框' : '已将当前 HTML 引用到对话输入框');
  });

  el.btnBuiltinBrowser.addEventListener('click', () => {
    if (state.doc?.cleanUrl && adapter.openInBuiltinBrowser) {
      adapter.openInBuiltinBrowser(state.doc.cleanUrl);
    }
  });

  el.btnExtBrowser.addEventListener('click', () => {
    if (state.doc && adapter.triggerSystemAction) {
      adapter.triggerSystemAction('open-browser', {
        filePath: state.doc.path,
        url: state.doc.cleanUrl,
      });
    }
  });

  el.btnReveal.addEventListener('click', () => {
    if (state.doc?.path && adapter.triggerSystemAction) {
      adapter.triggerSystemAction('reveal', { filePath: state.doc.path });
    }
  });

  // Resizable Split Pane Dragging
  el.splitter.addEventListener('mousedown', (e) => {
    e.preventDefault();
    el.splitter.classList.add('active');
    el.workspace.classList.add('dragging');
    const onMove = (ev) => {
      const rect = el.workspace.getBoundingClientRect();
      const ratio = (ev.clientX - rect.left) / Math.max(1, rect.width);
      state.splitRatio = Math.min(0.8, Math.max(0.2, ratio));
      if (state.mode === 'split') {
        el.codePane.style.width = `${Math.round(state.splitRatio * 100)}%`;
      }
    };
    const onUp = () => {
      el.splitter.classList.remove('active');
      el.workspace.classList.remove('dragging');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  // Keyboard shortcuts: Cmd/Ctrl+Shift+V toggles Preview <-> Code, Cmd/Ctrl+S saves
  window.addEventListener('keydown', (e) => {
    if (!state.doc) return;
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      applyModeLayout(state.mode === 'preview' ? 'code' : 'preview');
    } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 's') {
      if (isDirty()) {
        e.preventDefault();
        void saveCurrentDocument();
      }
    }
  });

  // Drag & Drop local HTML file
  function handleLocalFileObj(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      void openTarget({
        kind: 'inline-string',
        name: file.name,
        size: file.size,
        content: String(reader.result || ''),
      });
    };
    reader.readAsText(file, 'utf-8');
  }

  el.inpLocalHtml.addEventListener('change', () => {
    const f = el.inpLocalHtml.files?.[0];
    if (f) handleLocalFileObj(f);
    el.inpLocalHtml.value = '';
  });

  rootEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    rootEl.querySelector('#hp-dropzone')?.classList.add('dragover');
  });
  rootEl.addEventListener('dragleave', () => {
    rootEl.querySelector('#hp-dropzone')?.classList.remove('dragover');
  });
  rootEl.addEventListener('drop', (e) => {
    if (e.dataTransfer?.files?.length) {
      e.preventDefault();
      rootEl.querySelector('#hp-dropzone')?.classList.remove('dragover');
      handleLocalFileObj(e.dataTransfer.files[0]);
    }
  });

  return {
    openTarget,
    showWorkspaceBrowser,
    refreshEditorTheme,
  };
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
