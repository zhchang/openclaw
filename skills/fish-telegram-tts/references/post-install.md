# Post-install (wire into OpenClaw)

This skill installs and runs a **Fish-only local TypeScript+Fastify worker** (default: `127.0.0.1:18799`, so it can run in parallel with older workers).

To make OpenClaw actually _use_ it for Telegram voice replies, you must wire two places:

- Core TTS routing (`dist/tts/tts.js`)
- Chang-only `/read` command (`dist/auto-reply/reply/commands-read.js`)

> Note: These are **local integration steps**. A .skill package cannot reliably auto-modify your OpenClaw core code without your explicit approval.

## A) Configure the worker LaunchAgent

After running the ensure script, edit the worker plist and set:

- `FISH_API_KEY` (required)
- `FISH_REFERENCE_ID` (optional default voice; recommended)

Service path:

- macOS launchd plist: `$HOME/Library/LaunchAgents/ai.openclaw.fish-telegram-tts-ts.plist`
- Linux systemd user unit: `$HOME/.config/systemd/user/ai.openclaw.fish-telegram-tts-ts.service`

Restart:

```bash
# macOS
launchctl kickstart -k "gui/$(id -u)/ai.openclaw.fish-telegram-tts-ts"

# Linux
systemctl --user restart ai.openclaw.fish-telegram-tts-ts.service
```

Health check:

```bash
curl -s http://127.0.0.1:18799/health
```

## B) Wire core Telegram TTS to the Fish worker

Goal: when Telegram needs a voice note, **call the fish worker** endpoint and copy its `.ogg` output.

1. Locate the function `voiceChainWorkerTTS()` in:

- `<OPENCLAW_REPO>/dist/tts/tts.js`

2. Ensure it prefers the fish worker endpoint:

- `POST ${FISH_TG_TTS_WORKER_URL:-http://127.0.0.1:18799}/tts_fish` with JSON `{ text, fishReferenceId }`

3. Recommendation:

- Remove any legacy fallback worker code (old RVC/edge path).
- Keep Telegram policy: **no voice fallback** (if fish fails → text-only).

4. Restart Gateway:

```bash
launchctl kickstart -k "gui/$(id -u)/ai.openclaw.gateway"
```

## C) Wire `/read` to lazy-install / ensure the worker

Goal: Chang-only `/read` should ensure the worker exists before requesting audio.

1. Edit:

- `<OPENCLAW_REPO>/dist/auto-reply/reply/commands-read.js`

2. Add a helper that:

- checks `GET http://127.0.0.1:18799/health`
- if not OK, runs the ensure script:
  - default path: `$SKILL_DIR/scripts/ensure_voicechain_worker_fish_only.sh`
  - OR a configurable env var (recommended): `FISH_TG_TTS_ENSURE_SCRIPT`

3. If ensure fails, reply with an actionable message:

- “语音服务没起来（Fish worker）。请先配置 FISH_API_KEY …”

Restart Gateway afterward.

## D) Smoke tests

- Telegram: send `甜美腔发语音：你好呀` → should return a **voice bubble** (ogg/opus).
- `/read 甜美腔 我爱你呀` → should produce voice even if very short.
- `/read` + upload `.txt` → should stream voice bubbles chunk-by-chunk.
