import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SIDECAR_PUBLIC = join(ROOT, 'sidecars', 'viewer', 'public');
const MCP_DIST = join(ROOT, 'mcp', 'dist');

mkdirSync(SIDECAR_PUBLIC, { recursive: true });
mkdirSync(MCP_DIST, { recursive: true });

const cssPath = join(ROOT, 'src', 'styles.css');
const cssText = readFileSync(cssPath, 'utf-8');
copyFileSync(cssPath, join(SIDECAR_PUBLIC, 'styles.css'));

// 1. Bundle Sidecar frontend JS
await esbuild.build({
  entryPoints: [join(ROOT, 'src', 'sidecar-entry.js')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2022'],
  outfile: join(SIDECAR_PUBLIC, 'sidecar-bundle.js'),
});

const sidecarSize = statSync(join(SIDECAR_PUBLIC, 'sidecar-bundle.js')).size;
console.log(`[build] html sidecar-bundle.js: ${(sidecarSize / 1024).toFixed(1)} KiB`);

// 2. Bundle single-file MCP App HTML
const mcpBundle = await esbuild.build({
  entryPoints: [join(ROOT, 'src', 'mcp-app-entry.js')],
  bundle: true,
  minify: true,
  write: false,
  format: 'iife',
  target: ['es2022'],
});

const safeJs = mcpBundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const singleHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>HTML Live Preview &amp; Editor</title>
  <style>${cssText}</style>
</head>
<body>
  <div id="app"></div>
  <script>${safeJs}</script>
</body>
</html>`;

const outHtml = join(MCP_DIST, 'viewer.html');
writeFileSync(outHtml, singleHtml, 'utf-8');
const htmlSize = statSync(outHtml).size;
console.log(`[build] html mcp/dist/viewer.html: ${(htmlSize / 1024).toFixed(1)} KiB`);
if (htmlSize >= 10 * 1024 * 1024) {
  throw new Error(`HTML MCP App bundle exceeds 10 MiB limit: ${htmlSize}`);
}

// 3. Bundle MCP stdio server into a standalone zero-node_modules Node ESM file
await esbuild.build({
  entryPoints: [join(ROOT, 'mcp', 'server.mjs')],
  bundle: true,
  minify: true,
  platform: 'node',
  format: 'esm',
  target: ['node20'],
  outfile: join(MCP_DIST, 'server.mjs'),
  banner: {
    js: "import { createRequire as __agyCreateRequire } from 'node:module'; const require = __agyCreateRequire(import.meta.url);",
  },
});

const srvSize = statSync(join(MCP_DIST, 'server.mjs')).size;
console.log(`[build] html mcp/dist/server.mjs: ${(srvSize / 1024).toFixed(1)} KiB`);
