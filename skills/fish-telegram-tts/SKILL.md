---
name: fish-telegram-tts
description: Telegram voice-note STT+TTS pipeline using a local Fish-only voice worker. Use for building/maintaining Chang’s Telegram fish-only TTS/STT flow: (1) Fish TTS only (no edge/say fallbacks), (2) no RVC, (3) ensure a local TypeScript+Fastify fish worker is running on a dedicated port (install in-place if missing), (4) auto-detect macOS vs Linux and install/start with launchd or systemd user service, (5) support Chang’s default Fish styles (御姐/台湾腔/嗲腔/福建腔/甜美腔) and keep Telegram output as voice bubbles (ogg/opus).
---

# Fish Telegram TTS (fish-only)

## What this skill is for

- Ensure Telegram outbound **voice notes** (voice bubbles) are generated via **Fish TTS only**.
- Ensure inbound Telegram voice notes can be transcribed (STT) and replied to.
- Keep everything **local / tailnet**: a local HTTP worker on `127.0.0.1`.

## Canonical behavior (hard rules)

- **Fish TTS only**.
- **No fallback voices** (no `say`, no Edge voice). If Fish fails → fall back to **text-only**.
- Telegram audio must send as **voice notes** (`ogg/opus`, `asVoice=true`).
- Long replies: chunk to ~**20–30s** voice notes and send multiple bubbles.

## Fish styles / 腔调（默认支持）

This skill exists partly to make “用某个腔调发语音”变成一个稳定的、可依赖的能力。

- Style keyword → Fish `reference_id` mapping lives in:
  - `$HOME/.openclaw/settings/tts.json` (`tts.fishStyles`)

### Built-in style keywords (Chang)

- **御姐**（默认）
- **台湾腔 / 台灣腔**
- **嗲腔 / 嗲音 / 较嗲音**
- **福建腔**
- **甜美腔**

**Rule:** pick style from the **user’s input** (`userTextForTtsStyle`), not from the spoken TTS text.

### How users request styles

Examples that should trigger this skill:

- “用御姐腔发一段语音：……”
- “用甜美腔读一下这个 txt”
- “台湾腔来一段”

## On-demand worker install / ensure-running

Use `scripts/ensure_voicechain_worker_fish_only.sh` to (idempotent):

1. Check `GET http://127.0.0.1:18799/health`.
2. If not healthy:
   - Install a **TypeScript + Fastify** fish-only worker in `~/.openclaw/workspace/vc_fish_ts`
   - Build it with npm
   - Support nvm-managed Node via launcher script (service does not depend on interactive zsh profile)
   - If node/npm is missing, prompt whether to install nvm and Node LTS
   - Auto-detect OS and install/start service:
     - macOS: launchd (`ai.openclaw.fish-telegram-tts-ts`)
     - Linux: systemd user unit (`ai.openclaw.fish-telegram-tts-ts.service`)
3. Re-check `/health`.

### Run

```bash
bash "$SKILL_DIR/scripts/ensure_voicechain_worker_fish_only.sh"
# (or run from inside the skill folder)
bash ./scripts/ensure_voicechain_worker_fish_only.sh
```

## Post-install / Integration

After installing the worker, you still need to _wire OpenClaw_ to use it.

Read:

- `references/post-install.md`

## Smoke tests

### A) TTS (worker)

```bash
curl -s http://127.0.0.1:18799/health
```

### B) Telegram voice bubble end-to-end

- In Telegram DM: send `/tts audio hello` (or any short prompt that triggers voice)
- Confirm it appears as a **voice bubble** (not a file attachment)

### C) STT for Telegram voice notes

- Send a short voice note to Rose.
- Confirm transcript appears and response follows Chang’s voice rules.

## If something fails

- Worker logs: `~/Library/Logs/ai.openclaw.voicechain.log` (if configured) or use `log show`.
- Gateway logs: `~/.openclaw/logs/gateway.log` and `.err.log`.

## Notes / guardrails

- Do **not** store Fish API keys in `~/.openclaw/openclaw.json`.
- Prefer LaunchAgent env vars: `FISH_API_KEY`, `FISH_REFERENCE_ID`.
- This skill can be used in two cases:
  1. **Repair/install** the worker (when `/health` fails)
  2. **Style-critical voice** requests (“用甜美腔/台湾腔发语音”) where you want Fish style selection to be explicit and reliable
