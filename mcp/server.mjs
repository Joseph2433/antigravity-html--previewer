import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  CLAIMED_HTML_EXTENSIONS,
  atomicWriteUtf8,
  listWorkspaceHtmlFiles,
  normalizeFileUriOrPath,
  readPrefs,
  triggerHtmlSystemAction,
  writePrefs,
} from '../lib/html-helper.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
// Supports running either from `mcp/server.mjs` (dev) or bundled `mcp/dist/server.mjs` (installed)
const VIEWER_HTML_PATH =
  basename(__dirname) === 'dist'
    ? join(__dirname, 'viewer.html')
    : join(__dirname, 'dist', 'viewer.html');
const UI_RESOURCE_URI = 'ui://html-preview/viewer.html';

const dataDirArg = process.argv.find((a) => a.startsWith('--data-dir='));
const customDataDir = dataDirArg ? dataDirArg.slice('--data-dir='.length).trim() : undefined;

const RESOURCE_UI_META = {
  ui: {
    prefersBorder: false,
    csp: {
      resourceDomains: [
        'https://*.gstatic.com',
        'https://*.googleapis.com',
        'https://*.cloudflare.com',
        'https://cdn.tailwindcss.com',
        'https://unpkg.com',
        'https://cdn.jsdelivr.net',
        'https://esm.sh',
      ],
      connectDomains: [
        'https://*.googleapis.com',
        'https://*.gstatic.com',
        'https://unpkg.com',
        'https://cdn.jsdelivr.net',
        'https://esm.sh',
      ],
    },
  },
};

const APP_ONLY_META = {
  ui: {
    visibility: ['app'],
  },
};

function jsonToolResponse(textSummary, structuredContent) {
  return {
    content: [{ type: 'text', text: textSummary }],
    structuredContent,
  };
}

const server = new Server(
  {
    name: 'html-preview-viewer',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => {
  return {
    resources: [
      {
        uri: UI_RESOURCE_URI,
        name: 'HTML Live Preview & Editor',
        description: 'Interactive HTML renderer with Preview / Code / Split view, CodeMirror 6 editor, and console inspector.',
        mimeType: 'text/html;profile=mcp-app',
        _meta: RESOURCE_UI_META,
      },
    ],
  };
});

server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
  const uri = req.params?.uri;
  if (uri !== UI_RESOURCE_URI) {
    throw new Error(`Unknown resource URI: ${uri}`);
  }
  const html = readFileSync(VIEWER_HTML_PATH, 'utf-8');
  return {
    contents: [
      {
        uri: UI_RESOURCE_URI,
        mimeType: 'text/html;profile=mcp-app',
        text: html,
        _meta: RESOURCE_UI_META,
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: 'html_file_viewer',
        title: 'HTML Live Preview & Editor',
        description:
          'Custom file viewer and editor for HTML (.html/.htm) files with Preview / Code / Split live toggle.',
        inputSchema: {
          type: 'object',
          properties: {
            file: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                resourceUri: { type: 'string' },
              },
            },
          },
        },
        _meta: {
          ui: {
            resourceUri: UI_RESOURCE_URI,
          },
          'com.google.antigravity/ui': {
            entrypoints: [
              {
                type: 'file',
                title: 'HTML Live Preview',
                extensions: CLAIMED_HTML_EXTENSIONS,
              },
            ],
          },
        },
      },
      {
        name: 'preview_html_document',
        title: 'HTML Preview',
        description:
          'Open an HTML file or raw HTML snippet in the Antigravity side panel with live Preview / Code / Split toggle, or open the workspace HTML browser when called without arguments.',
        inputSchema: {
          type: 'object',
          properties: {
            filePath: {
              type: 'string',
              description: 'Optional local path or file:// URI to an .html/.htm file.',
            },
            htmlContent: {
              type: 'string',
              description: 'Optional raw HTML source string to render directly without a file on disk.',
            },
            title: {
              type: 'string',
              description: 'Optional display title when previewing raw htmlContent.',
            },
            mode: {
              type: 'string',
              enum: ['preview', 'code', 'split'],
              description: 'Optional initial view mode (preview, code, or split).',
            },
          },
        },
        _meta: {
          ui: {
            resourceUri: UI_RESOURCE_URI,
            visibility: ['model', 'app'],
          },
          'com.google.antigravity/ui': {
            entrypoints: [
              {
                type: 'aux_pane',
                title: 'HTML Preview',
                hideFloatingComposer: true,
              },
              {
                type: 'global',
                title: 'HTML Preview',
              },
            ],
          },
        },
      },
      {
        name: 'preview_html_inline',
        title: 'Inline HTML Live Preview',
        description:
          'Render an interactive HTML file or HTML snippet card (with Preview / Code / Split toggle) directly inline in the conversation stream.',
        inputSchema: {
          type: 'object',
          properties: {
            filePath: {
              type: 'string',
              description: 'Optional path to an .html/.htm file.',
            },
            htmlContent: {
              type: 'string',
              description: 'Optional raw HTML source string to render inline.',
            },
            title: {
              type: 'string',
              description: 'Optional display title.',
            },
            mode: {
              type: 'string',
              enum: ['preview', 'code', 'split'],
            },
          },
        },
        _meta: {
          ui: {
            resourceUri: UI_RESOURCE_URI,
            visibility: ['model', 'app'],
          },
        },
      },
      {
        name: 'app_read_local_html',
        description: 'App-only helper to read a local HTML file.',
        inputSchema: {
          type: 'object',
          properties: {
            filePath: { type: 'string' },
          },
          required: ['filePath'],
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'app_save_local_html',
        description: 'App-only helper to save edits back to a local HTML file.',
        inputSchema: {
          type: 'object',
          properties: {
            filePath: { type: 'string' },
            content: { type: 'string' },
          },
          required: ['filePath', 'content'],
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'app_get_prefs',
        description: 'App-only helper to read saved HTML viewer preferences.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'app_save_prefs',
        description: 'App-only helper to persist HTML viewer preferences.',
        inputSchema: {
          type: 'object',
          properties: {
            defaultMode: { type: 'string', enum: ['preview', 'code', 'split'] },
            autoReload: { type: 'boolean' },
            backdrop: { type: 'string', enum: ['auto', 'light', 'dark', 'checker'] },
          },
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'app_list_workspace_html',
        description: 'App-only helper to scan workspace directories for .html/.htm files.',
        inputSchema: {
          type: 'object',
          properties: {
            roots: {
              type: 'array',
              items: { type: 'string' },
            },
          },
        },
        _meta: APP_ONLY_META,
      },
      {
        name: 'app_system_action',
        description: 'App-only helper to open in system browser or reveal in Finder.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['open-browser', 'reveal'] },
            filePath: { type: 'string' },
            url: { type: 'string' },
          },
          required: ['action'],
        },
        _meta: APP_ONLY_META,
      },
    ],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = req.params?.name;
  const args = req.params?.arguments || {};

  try {
    if (name === 'html_file_viewer') {
      const file = args.file || {};
      return jsonToolResponse(`Opened HTML Live Preview for ${file.name || 'HTML file'}.`, { file });
    }

    if (name === 'preview_html_document' || name === 'preview_html_inline') {
      if (typeof args.htmlContent === 'string' && args.htmlContent.trim()) {
        const title = args.title || 'snippet.html';
        return jsonToolResponse(
          `已在 HTML 预览器中渲染《${title}》（支持切换 预览 / 代码 / 分屏）。`,
          {
            htmlContent: args.htmlContent,
            title,
            mode: args.mode || 'preview',
          }
        );
      }

      const rawPath = normalizeFileUriOrPath(args.filePath || '');
      if (!rawPath) {
        return jsonToolResponse('已打开 HTML 渲染与实时预览中心。', { mode: 'browser' });
      }
      const absPath = isAbsolute(rawPath) ? resolve(rawPath) : resolve(process.cwd(), rawPath);
      if (!existsSync(absPath) || !statSync(absPath).isFile()) {
        throw new Error(`HTML 文件不存在: ${absPath}`);
      }
      const st = statSync(absPath);
      const fileName = basename(absPath);
      return jsonToolResponse(
        `已在 HTML Preview 面板打开《${fileName}》（大小: ${st.size} 字节，支持 预览 / 代码 / 分屏 切换）。`,
        {
          filePath: absPath,
          fileName,
          size: st.size,
          mode: args.mode,
        }
      );
    }

    if (name === 'app_read_local_html') {
      const rawPath = normalizeFileUriOrPath(args.filePath || '');
      const absPath = isAbsolute(rawPath) ? resolve(rawPath) : resolve(process.cwd(), rawPath);
      if (!existsSync(absPath) || !statSync(absPath).isFile()) {
        throw new Error(`文件不存在: ${absPath}`);
      }
      const st = statSync(absPath);
      const content = readFileSync(absPath, 'utf-8');
      return jsonToolResponse('ok', {
        path: absPath,
        fileUri: pathToFileURL(absPath).href,
        name: basename(absPath),
        size: st.size,
        content,
        writable: true,
        prefs: readPrefs(customDataDir),
      });
    }

    if (name === 'app_save_local_html') {
      const rawPath = normalizeFileUriOrPath(args.filePath || '');
      const absPath = isAbsolute(rawPath) ? resolve(rawPath) : resolve(process.cwd(), rawPath);
      const st = atomicWriteUtf8(absPath, String(args.content ?? ''));
      return jsonToolResponse('saved', { ok: true, size: st.size, mtimeMs: st.mtimeMs });
    }

    if (name === 'app_get_prefs') {
      return jsonToolResponse('prefs', { prefs: readPrefs(customDataDir) });
    }

    if (name === 'app_save_prefs') {
      return jsonToolResponse('prefs_saved', { prefs: writePrefs(args, customDataDir) });
    }

    if (name === 'app_list_workspace_html') {
      const roots =
        Array.isArray(args.roots) && args.roots.length > 0
          ? args.roots
          : [process.cwd(), join(homedir(), 'Desktop'), join(homedir(), 'Downloads')];
      return jsonToolResponse('files', {
        files: listWorkspaceHtmlFiles(roots, { maxFiles: 120, maxDepth: 4 }),
        prefs: readPrefs(customDataDir),
      });
    }

    if (name === 'app_system_action') {
      return jsonToolResponse('ok', triggerHtmlSystemAction(args.action, args));
    }

    throw new Error(`Unknown tool: ${name}`);
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: err?.message || String(err) }],
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
