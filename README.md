# Antigravity HTML Previewer (`html-preview`)

> Interactive **HTML (`.html`, `.htm`) Live Renderer + CodeMirror 6 Editor + Split View** plugin for **Google Antigravity App (`Antigravity.app`)** and **`哈基米.app` (`antigravity-hakimi`)**.

---

## ✨ 核心特性 (Features)

1. **顶部三态一键切换：`[ 👁️ 预览 | </> 代码 | ◫ 分屏 ]`（快捷键 `Cmd/Ctrl + Shift + V`）**
   - 彻底解决 `.html` / `.htm` 只能查看代码、没有预览切换按钮的痛点。
   - **👁️ 预览模式**：点击任意 HTML 文件即刻渲染真实网页画面。
   - **`</>` 代码模式**：内置 **CodeMirror 6** 编辑器（HTML / CSS / JS 语法高亮、行号、代码折叠、`Cmd+F` 搜索替换、自动跟随宿主深浅色主题），修改后支持 **`Cmd/Ctrl + S` (`💾 保存`)** 直接写回磁盘。
   - **◫ 分屏实时预览**：左半屏改代码、右半屏 `260ms` 防抖实时热渲染（未按保存前即可通过 `<base href>` 实时解析同目录 CSS / 图片），中间分隔条支持自由拖拽。
   - **📌 默认视图偏好记忆**：点击工具栏 `📌` 按钮，可将「默认看预览」、「默认先看代码再点预览」或「默认分屏」持久化为个人习惯。

2. **双端口跨源隔离静态资源服务器 + 自动热重载（`⚡ 热重载`）**
   - 本机 Sidecar 在独立随机回环端口挂载工作区静态资源服务（与 Sidecar 控制端跨源隔离，保障安全），完美支持 `<link href="./style.css">`、`<script type="module" src="./app.js">`、相对路径图片、`fetch('./data.json')` 以及主流前端 CDN（Tailwind CSS、ECharts、Mermaid、Three.js 等）。
   - 当 AI Agent 或外部编辑器在后台修改了 `.html` 或同目录 `.css` / `.js` 文件时，预览画面自动热刷新。

3. **响应式视口、底色切换、内嵌 `>_ Console` 抽屉与浏览器联动**
   - 一键切换 **自适应宽度 / 桌面 `1280px` / 平板 `768px` / 手机 `390px`** 视口与 **浅色白底 / 深色暗底 / 透明棋盘格** 画布底色。
   - 内嵌 **`>_ Console` 监控抽屉**：自动捕获页面 `console.log` / `warn` / `error` 与未捕获运行时异常，支持一键 **「💬 发送报错给 AI」** 将错误日志直接塞入对话输入框。
   - 支持一键在 **🌐 Antigravity 内置浏览器标签页** 或 **↗ 系统默认浏览器 (Chrome / Safari)** 中打开当前本地预览服务地址。
   - **双引擎兼容 Remote SSH**：远端 SSH 窗口自动由内置 MCP App 接力预览，并支持通过宿主 `resources/write` 直接保存远端修改。

---

## 🚀 快速安装 (Quick Install)

环境要求：**Node.js >= 20**（支持 macOS / Linux）。

```bash
git clone https://github.com/Joseph2433/antigravity-html--previewer.git
cd antigravity-html--previewer

# 一键构建并安装到 ~/.gemini/config/plugins/html-preview（零运行时 node_modules 产物）
bash ./install.sh
```

### 卸载 (Uninstall)

```bash
bash ./uninstall.sh
```

---

## 🛠️ 本地开发与测试 (Development)

```bash
# 安装依赖
npm install

# 打包 Sidecar 前端、单文件 MCP App (< 1 MiB) 与无依赖 MCP Server
npm run build

# 运行自动化冒烟测试
npm test

# 同步覆盖安装到本机插件目录
npm run install:plugin
```

---

## 📁 目录结构 (Project Layout)

```text
antigravity-html--previewer/
├── plugin.json                  # Antigravity 插件清单
├── mcp_config.json              # MCP Server 启动配置
├── install.sh / uninstall.sh    # 零运行时 node_modules 原子安装与卸载脚本
├── assets/logo.svg              # 标签页与插件中心矢量图标
├── lib/html-helper.mjs          # 跨源静态目录解析、Console 桥接注入、热重载指纹与偏好持久化
├── src/                         # 统一前端源码 (CodeMirror 6 + 实时预览分屏工作台)
│   ├── html-viewer-core.js
│   ├── sidecar-entry.js
│   ├── mcp-app-entry.js
│   └── styles.css
├── sidecars/viewer/             # 本机双端口跨源隔离 Sidecar 预览服务 (file_extensions)
│   ├── sidecar.json
│   ├── main.mjs
│   └── public/index.html
├── mcp/server.mjs               # Remote SSH 与 AI 工具调用 MCP App 服务端
├── skills/html-preview/         # Agent 技能指引 (SKILL.md)
└── test/smoke.test.mjs          # Node 原生自动化测试
```

## 📄 License

[MIT](./LICENSE) © Joseph2433
