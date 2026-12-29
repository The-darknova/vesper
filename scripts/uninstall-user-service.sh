#!/usr/bin/env bash
set -euo pipefail

SYSTEMD_USER_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
SERVICE_FILE="${SYSTEMD_USER_DIR}/vesper.service"

if command -v systemctl >/dev/null 2>&1; then
  if systemctl --user list-unit-files vesper.service >/dev/null 2>&1; then
    systemctl --user disable --now vesper.service || true
  fi
fi

if [ -f "${SERVICE_FILE}" ]; then
  rm -f "${SERVICE_FILE}"
  echo "Removed ${SERVICE_FILE}."
else
  echo "No service file found at ${SERVICE_FILE}."
fi

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload || true
fi

echo "Preserved user config, database, and managed repositories."
