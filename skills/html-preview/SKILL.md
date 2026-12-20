---
name: html-preview
description: Render, preview, and edit HTML (.html, .htm) files or raw HTML snippets with a live Preview / Code / Split view switcher, relative CSS/JS asset server, responsive viewports, and console inspector. Use whenever the user wants to preview an HTML page, prototype, or web UI inside Antigravity or Hakimi.
---

# HTML Live Preview & Editor

This plugin upgrades `.html` and `.htm` viewing across **Antigravity.app** and **哈基米.app**:

1. **Automatic File Viewer Interception with `[ 👁️ 预览 | </> 代码 | ◫ 分屏 ]` Switcher**:
   - Clicking any `.html` or `.htm` file in the file tree, `Cmd+P`, Overview, or chat `file://` link opens the interactive HTML viewer with one-click **预览 (Preview)**, **代码 (CodeMirror 6 Editor + `Cmd+S` Save)**, and **分屏 (Split Live Hot-Preview)** buttons (`Cmd/Ctrl+Shift+V` shortcut).
   - On local windows, the Sidecar mounts an isolated local HTTP asset server so relative `./style.css`, `./app.js`, ES modules, and images work seamlessly and hot-reload automatically when files change on disk.
2. **Agent-Driven HTML Preview**:
   - Call `preview_html_document` (`html-preview_viewer`) with `{"filePath": "/abs/path/to/index.html", "mode": "split"}` (or `{"htmlContent": "<!DOCTYPE html>...", "title": "demo.html"}`) to open the side-panel viewer.
   - Call `preview_html_inline` to embed an interactive HTML preview + code switcher directly inline in the conversation.
   - Surface `[HTML Preview](sidecar://html-preview/viewer/)` to open the workspace HTML browser & live scratchpad.
