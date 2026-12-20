import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, platform } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const CLAIMED_HTML_EXTENSIONS = ['.html', '.htm'];

const SKIP_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  '.next',
  '.nuxt',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
]);

export const STATIC_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

export const CONSOLE_BRIDGE_SCRIPT = `<script data-agy-html-preview-bridge="1">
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
  window.addEventListener('DOMContentLoaded', function() {
    post('meta', { title: document.title || '', href: location.href });
  });
})();
</script>`;

export function injectPreviewEnhancements(htmlText, { baseHref = '', injectBridge = true } = {}) {
  let out = String(htmlText ?? '');
  const hasBase = /<base\s/i.test(out);
  const tagsToInject =
    (baseHref && !hasBase ? `<base href="${baseHref.replace(/"/g, '&quot;')}">` : '') +
    (injectBridge ? CONSOLE_BRIDGE_SCRIPT : '');

  if (!tagsToInject) return out;

  const headMatch = out.match(/<head(?:\s[^>]*)?>/i);
  if (headMatch && headMatch.index !== undefined) {
    const insertPos = headMatch.index + headMatch[0].length;
    return out.slice(0, insertPos) + tagsToInject + out.slice(insertPos);
  }
  const htmlMatch = out.match(/<html(?:\s[^>]*)?>/i);
  if (htmlMatch && htmlMatch.index !== undefined) {
    const insertPos = htmlMatch.index + htmlMatch[0].length;
    return out.slice(0, insertPos) + `<head>${tagsToInject}</head>` + out.slice(insertPos);
  }
  return tagsToInject + out;
}

export function normalizeFileUriOrPath(input) {
  if (!input || typeof input !== 'string') return '';
  let trimmed = input.trim();
  if (trimmed.startsWith('file://')) {
    try {
      const u = new URL(trimmed);
      trimmed = decodeURIComponent(u.pathname);
    } catch {
      trimmed = decodeURIComponent(trimmed.replace(/^file:\/\//i, ''));
    }
  } else if (trimmed.startsWith('~/')) {
    trimmed = join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function getPrefsFilePath(customDataDir) {
  const dir = customDataDir || join(homedir(), '.gemini', 'antigravity', 'html_preview_data');
  mkdirSync(dir, { recursive: true });
  return join(dir, 'prefs.json');
}

const DEFAULT_PREFS = {
  defaultMode: 'preview', // 'preview' | 'code' | 'split'
  autoReload: true,
  backdrop: 'auto', // 'auto' | 'light' | 'dark' | 'checker'
};

export function readPrefs(customDataDir) {
  try {
    const p = getPrefsFilePath(customDataDir);
    if (!existsSync(p)) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(readFileSync(p, 'utf-8'));
    return {
      defaultMode: ['preview', 'code', 'split'].includes(parsed.defaultMode)
        ? parsed.defaultMode
        : DEFAULT_PREFS.defaultMode,
      autoReload: typeof parsed.autoReload === 'boolean' ? parsed.autoReload : true,
      backdrop: ['auto', 'light', 'dark', 'checker'].includes(parsed.backdrop)
        ? parsed.backdrop
        : 'auto',
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function writePrefs(patch, customDataDir) {
  const next = { ...readPrefs(customDataDir), ...patch };
  const p = getPrefsFilePath(customDataDir);
  const tmp = `${p}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf-8');
  renameSync(tmp, p);
  return next;
}

export function atomicWriteUtf8(filePath, content) {
  const abs = resolve(filePath);
  const dir = dirname(abs);
  const tmp = join(dir, `.${basename(abs)}.agy-tmp-${process.pid}-${Date.now()}`);
  writeFileSync(tmp, content, 'utf-8');
  renameSync(tmp, abs);
  return statSync(abs);
}

/**
 * Compute a lightweight watch stamp covering the target HTML file AND immediate sibling
 * CSS/JS assets (1 level deep) so editing `./style.css` or `./app.js` also triggers hot-reload!
 */
export function computeHtmlWatchStamp(absFilePath) {
  const st = statSync(absFilePath);
  let maxMtime = Math.floor(st.mtimeMs);
  let totalCheck = st.size;
  const parentDir = dirname(absFilePath);
  try {
    const entries = readdirSync(parentDir, { withFileTypes: true }).slice(0, 60);
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = join(parentDir, e.name);
      if (e.isFile()) {
        const ext = extname(e.name).toLowerCase();
        if (['.css', '.js', '.mjs', '.json', '.svg'].includes(ext)) {
          const s = statSync(full);
          if (s.mtimeMs > maxMtime) maxMtime = Math.floor(s.mtimeMs);
          totalCheck += s.size;
        }
      } else if (e.isDirectory() && ['css', 'js', 'styles', 'scripts', 'assets', 'src'].includes(e.name.toLowerCase())) {
        const subEntries = readdirSync(full, { withFileTypes: true }).slice(0, 30);
        for (const se of subEntries) {
          if (!se.isFile()) continue;
          const s = statSync(join(full, se.name));
          if (s.mtimeMs > maxMtime) maxMtime = Math.floor(s.mtimeMs);
          totalCheck += s.size;
        }
      }
    }
  } catch {}
  return `${maxMtime}:${totalCheck}`;
}

/**
 * Pick the safest mount root for serving relative assets of `absFilePath`:
 * If `absFilePath` is inside one of the active workspace roots, mount that workspace root
 * (so root-relative or `../assets/...` links within the project resolve cleanly);
 * otherwise mount the file's immediate parent directory.
 */
export function resolveBestMountRoot(absFilePath, workspaceUris = []) {
  const realFile = realpathSync(absFilePath);
  for (const raw of workspaceUris) {
    const wsPath = normalizeFileUriOrPath(raw);
    if (!wsPath) continue;
    try {
      const realWs = realpathSync(wsPath);
      const prefix = realWs.endsWith(sep) ? realWs : realWs + sep;
      if (realFile.startsWith(prefix)) {
        return realWs;
      }
    } catch {}
  }
  return dirname(realFile);
}

export function computeMountId(mountRoot) {
  return createHash('sha256').update(mountRoot).digest('hex').slice(0, 20);
}

export function listWorkspaceHtmlFiles(workspaceInputs = [], { maxFiles = 160, maxDepth = 5 } = {}) {
  const roots = [];
  for (const raw of workspaceInputs) {
    const p = normalizeFileUriOrPath(raw);
    if (!p) continue;
    try {
      if (existsSync(p) && statSync(p).isDirectory()) {
        roots.push(resolve(p));
      }
    } catch {}
  }

  const found = [];
  const seen = new Set();

  function walk(dir, rootDir, depth) {
    if (depth > maxDepth || found.length >= maxFiles * 3) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const name = entry.name;
      if (!name || name.startsWith('.')) continue;
      const full = join(dir, name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue;
        walk(full, rootDir, depth + 1);
      } else if (entry.isFile()) {
        const ext = extname(name).toLowerCase();
        if (ext !== '.html' && ext !== '.htm') continue;
        if (seen.has(full)) continue;
        seen.add(full);
        try {
          const st = statSync(full);
          found.push({
            path: full,
            name,
            relPath:
              roots.length > 1
                ? `${basename(rootDir)}/${relative(rootDir, full)}`
                : relative(rootDir, full),
            ext,
            size: st.size,
            mtimeMs: st.mtimeMs,
          });
        } catch {}
      }
    }
  }

  for (const r of roots) {
    walk(r, r, 0);
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, maxFiles);
}

export function triggerHtmlSystemAction(action, { filePath, url } = {}) {
  if (platform() !== 'darwin') {
    throw new Error('系统打开操作当前仅支持 macOS');
  }
  if (action === 'open-browser') {
    const target = url || (filePath ? resolve(normalizeFileUriOrPath(filePath)) : '');
    if (!target) throw new Error('缺少需要打开的 URL 或文件路径');
    const child = spawn('/usr/bin/open', [target], { detached: true, stdio: 'ignore' });
    child.unref();
    return { ok: true };
  }
  if (action === 'reveal') {
    const abs = resolve(normalizeFileUriOrPath(filePath));
    if (!existsSync(abs)) throw new Error(`文件不存在: ${abs}`);
    const child = spawn('/usr/bin/open', ['-R', abs], { detached: true, stdio: 'ignore' });
    child.unref();
    return { ok: true };
  }
  throw new Error(`未知系统操作: ${action}`);
}
