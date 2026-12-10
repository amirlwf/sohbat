#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
LIVEKIT_BIN="${LIVEKIT_BIN:-${PROJECT_ROOT}/.tools/livekit/livekit-server}"
LIVEKIT_CONFIG="${LIVEKIT_CONFIG:-${SCRIPT_DIR}/livekit.local.yaml}"

if [[ ! -x "${LIVEKIT_BIN}" ]]; then
  cat <<'EOF'
LiveKit server binary was not found.

Expected path:
  .tools/livekit/livekit-server

Install the official LiveKit server release for your OS and CPU from:
  https://github.com/livekit/livekit/releases

For Linux x86_64, download the linux_amd64 tar.gz asset, verify it with
checksums.txt from the same release, extract it, and place livekit-server at
the expected path above. Then run this script again.

This script is for localhost testing only. It does not deploy anything.
EOF
  exit 1
fi

if [[ ! -f "${LIVEKIT_CONFIG}" ]]; then
  echo "LiveKit local config was not found: ${LIVEKIT_CONFIG}" >&2
  exit 1
fi

echo "Starting LiveKit for SohBat localhost testing..."
echo "WebSocket URL: ws://127.0.0.1:7880"
echo "Config: ${LIVEKIT_CONFIG}"
exec "${LIVEKIT_BIN}" --config "${LIVEKIT_CONFIG}" --bind 127.0.0.1
