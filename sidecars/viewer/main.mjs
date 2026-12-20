import { createServer } from 'node:http';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import {
  STATIC_MIME_TYPES,
  atomicWriteUtf8,
  computeHtmlWatchStamp,
  computeMountId,
  injectPreviewEnhancements,
  listWorkspaceHtmlFiles,
  normalizeFileUriOrPath,
  readPrefs,
  resolveBestMountRoot,
  triggerHtmlSystemAction,
  writePrefs,
} from '../../lib/html-helper.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, 'public');

// mountId -> realMountRootDir
const activeMounts = new Map();

function registerMountRoot(mountRoot) {
  const realRoot = realpathSync(mountRoot);
  const id = computeMountId(realRoot);
  activeMounts.set(id, realRoot);
  return id;
}

/**
 * Isolated cross-origin loopback static server (`127.0.0.1:<ephemeral>`) dedicated to
 * rendering previewed HTML files and their sibling CSS/JS/images/fonts/modules without
 * sharing origin with the authenticated Sidecar control frame.
 */
function startIsolatedPreviewAssetServer() {
  return new Promise((resolvePromise, rejectPromise) => {
    const srv = createServer((req, res) => {
      const corsHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      };

      if (req.method === 'OPTIONS') {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, corsHeaders);
        res.end('Method Not Allowed');
        return;
      }

      try {
        const parsed = new URL(req.url || '/', 'http://127.0.0.1');
        const parts = parsed.pathname.split('/').filter(Boolean);
        // Expected route: /m/<mountId>/<relPath...>
        if (parts[0] !== 'm' || !parts[1]) {
          res.writeHead(404, corsHeaders);
          res.end('Not Found');
          return;
        }
        const mountId = parts[1];
        const mountRoot = activeMounts.get(mountId);
        if (!mountRoot) {
          res.writeHead(404, corsHeaders);
          res.end('Mount expired');
          return;
        }

        const relDecoded = parts
          .slice(2)
          .map((seg) => decodeURIComponent(seg))
          .join(sep);
        let candidate = resolve(mountRoot, relDecoded || 'index.html');
        if (existsSync(candidate) && statSync(candidate).isDirectory()) {
          candidate = join(candidate, 'index.html');
        }
        if (!existsSync(candidate) || !statSync(candidate).isFile()) {
          res.writeHead(404, { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(`404 Not Found: ${relDecoded}`);
          return;
        }

        const realCandidate = realpathSync(candidate);
        const rootPrefix = mountRoot.endsWith(sep) ? mountRoot : mountRoot + sep;
        if (realCandidate !== mountRoot && !realCandidate.startsWith(rootPrefix)) {
          res.writeHead(403, corsHeaders);
          res.end('Forbidden');
          return;
        }

        const ext = extname(realCandidate).toLowerCase();
        const contentType = STATIC_MIME_TYPES[ext] || 'application/octet-stream';

        if ((ext === '.html' || ext === '.htm') && parsed.searchParams.get('bridge') === '1') {
          const rawHtml = readFileSync(realCandidate, 'utf-8');
          const enhanced = injectPreviewEnhancements(rawHtml, { injectBridge: true });
          res.writeHead(200, { ...corsHeaders, 'Content-Type': contentType });
          res.end(req.method === 'HEAD' ? undefined : enhanced);
          return;
        }

        const buf = readFileSync(realCandidate);
        res.writeHead(200, { ...corsHeaders, 'Content-Type': contentType });
        res.end(req.method === 'HEAD' ? undefined : buf);
      } catch (err) {
        res.writeHead(500, { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(err?.message || 'Internal Server Error');
      }
    });

    srv.on('error', rejectPromise);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      console.log(`[html-preview] isolated asset server listening on 127.0.0.1:${addr.port}`);
      resolvePromise(addr.port);
    });
  });
}

const assetPort = await startIsolatedPreviewAssetServer();
const app = new SidecarApp();

function resolveValidatedHtmlPath(rawParam) {
  const normalized = normalizeFileUriOrPath(rawParam);
  if (!normalized || !isAbsolute(normalized)) {
    throw new Error('需要有效的本地文件绝对路径');
  }
  const abs = resolve(normalized);
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    throw new Error(`HTML 文件不存在: ${abs}`);
  }
  return abs;
}

function buildPreviewUrls(absFilePath, workspaceUris = []) {
  const realFile = realpathSync(absFilePath);
  const mountRoot = resolveBestMountRoot(realFile, workspaceUris);
  const mountId = registerMountRoot(mountRoot);
  const relSys = relative(mountRoot, realFile);
  const relPosix = relSys
    .split(sep)
    .map((s) => encodeURIComponent(s))
    .join('/');
  const relDirSys = relative(mountRoot, dirname(realFile));
  const relDirPosix = relDirSys
    ? relDirSys
        .split(sep)
        .filter(Boolean)
        .map((s) => encodeURIComponent(s))
        .join('/') + '/'
    : '';

  const cleanUrl = `http://127.0.0.1:${assetPort}/m/${mountId}/${relPosix}`;
  const iframeUrl = `${cleanUrl}?bridge=1`;
  const baseHref = `http://127.0.0.1:${assetPort}/m/${mountId}/${relDirPosix}`;
  return { cleanUrl, iframeUrl, baseHref, mountRoot };
}

app.page('/', () => {
  return new Response(readFileSync(join(PUBLIC_DIR, 'index.html'), 'utf-8'), {
    contentType: 'text/html; charset=utf-8',
    headers: { 'Cache-Control': 'no-cache' },
  });
});

for (const assetName of ['styles.css', 'sidecar-bundle.js']) {
  const full = join(PUBLIC_DIR, assetName);
  const ext = extname(assetName).toLowerCase();
  app.page(`/static/${assetName}`, () => {
    if (!existsSync(full)) {
      return new Response('Building bundle...', { status: 503, contentType: 'text/plain; charset=utf-8' });
    }
    return new Response(readFileSync(full), {
      contentType: STATIC_MIME_TYPES[ext] || 'application/octet-stream',
      headers: { 'Cache-Control': 'no-cache' },
    });
  });
}

// Read HTML source + register isolated static asset mount
app.api(
  '/api/load',
  (data) => {
    const abs = resolveValidatedHtmlPath(data.file);
    const st = statSync(abs);
    const content = readFileSync(abs, 'utf-8');
    const wsUris = Array.isArray(data.workspaceUris) ? data.workspaceUris : [];
    const urls = buildPreviewUrls(abs, wsUris);
    return {
      path: abs,
      fileUri: pathToFileURL(abs).href,
      name: abs.split('/').pop(),
      size: st.size,
      mtimeMs: st.mtimeMs,
      watchStamp: computeHtmlWatchStamp(abs),
      content,
      writable: true,
      ...urls,
      prefs: readPrefs(),
    };
  },
  'POST'
);

// Lightweight hot-reload poll
app.api(
  '/api/poll',
  (data) => {
    const abs = resolveValidatedHtmlPath(data.file);
    const st = statSync(abs);
    return {
      mtimeMs: st.mtimeMs,
      size: st.size,
      watchStamp: computeHtmlWatchStamp(abs),
    };
  },
  'GET'
);

// Save edited HTML source back to disk
app.api(
  '/api/save',
  (data) => {
    const abs = resolveValidatedHtmlPath(data.file);
    if (typeof data.content !== 'string') {
      throw new Error('缺少需要保存的 HTML 文本内容');
    }
    const st = atomicWriteUtf8(abs, data.content);
    return {
      ok: true,
      size: st.size,
      mtimeMs: st.mtimeMs,
      watchStamp: computeHtmlWatchStamp(abs),
    };
  },
  'POST'
);

// Read/update user preferences (defaultMode: 'preview' | 'code' | 'split', autoReload, backdrop)
app.api(
  '/api/prefs',
  (data) => {
    return { prefs: writePrefs(data || {}) };
  },
  'POST'
);

app.api(
  '/api/prefs',
  () => {
    return { prefs: readPrefs() };
  },
  'GET'
);

// List workspace HTML files
app.api(
  '/api/workspace-files',
  (data) => {
    const uris = Array.isArray(data.workspaceUris) ? data.workspaceUris : [];
    return {
      files: listWorkspaceHtmlFiles(uris),
      prefs: readPrefs(),
    };
  },
  'POST'
);

// Open in system browser or reveal in Finder
app.api(
  '/api/system-action',
  (data) => {
    return triggerHtmlSystemAction(data.action, { filePath: data.file, url: data.url });
  },
  'POST'
);

app.run();
