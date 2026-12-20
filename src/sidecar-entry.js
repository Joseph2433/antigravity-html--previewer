import { createHtmlViewer } from './html-viewer-core.js';

function getSidecarSearchParams() {
  const rawSearch =
    (typeof window.__ANTIGRAVITY_SIDECAR_SEARCH__ === 'string' &&
      window.__ANTIGRAVITY_SIDECAR_SEARCH__) ||
    window.location.search ||
    '';
  const normalized = rawSearch && !rawSearch.startsWith('?') ? `?${rawSearch}` : rawSearch;
  return new URLSearchParams(normalized);
}

function resolveUrl(relPath) {
  try {
    const base =
      typeof document.baseURI === 'string' && document.baseURI
        ? document.baseURI
        : window.location.href;
    return new URL(relPath, base).href;
  } catch {
    return relPath;
  }
}

async function apiFetchJson(path, options = {}) {
  const url = resolveUrl(path);
  const fetcher = window.sidecar?.fetch ? window.sidecar.fetch : fetch;
  const res = await fetcher(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

async function getActiveWorkspaceUris() {
  if (!window.sidecar?.getWorkspaceUris) return [];
  try {
    return await Promise.race([
      window.sidecar.getWorkspaceUris(),
      new Promise((r) => setTimeout(() => r([]), 1000)),
    ]);
  } catch {
    return [];
  }
}

function boot() {
  const rootEl = document.getElementById('app');
  const params = getSidecarSearchParams();
  const initialFile = params.get('file');
  const initialMode = params.get('mode') || undefined;

  const adapter = {
    canBrowseWorkspace: !initialFile,
    supportsHotReload: true,
    canQuoteToChat: Boolean(window.sidecar?.ui?.addArtifactComment),

    async loadDocument(target) {
      if (target.kind === 'inline-string') {
        return {
          name: target.name || 'scratchpad.html',
          size: target.size ?? new TextEncoder().encode(target.content || '').byteLength,
          content: target.content || '',
          writable: false,
        };
      }
      const workspaceUris = await getActiveWorkspaceUris();
      return apiFetchJson('/api/load', {
        method: 'POST',
        body: JSON.stringify({ file: target.path, workspaceUris }),
      });
    },

    async pollDocument(filePath) {
      return apiFetchJson(`/api/poll?file=${encodeURIComponent(filePath)}`);
    },

    async saveDocument({ target, content }) {
      return apiFetchJson('/api/save', {
        method: 'POST',
        body: JSON.stringify({ file: target.path, content }),
      });
    },

    async savePrefs(patch) {
      await apiFetchJson('/api/prefs', {
        method: 'POST',
        body: JSON.stringify(patch),
      });
    },

    async listWorkspaceFiles() {
      const workspaceUris = await getActiveWorkspaceUris();
      return apiFetchJson('/api/workspace-files', {
        method: 'POST',
        body: JSON.stringify({ workspaceUris }),
      });
    },

    openInBuiltinBrowser(url) {
      if (window.sidecar?.ui?.toggleAuxPane) {
        window.sidecar.ui.toggleAuxPane({
          tabType: 'browserView',
          uri: url,
        });
      }
    },

    async triggerSystemAction(action, { filePath, url }) {
      await apiFetchJson('/api/system-action', {
        method: 'POST',
        body: JSON.stringify({ action, file: filePath, url }),
      });
    },

    async quoteToChat({ text, fileName, fileUri }) {
      if (window.sidecar?.ui?.addArtifactComment) {
        window.sidecar.ui.addArtifactComment({
          id: `html-quote-${Date.now()}`,
          uri: fileUri,
          pageTitle: fileName,
          selection: text.slice(0, 2400),
          comment: `来自 HTML 页面《${fileName}》`,
        });
      }
    },

    setTabTitle(title) {
      if (!initialFile && window.sidecar?.ui?.setTabTitle) {
        window.sidecar.ui.setTabTitle(title ? `HTML: ${title}` : 'HTML Preview');
      }
    },
  };

  const viewer = createHtmlViewer(rootEl, adapter);

  window.addEventListener('message', (e) => {
    if (e.data?.type === 'theme-change') {
      requestAnimationFrame(() => viewer.refreshEditorTheme());
    }
  });

  if (initialFile) {
    void viewer.openTarget(
      { kind: 'path', path: initialFile, name: initialFile.split('/').pop() || initialFile },
      { initialMode }
    );
  } else {
    void viewer.showWorkspaceBrowser();
    if (window.sidecar?.onWorkspaceChange) {
      window.sidecar.onWorkspaceChange(() => {
        if (!initialFile) void viewer.showWorkspaceBrowser();
      });
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
