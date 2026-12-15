#!/usr/bin/env bash
# Codespaces/devcontainer setup for Alphashri.
# Main app lives in stock-screener-ui/ (SolidJS+Vite UI on :5173, FastAPI on :8765).
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH"

# uv (Python envs) — recommended by stock-screener-ui/README.md
if ! command -v uv >/dev/null 2>&1; then
  echo "==> Installing uv"
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$PATH"
fi

# Bun (frontend package manager; bun.lock is committed) — fall back to npm if unavailable
if ! command -v bun >/dev/null 2>&1; then
  echo "==> Installing bun"
  curl -fsSL https://bun.sh/install | bash || echo "WARNING: bun install failed, will use npm"
  export PATH="$HOME/.bun/bin:$PATH"
fi

cd "$(dirname "$0")/../stock-screener-ui"

# Python: .venv with 3.12 (see .python-version), deps from api/requirements.txt
if [ ! -x .venv/bin/python ]; then
  echo "==> Creating .venv (Python 3.12)"
  uv venv --python 3.12 .venv
fi

# uv's rustls X25519MLKEM768 ClientHello (~1.5 KB) can hang to Fastly (PyPI)
# on some Codespace/Azure egress paths; probe uv itself and fall back to the
# Aliyun mirror only on failure -- the mirror is not the permanent default.
uv_probe_pypi_or_mirror_fallback() {
  if ! UV_HTTP_RETRIES=0 timeout 30 uv pip install --python .venv/bin/python --dry-run --no-cache packaging >/dev/null 2>&1; then
    echo "WARNING: uv->PyPI probe failed (MLKEM768/Fastly hang?); overriding UV_DEFAULT_INDEX=${UV_DEFAULT_INDEX:-<unset>} with Aliyun mirror for this install (UV_DEFAULT_INDEX=https://mirrors.aliyun.com/pypi/simple)"
    export UV_DEFAULT_INDEX=https://mirrors.aliyun.com/pypi/simple
  else
    echo "==> uv->PyPI probe OK; keeping index unchanged (UV_DEFAULT_INDEX=${UV_DEFAULT_INDEX:-https://pypi.org/simple})"
  fi
}
uv_probe_pypi_or_mirror_fallback

echo "==> Installing backend dependencies"
# Mirror CI (.github/workflows/test.yml): `preciz` pins a git ref (cli-sdk)
# that no longer exists upstream and nothing imports it (stock-screener-ui/
# AGENTS.md), so install from a filtered copy. pandas-ta is only declared in
# the ROOT requirements.txt, but trading/indicators/_engine.py imports it.
# httpx is imported by upstox_trader/brokers but declared in neither file.
filtered="$(mktemp)"
grep -vE '^(tradingview-screener|preciz)' api/requirements.txt > "$filtered" || true
uv pip install --python .venv/bin/python -r "$filtered"
rm -f "$filtered"
uv pip install --python .venv/bin/python 'pandas-ta==0.4.71b0' httpx

# Frontend dependencies
echo "==> Installing frontend dependencies"
if command -v bun >/dev/null 2>&1; then
  bun install
else
  npm install
fi

# Local env (never committed)
if [ ! -f .env ]; then
  echo "==> Creating .env from .env.example (fill in real secrets: Upstox/OpenRouter/etc.)"
  cp .env.example .env
  # Force same-origin dev URLs (src/api/config.ts): an absolute localhost
  # VITE_API_BASE_URL makes the Codespaces browser call its own localhost:8765
  # cross-origin instead of going through the Vite proxy on :5173.
  sed -i.bak '/^VITE_API_BASE_URL=/d; /^VITE_WS_BASE_URL=/d' .env && rm -f .env.bak
  if command -v openssl >/dev/null 2>&1; then
    secret="$(openssl rand -hex 32)"
    # macOS/Linux portable in-place edit
    sed -i.bak "s|^BACKEND_JWT_SECRET=.*|BACKEND_JWT_SECRET=${secret}|" .env && rm -f .env.bak
  fi
fi

# Fresh DBs ship with no users and predate some model columns: migrate, then
# seed the QA login (qa@test.com / qa123). Non-fatal — registration still works.
echo "==> Applying DB migrations and seeding QA user"
.venv/bin/python -m alembic upgrade head || echo "WARNING: alembic upgrade failed — QA seed may fail"
.venv/bin/python scripts/seed_qa_data.py || echo "WARNING: QA seed failed — rerun scripts/seed_qa_data.py manually"

echo ""
echo "Alphashri ready:"
echo "  cd stock-screener-ui && ./start.sh start  # API :8765 + UI :5173 (both forwarded)"
echo "  ./start.sh dev                            # foreground, hot reload"
echo "  Ports 5173 / 8765 are forwarded automatically in Codespaces."
