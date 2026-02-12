#!/usr/bin/env bash
set -euo pipefail

# Fish-only Telegram TTS worker (lazy install / self-heal)
# - Port: 18798
# - Requires: FISH_API_KEY in the worker LaunchAgent env

PORT=${FISH_TG_TTS_PORT:-18798}
HOST=${FISH_TG_TTS_HOST:-127.0.0.1}
URL="http://${HOST}:${PORT}"

HOME_DIR="${HOME}"
OPENCLAW_DIR="${OPENCLAW_DIR:-${HOME_DIR}/.openclaw}"

WORKER_DIR="${OPENCLAW_DIR}/workspace/vc_fish"
WORKER_PY="${WORKER_DIR}/fish_worker.py"

PLIST_DST="${HOME_DIR}/Library/LaunchAgents/ai.openclaw.fish-telegram-tts.plist"
LABEL="ai.openclaw.fish-telegram-tts"

need_cmd() { command -v "$1" >/dev/null 2>&1 || { echo "missing cmd: $1" >&2; exit 1; }; }
need_cmd curl
need_cmd launchctl
need_cmd python3
need_cmd /usr/libexec/PlistBuddy

health() {
  curl -fsS "${URL}/health" >/dev/null 2>&1
}

read_plist_fish_key() {
  if [ ! -f "${PLIST_DST}" ]; then
    echo ""
    return 0
  fi
  /usr/libexec/PlistBuddy -c "Print :EnvironmentVariables:FISH_API_KEY" "${PLIST_DST}" 2>/dev/null || true
}

echo "[fish-telegram-tts] checking health: ${URL}/health"
if health; then
  echo "[fish-telegram-tts] OK (already running)"
  exit 0
fi

mkdir -p "${WORKER_DIR}"

echo "[fish-telegram-tts] installing/updating worker files (idempotent)"
cat >"${WORKER_PY}" <<'PY'
#!/usr/bin/env python3
"""Fish-only Telegram TTS worker.

Endpoints:
- GET /health
- POST /tts_fish  { text, fishReferenceId? } -> { audioPath, durationSec }

Output:
- Writes an .ogg file (Telegram voice note compatible if Fish returns ogg/opus).

Notes:
- Requires env var FISH_API_KEY.
"""

import json
import os
import subprocess
import tempfile
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.request import Request, urlopen
from urllib.error import HTTPError

HOST = os.environ.get("FISH_TG_TTS_HOST", "127.0.0.1")
PORT = int(os.environ.get("FISH_TG_TTS_PORT", "18798"))

FISH_API_KEY = os.environ.get("FISH_API_KEY", "").strip()
DEFAULT_REF_ID = os.environ.get("FISH_REFERENCE_ID", "").strip()

# Fish endpoint used previously in this repo's worker.
FISH_TTS_URL = os.environ.get("FISH_TTS_URL", "https://api.fish.audio/v1/tts")


def probe_duration_sec(path: str) -> float:
    try:
        res = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", path],
            capture_output=True,
            text=True,
            check=False,
        )
        if res.returncode == 0:
            v = (res.stdout or "").strip()
            if v:
                return float(v)
    except Exception:
        pass
    return 0.0


class Handler(BaseHTTPRequestHandler):
    def _json(self, code: int, obj):
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    def do_GET(self):
        if self.path == "/health":
            if not FISH_API_KEY:
                return self._json(503, {"ok": False, "error": "Missing FISH_API_KEY"})
            return self._json(200, {"ok": True, "provider": "fish-only", "port": PORT})
        return self._json(404, {"ok": False, "error": "not_found"})

    def do_POST(self):
        if self.path != "/tts_fish":
            return self._json(404, {"ok": False, "error": "not_found"})

        if not FISH_API_KEY:
            return self._json(500, {"ok": False, "error": "Missing FISH_API_KEY"})

        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except Exception:
            return self._json(400, {"ok": False, "error": "Invalid JSON"})

        text = (payload.get("text") or "").strip()
        ref_id = (payload.get("fishReferenceId") or DEFAULT_REF_ID or "").strip()

        if not text:
            return self._json(400, {"ok": False, "error": "Missing text"})

        # Ask Fish for opus; expect ogg/opus bytes.
        req_data = {
            "text": text,
            "reference_id": ref_id or None,
            "format": "opus",
            "opus_bitrate": 64,
            "latency": "normal",
        }

        req = Request(
            FISH_TTS_URL,
            data=json.dumps(req_data, ensure_ascii=False).encode("utf-8"),
            headers={
                "Authorization": f"Bearer {FISH_API_KEY}",
                "Content-Type": "application/json",
            },
            method="POST",
        )

        try:
            with urlopen(req, timeout=60) as resp:
                audio = resp.read()
        except HTTPError as e:
            try:
                msg = e.read().decode("utf-8", errors="ignore")
            except Exception:
                msg = str(e)
            return self._json(e.code or 502, {"ok": False, "error": f"Fish API error: {msg}"})
        except Exception as e:
            return self._json(502, {"ok": False, "error": f"Fish API error: {e}"})

        out_path = os.path.join(tempfile.gettempdir(), f"fish_tg_{int(time.time()*1000)}.ogg")
        with open(out_path, "wb") as f:
            f.write(audio)

        dur = probe_duration_sec(out_path)
        return self._json(200, {"ok": True, "audioPath": out_path, "durationSec": dur})


if __name__ == "__main__":
    HTTPServer((HOST, PORT), Handler).serve_forever()
PY
chmod +x "${WORKER_PY}"

# Install/update LaunchAgent plist
CUR_PATH="${PATH}:/usr/local/bin:/opt/homebrew/bin"
CUR_FISH_KEY="${FISH_API_KEY:-}"
# Prefer explicit env; otherwise migrate default voice from legacy voicechain plist if present.
CUR_FISH_REF="${FISH_REFERENCE_ID:-}"
LEGACY_PLIST="${HOME_DIR}/Library/LaunchAgents/ai.openclaw.voicechain.plist"
if [ -z "${CUR_FISH_REF}" ] && [ -f "${LEGACY_PLIST}" ]; then
  CUR_FISH_REF=$(/usr/libexec/PlistBuddy -c "Print :EnvironmentVariables:FISH_REFERENCE_ID" "${LEGACY_PLIST}" 2>/dev/null || true)
fi

cat >"${PLIST_DST}" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/env</string>
    <string>python3</string>
    <string>${WORKER_PY}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/tmp/${LABEL}.log</string>
  <key>StandardErrorPath</key><string>/tmp/${LABEL}.err</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PYTHONUNBUFFERED</key><string>1</string>
    <key>PATH</key><string>${CUR_PATH}</string>
    <key>FISH_TG_TTS_HOST</key><string>${HOST}</string>
    <key>FISH_TG_TTS_PORT</key><string>${PORT}</string>
    <key>FISH_API_KEY</key><string>${CUR_FISH_KEY}</string>
    <key>FISH_REFERENCE_ID</key><string>${CUR_FISH_REF}</string>
  </dict>
</dict>
</plist>
PLIST

# Start/restart service
launchctl unload "${PLIST_DST}" >/dev/null 2>&1 || true
launchctl load "${PLIST_DST}" >/dev/null 2>&1 || true
launchctl kickstart -k "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true

sleep 1

# If the service still isn't healthy, print actionable config instructions.
if health; then
  echo "[fish-telegram-tts] OK"
  exit 0
fi

PLIST_KEY=$(read_plist_fish_key)
if [ -z "${PLIST_KEY}" ]; then
  cat >&2 <<MSG
[fish-telegram-tts] Worker is not healthy.

Most likely: FISH_API_KEY is missing.

Fix:
1) Edit worker LaunchAgent plist:
   ${PLIST_DST}
2) Set EnvironmentVariables -> FISH_API_KEY to your Fish key.
3) Restart the worker:
   launchctl kickstart -k gui/$(id -u)/${LABEL}
4) Verify:
   curl -s ${URL}/health

Logs:
- /tmp/${LABEL}.err
- /tmp/${LABEL}.log
MSG
  exit 1
fi

cat >&2 <<MSG
[fish-telegram-tts] Worker is not healthy.

FISH_API_KEY appears to be set in the plist, so check logs:
- /tmp/${LABEL}.err
- /tmp/${LABEL}.log
and verify Fish API availability.
MSG
exit 2
