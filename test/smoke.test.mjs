import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CLAIMED_HTML_EXTENSIONS, injectPreviewEnhancements } from '../lib/html-helper.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

test('plugin manifest & bundled outputs are valid and under Antigravity 10 MiB limit', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'plugin.json'), 'utf-8'));
  assert.equal(manifest.name, 'html-preview');

  const sidecarBundle = join(ROOT, 'sidecars', 'viewer', 'public', 'sidecar-bundle.js');
  const mcpHtml = join(ROOT, 'mcp', 'dist', 'viewer.html');
  const mcpServer = join(ROOT, 'mcp', 'dist', 'server.mjs');

  assert.equal(existsSync(sidecarBundle), true, 'sidecar-bundle.js exists');
  assert.equal(existsSync(mcpHtml), true, 'mcp/dist/viewer.html exists');
  assert.equal(existsSync(mcpServer), true, 'mcp/dist/server.mjs exists');

  const htmlBytes = statSync(mcpHtml).size;
  assert.ok(htmlBytes > 100_000 && htmlBytes < 10 * 1024 * 1024, `viewer.html size ${htmlBytes} < 10 MiB`);
});

test('injectPreviewEnhancements injects baseHref and console bridge cleanly inside <head>', () => {
  const raw = '<!DOCTYPE html><html><head><title>Demo</title></head><body><h1>Hi</h1></body></html>';
  const enhanced = injectPreviewEnhancements(raw, {
    baseHref: 'http://127.0.0.1:12345/m/abc/',
    injectBridge: true,
  });
  assert.ok(enhanced.includes('<base href="http://127.0.0.1:12345/m/abc/">'));
  assert.ok(enhanced.includes('data-agy-html-preview-bridge="1"'));
});

test('bundled MCP stdio server exposes HTML UI resource and [.html, .htm] file entrypoint', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(ROOT, 'mcp', 'dist', 'server.mjs')],
  });
  const client = new Client({ name: 'html-smoke-test', version: '1.0.0' }, { capabilities: {} });
  await client.connect(transport);

  try {
    const { resources } = await client.listResources();
    assert.equal(resources[0].uri, 'ui://html-preview/viewer.html');
    assert.equal(resources[0].mimeType, 'text/html;profile=mcp-app');

    const { tools } = await client.listTools();
    const fileTool = tools.find((t) => t.name === 'html_file_viewer');
    assert.ok(fileTool, 'html_file_viewer registered');
    assert.deepEqual(
      fileTool._meta['com.google.antigravity/ui'].entrypoints[0].extensions,
      CLAIMED_HTML_EXTENSIONS
    );
  } finally {
    await client.close();
  }
});
