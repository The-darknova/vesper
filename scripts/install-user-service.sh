#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMPLATE_FILE="${PROJECT_DIR}/scripts/vesper.service.template"

CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/vesper"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/vesper"
SYSTEMD_USER_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
USER_ENV_FILE="${CONFIG_DIR}/env"
SERVICE_FILE="${SYSTEMD_USER_DIR}/vesper.service"
DEFAULT_REPOS_DIR="${HOME}/vesper-repos"

if [ ! -f "${PROJECT_DIR}/dist/server/index.js" ]; then
  echo "Error: ${PROJECT_DIR}/dist/server/index.js not found. Run 'make build' first." >&2
  exit 1
fi

NODE_BIN="$(command -v node)"
if [ -z "${NODE_BIN}" ]; then
  echo "Error: node binary not found in PATH." >&2
  exit 1
fi

mkdir -p "${CONFIG_DIR}" "${DATA_DIR}" "${SYSTEMD_USER_DIR}" "${DEFAULT_REPOS_DIR}"
chmod 700 "${CONFIG_DIR}" "${DATA_DIR}"

if [ ! -f "${USER_ENV_FILE}" ]; then
  cat > "${USER_ENV_FILE}" <<EOF
PORT=3001
VESPER_HOST=127.0.0.1
VESPER_DB_PATH=${DATA_DIR}/vesper.db
VESPER_REPOS_DIR=${DEFAULT_REPOS_DIR}
VESPER_GH_BIN=gh
VESPER_AGENT_BIN=
GIT_BIN=git
VESPER_GIT_AUTHOR_NAME=
VESPER_GIT_AUTHOR_EMAIL=
VESPER_DESKTOP_NOTIFICATIONS=false
EOF
  chmod 600 "${USER_ENV_FILE}"
  echo "Created ${USER_ENV_FILE} (mode 600)."
else
  echo "Preserving existing ${USER_ENV_FILE}."
fi

"${NODE_BIN}" -e '
const fs = require("node:fs");
const [templateFile, serviceFile, nodeBin, projectDir, userEnvFile, pathEnv] = process.argv.slice(1);
const content = fs.readFileSync(templateFile, "utf8")
  .replaceAll("__NODE_BIN__", nodeBin)
  .replaceAll("__PROJECT_DIR__", projectDir)
  .replaceAll("__USER_ENV_FILE__", userEnvFile)
  .replaceAll("__PATH__", pathEnv.replaceAll("\\", "\\\\").replaceAll("\"", "\\\""));
fs.writeFileSync(serviceFile, content, "utf8");
' "${TEMPLATE_FILE}" "${SERVICE_FILE}" "${NODE_BIN}" "${PROJECT_DIR}" "${USER_ENV_FILE}" "${PATH}"

echo "Installed ${SERVICE_FILE}."

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload
  echo ""
  echo "To start and enable Vesper under your user account:"
  echo "  systemctl --user enable --now vesper"
  echo "  journalctl --user -u vesper -f"
else
  echo "Note: systemctl not found; start Vesper manually with:"
  echo "  node ${PROJECT_DIR}/dist/server/index.js"
fi
