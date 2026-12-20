import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { createHtmlViewer } from './html-viewer-core.js';

function base64ToUtf8(b64) {
  const clean = b64.includes(',') ? b64.split(',').pop() : b64;
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

async function bootMcpApp() {
  const rootEl = document.getElementById('app');
  const app = new App({ name: 'HTML Live Preview', version: '1.0.0' }, {}, { autoResize: false });

  let pendingInputArgs = null;
  let pendingToolResult = null;
  let connected = false;
  let viewer = null;

  async function callAppJsonTool(name, args) {
    const res = await app.callServerTool({ name, arguments: args });
    if (res?.isError) {
      const msg = res?.content?.find((c) => c.type === 'text')?.text || `${name} 调用失败`;
      throw new Error(msg);
    }
    if (res?.structuredContent) return res.structuredContent;
    const txt = res?.content?.find((c) => c.type === 'text')?.text;
    return txt ? JSON.parse(txt) : {};
  }

  const adapter = {
    canBrowseWorkspace: true,
    supportsHotReload: false,
    canQuoteToChat: false,

    async loadDocument(target) {
      if (target.kind === 'inline-string') {
        return {
          name: target.name || 'snippet.html',
          size: new TextEncoder().encode(target.content || '').byteLength,
          content: target.content || '',
          writable: false,
        };
      }

      if (target.kind === 'mcp-file' && target.resourceUri) {
        const res = await app.readServerResource({ uri: target.resourceUri });
        const item = res?.contents?.[0];
        const content =
          typeof item?.text === 'string'
            ? item.text
            : item?.blob
            ? base64ToUtf8(item.blob)
            : '';
        const hostCtx = app.getHostContext();
        const writable = Boolean(hostCtx?.['com.google.antigravity/resources']?.write);
        const prefsRes = await callAppJsonTool('app_get_prefs', {}).catch(() => ({}));
        return {
          kind: 'mcp-file',
          resourceUri: target.resourceUri,
          fileUri: target.resourceUri,
          name: target.name || 'index.html',
          size: new TextEncoder().encode(content).byteLength,
          content,
          writable,
          prefs: prefsRes.prefs,
        };
      }

      if (target.kind === 'path' && target.path) {
        return callAppJsonTool('app_read_local_html', { filePath: target.path });
      }

      throw new Error('缺少可预览的 HTML 文件或内容');
    },

    async saveDocument({ target, content }) {
      if (target.kind === 'mcp-file' && target.resourceUri) {
        await app.request(
          {
            method: 'com.google.antigravity/resources/write',
            params: { uri: target.resourceUri, text: content },
          },
          z.object({}).passthrough()
        );
        return { size: new TextEncoder().encode(content).byteLength };
      }
      if (target.path) {
        return callAppJsonTool('app_save_local_html', {
          filePath: target.path,
          content,
        });
      }
      throw new Error('当前文档不支持写入保存');
    },

    async savePrefs(patch) {
      await callAppJsonTool('app_save_prefs', patch).catch(() => {});
    },

    async listWorkspaceFiles() {
      return callAppJsonTool('app_list_workspace_html', {});
    },

    async triggerSystemAction(action, { filePath, url }) {
      await callAppJsonTool('app_system_action', { action, filePath, url });
    },

    async quoteToChat({ text, fileName }) {
      const caps = app.getHostCapabilities();
      if (caps?.updateModelContext) {
        await app.updateModelContext({
          content: [
            {
              type: 'text',
              text: `[HTML 页面: ${fileName}]\n${text}`,
              _meta: {
                'com.google.antigravity/ui': {
                  label: `HTML · ${fileName}`,
                },
              },
            },
          ],
        });
      }
    },
  };

  function routeFromPayload(args, structured) {
    if (!viewer) return;
    const fileObj = args?.file || structured?.file;
    if (fileObj?.resourceUri) {
      adapter.canBrowseWorkspace = false;
      void viewer.openTarget({
        kind: 'mcp-file',
        name: fileObj.name || 'index.html',
        resourceUri: fileObj.resourceUri,
      });
      return;
    }
    if (typeof structured?.htmlContent === 'string' || typeof args?.htmlContent === 'string') {
      const html = structured?.htmlContent ?? args?.htmlContent;
      void viewer.openTarget(
        {
          kind: 'inline-string',
          name: structured?.title || args?.title || 'preview.html',
          content: html,
        },
        { initialMode: structured?.mode || args?.mode || 'preview' }
      );
      return;
    }
    const fp = structured?.filePath || args?.filePath;
    if (fp) {
      void viewer.openTarget(
        { kind: 'path', path: fp, name: structured?.fileName || fp.split('/').pop() },
        { initialMode: structured?.mode || args?.mode }
      );
      return;
    }
    void viewer.showWorkspaceBrowser();
  }

  app.ontoolinput = (params) => {
    pendingInputArgs = params?.arguments || {};
  };

  app.ontoolresult = (result) => {
    pendingToolResult = result?.structuredContent || {};
    if (connected) {
      routeFromPayload(pendingInputArgs, pendingToolResult);
    }
  };

  app.onhostcontextchanged = (ctx) => {
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    viewer?.refreshEditorTheme();
  };

  await app.connect();
  connected = true;

  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  const caps = app.getHostCapabilities();
  adapter.canQuoteToChat = Boolean(caps?.updateModelContext);

  try {
    await app.sendSizeChanged({ width: Math.max(480, window.innerWidth || 720), height: 580 });
  } catch {}

  viewer = createHtmlViewer(rootEl, adapter);
  if (pendingInputArgs || pendingToolResult) {
    routeFromPayload(pendingInputArgs, pendingToolResult);
  } else {
    void viewer.showWorkspaceBrowser();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void bootMcpApp());
} else {
  void bootMcpApp();
}
