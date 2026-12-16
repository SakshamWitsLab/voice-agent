#!/usr/bin/env bash
# Runs the voice service (:8787) and the Vite studio (:5173) together.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER="$ROOT/server"
WEB="$ROOT/web"

if [ ! -x "$SERVER/.venv/bin/uvicorn" ]; then
  echo "→ creating server venv and installing dependencies"
  python3 -m venv "$SERVER/.venv"
  "$SERVER/.venv/bin/pip" install -q -r "$SERVER/requirements.txt"
fi

if [ ! -d "$WEB/node_modules" ]; then
  echo "→ installing web dependencies"
  (cd "$WEB" && npm install --no-fund --no-audit)
fi

if [ ! -f "$ROOT/.env" ]; then
  cp "$ROOT/.env.example" "$ROOT/.env"
  echo "→ created .env from .env.example (add provider keys there)"
fi

cleanup() {
  trap - EXIT INT TERM
  kill 0 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "→ api   http://127.0.0.1:8787"
echo "→ studio http://127.0.0.1:5173"
(cd "$SERVER" && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8787 --reload) &
(cd "$WEB" && npm run dev -- --host 127.0.0.1) &
wait
