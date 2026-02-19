#!/usr/bin/env bash
set -euo pipefail

# Fish-only Telegram TTS worker (TypeScript + Fastify)
# - Default port: 18799 (parallel with legacy worker on 18798)
# - Auto-installs worker files if missing
# - Supports macOS (launchd) and Linux (systemd --user)
# - Supports nvm-managed Node via launcher script

PORT=${FISH_TG_TTS_PORT:-18799}
HOST=${FISH_TG_TTS_HOST:-127.0.0.1}
URL="http://${HOST}:${PORT}"

HOME_DIR="${HOME}"
OPENCLAW_DIR="${OPENCLAW_DIR:-${HOME_DIR}/.openclaw}"
WORKER_DIR="${OPENCLAW_DIR}/workspace/vc_fish_ts"
SRC_DIR="${WORKER_DIR}/src"
DIST_JS="${WORKER_DIR}/dist/server.js"
PKG_JSON="${WORKER_DIR}/package.json"
LAUNCHER_SH="${WORKER_DIR}/run-worker.sh"

OS=$(uname -s)
NODE_BIN=""
NPM_BIN=""

need_cmd() { command -v "$1" >/dev/null 2>&1 || { echo "missing cmd: $1" >&2; exit 1; }; }
need_cmd curl

health() {
  curl -fsS "${URL}/health" >/dev/null 2>&1
}

load_nvm_if_present() {
  if [ -s "${HOME_DIR}/.nvm/nvm.sh" ]; then
    # shellcheck disable=SC1090
    . "${HOME_DIR}/.nvm/nvm.sh"
    if command -v nvm >/dev/null 2>&1; then
      nvm use --silent default >/dev/null 2>&1 || nvm use --silent --lts >/dev/null 2>&1 || true
    fi
  fi
}

ask_yes_no() {
  local prompt="$1"
  local ans
  if [ -t 0 ]; then
    read -r -p "${prompt} [y/N]: " ans
    case "${ans}" in
      y|Y|yes|YES) return 0 ;;
      *) return 1 ;;
    esac
  fi
  return 1
}

install_nvm() {
  echo "[fish-telegram-tts] installing nvm..."
  curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
  load_nvm_if_present
  if command -v nvm >/dev/null 2>&1; then
    nvm install --lts >/dev/null
    nvm alias default 'lts/*' >/dev/null
    nvm use --silent default >/dev/null
  fi
}

ensure_node_runtime() {
  load_nvm_if_present

  if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
    NODE_BIN=$(command -v node)
    NPM_BIN=$(command -v npm)
    return 0
  fi

  echo "[fish-telegram-tts] node/npm not found in current env."
  echo "[fish-telegram-tts] This worker supports nvm (zsh-managed) via launcher script."

  if ask_yes_no "nvm not found or inactive. Install nvm now?"; then
    install_nvm
  fi

  load_nvm_if_present
  if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
    NODE_BIN=$(command -v node)
    NPM_BIN=$(command -v npm)
    return 0
  fi

  cat >&2 <<MSG
[fish-telegram-tts] node/npm still unavailable.

If you use nvm + zsh, run once in your shell and retry:
  source ~/.nvm/nvm.sh
  nvm install --lts
  nvm alias default 'lts/*'

Then re-run:
  bash ${0}
MSG
  exit 1
}

ensure_worker_files() {
  mkdir -p "${SRC_DIR}"

  cat >"${PKG_JSON}" <<'JSON'
{
  "name": "fish-telegram-tts-worker",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "start": "node dist/server.js"
  },
  "dependencies": {
    "fastify": "^5.0.0"
  },
  "devDependencies": {
    "typescript": "^5.6.3",
    "@types/node": "^22.10.1"
  }
}
JSON

  cat >"${WORKER_DIR}/tsconfig.json" <<'JSON'
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "dist",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
JSON

  cat >"${SRC_DIR}/server.ts" <<'TS'
import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const host = process.env.FISH_TG_TTS_HOST || '127.0.0.1';
const port = Number(process.env.FISH_TG_TTS_PORT || '18799');
const fishApiKey = (process.env.FISH_API_KEY || '').trim();
const defaultRef = (process.env.FISH_REFERENCE_ID || '').trim();
const fishUrl = process.env.FISH_TTS_URL || 'https://api.fish.audio/v1/tts';

const app = Fastify({ logger: false });

app.get('/health', async () => {
  if (!fishApiKey) {
    return { ok: false, error: 'Missing FISH_API_KEY' };
  }
  return { ok: true, provider: 'fish-only-fastify', port };
});

app.post('/tts_fish', async (req, reply) => {
  if (!fishApiKey) {
    reply.code(500);
    return { ok: false, error: 'Missing FISH_API_KEY' };
  }

  const body = (req.body || {}) as { text?: string; fishReferenceId?: string };
  const text = (body.text || '').trim();
  const fishReferenceId = (body.fishReferenceId || defaultRef || '').trim();

  if (!text) {
    reply.code(400);
    return { ok: false, error: 'Missing text' };
  }

  const payload: Record<string, unknown> = {
    text,
    format: 'opus',
    opus_bitrate: 64,
    latency: 'normal'
  };
  if (fishReferenceId) payload.reference_id = fishReferenceId;

  const res = await fetch(fishUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${fishApiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const msg = await res.text();
    reply.code(res.status || 502);
    return { ok: false, error: `Fish API error: ${msg}` };
  }

  const data = Buffer.from(await res.arrayBuffer());
  const outPath = path.join(os.tmpdir(), `fish_tg_${Date.now()}_${randomUUID()}.ogg`);
  await fs.writeFile(outPath, data);

  return { ok: true, audioPath: outPath };
});

app.listen({ host, port }).catch((err) => {
  console.error(err);
  process.exit(1);
});
TS

  cat >"${LAUNCHER_SH}" <<'SH'
#!/usr/bin/env bash
set -euo pipefail

WORKER_DIR="$(cd "$(dirname "$0")" && pwd)"

if [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1090
  . "$HOME/.nvm/nvm.sh"
  if command -v nvm >/dev/null 2>&1; then
    nvm use --silent default >/dev/null 2>&1 || nvm use --silent --lts >/dev/null 2>&1 || true
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo "node not found (nvm inactive?)" >&2
  exit 127
fi

exec node "$WORKER_DIR/dist/server.js"
SH
  chmod +x "${LAUNCHER_SH}"
}

install_node_deps() {
  (cd "${WORKER_DIR}" && "${NPM_BIN}" install --silent && "${NPM_BIN}" run build --silent)
}

setup_macos_service() {
  need_cmd launchctl

  local label="ai.openclaw.fish-telegram-tts-ts"
  local plist="${HOME_DIR}/Library/LaunchAgents/${label}.plist"

  cat >"${plist}" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${LAUNCHER_SH}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/tmp/${label}.log</string>
  <key>StandardErrorPath</key><string>/tmp/${label}.err</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string>
    <key>FISH_TG_TTS_HOST</key><string>${HOST}</string>
    <key>FISH_TG_TTS_PORT</key><string>${PORT}</string>
    <key>FISH_API_KEY</key><string>${FISH_API_KEY:-}</string>
    <key>FISH_REFERENCE_ID</key><string>${FISH_REFERENCE_ID:-}</string>
  </dict>
</dict>
</plist>
PLIST

  launchctl unload "${plist}" >/dev/null 2>&1 || true
  launchctl load "${plist}" >/dev/null 2>&1 || true
  launchctl kickstart -k "gui/$(id -u)/${label}" >/dev/null 2>&1 || true
}

setup_linux_service() {
  need_cmd systemctl

  local label="ai.openclaw.fish-telegram-tts-ts"
  local service_dir="${HOME_DIR}/.config/systemd/user"
  local service_file="${service_dir}/${label}.service"

  mkdir -p "${service_dir}"
  cat >"${service_file}" <<UNIT
[Unit]
Description=OpenClaw Fish Telegram TTS Worker (TS)
After=network-online.target

[Service]
Type=simple
Environment=FISH_TG_TTS_HOST=${HOST}
Environment=FISH_TG_TTS_PORT=${PORT}
Environment=FISH_API_KEY=${FISH_API_KEY:-}
Environment=FISH_REFERENCE_ID=${FISH_REFERENCE_ID:-}
ExecStart=/bin/bash ${LAUNCHER_SH}
Restart=always
RestartSec=2
WorkingDirectory=${WORKER_DIR}
StandardOutput=append:/tmp/${label}.log
StandardError=append:/tmp/${label}.err

[Install]
WantedBy=default.target
UNIT

  systemctl --user daemon-reload
  systemctl --user enable --now "${label}.service" >/dev/null 2>&1 || true
  systemctl --user restart "${label}.service" >/dev/null 2>&1 || true
}

echo "[fish-telegram-tts] checking health: ${URL}/health"
if health; then
  echo "[fish-telegram-tts] OK (already running)"
  exit 0
fi

ensure_node_runtime

echo "[fish-telegram-tts] installing/updating TS worker files"
ensure_worker_files
install_node_deps

case "${OS}" in
  Darwin)
    setup_macos_service
    ;;
  Linux)
    setup_linux_service
    ;;
  *)
    echo "unsupported OS: ${OS}" >&2
    exit 2
    ;;
esac

sleep 1
if health; then
  echo "[fish-telegram-tts] OK"
  exit 0
fi

cat >&2 <<MSG
[fish-telegram-tts] Worker is not healthy.

Check:
1) FISH_API_KEY is set in service env.
2) Service logs:
   - /tmp/ai.openclaw.fish-telegram-tts-ts.log
   - /tmp/ai.openclaw.fish-telegram-tts-ts.err
3) Health:
   curl -s ${URL}/health
MSG
exit 1
