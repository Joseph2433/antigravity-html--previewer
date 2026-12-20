#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGINS_ROOT="${ANTIGRAVITY_PLUGINS_DIR:-$HOME/.gemini/config/plugins}"
PLUGIN_NAME="html-preview"
TARGET_DIR="${PLUGINS_ROOT}/${PLUGIN_NAME}"

echo "==> [1/4] Checking Node.js & dependencies in ${REPO_DIR}..."
cd "${REPO_DIR}"
if [ ! -d "node_modules" ]; then
  if [ -f "package-lock.json" ]; then
    npm ci --no-audit --no-fund
  else
    npm install --no-audit --no-fund
  fi
fi

if [ -f "node_modules/esbuild/install.js" ] && [ ! -f "node_modules/esbuild/bin/esbuild" ]; then
  node node_modules/esbuild/install.js || true
fi

echo "==> [2/4] Building Sidecar & MCP App bundles..."
npm run build

echo "==> [3/4] Assembling zero-node_modules runtime package..."
mkdir -p "${PLUGINS_ROOT}"
STAGE_DIR="${PLUGINS_ROOT}/.${PLUGIN_NAME}.stage-$$"
rm -rf "${STAGE_DIR}"
mkdir -p \
  "${STAGE_DIR}/assets" \
  "${STAGE_DIR}/lib" \
  "${STAGE_DIR}/mcp/dist" \
  "${STAGE_DIR}/sidecars/viewer/public" \
  "${STAGE_DIR}/skills/html-preview"

cp "${REPO_DIR}/plugin.json" "${REPO_DIR}/mcp_config.json" "${REPO_DIR}/README.md" "${REPO_DIR}/LICENSE" "${STAGE_DIR}/"
cp -R "${REPO_DIR}/assets/." "${STAGE_DIR}/assets/"
cp -R "${REPO_DIR}/lib/." "${STAGE_DIR}/lib/"
cp -R "${REPO_DIR}/mcp/dist/." "${STAGE_DIR}/mcp/dist/"
cp "${REPO_DIR}/sidecars/viewer/sidecar.json" "${REPO_DIR}/sidecars/viewer/main.mjs" "${STAGE_DIR}/sidecars/viewer/"
cp -R "${REPO_DIR}/sidecars/viewer/public/." "${STAGE_DIR}/sidecars/viewer/public/"
cp -R "${REPO_DIR}/skills/html-preview/." "${STAGE_DIR}/skills/html-preview/"

echo "==> [4/4] Atomically installing to ${TARGET_DIR}..."
BACKUP_DIR="${PLUGINS_ROOT}/.${PLUGIN_NAME}.prev-$$"
if [ -e "${TARGET_DIR}" ]; then
  mv "${TARGET_DIR}" "${BACKUP_DIR}"
fi
mv "${STAGE_DIR}" "${TARGET_DIR}"
rm -rf "${BACKUP_DIR}"

echo "✔ Installed '${PLUGIN_NAME}' to ${TARGET_DIR} (works in both Antigravity.app & 哈基米.app)!"
