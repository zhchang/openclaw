---
name: zit-image-gen
description: Generate images (text-to-image) via Chang’s Zit API (ComfyUI-style): POST /prompt to start a job (returns prompt_id), poll GET /history/{prompt_id}, then fetch images via /view?filename=... . Use when Chang asks in natural language to 文生图/画图/生成图片/帮我画…/画一张…/生成一张… and you need to return the generated images back to chat.
---

# Zit Image Gen (text → image)

Use this skill to call Chang’s Zit API to generate images from a prompt, then send the resulting images back to the user.

## Natural language usage (recommended)

When the user says things like:

- “帮我画：……”
- “画一张……”
- “生成一张图片：……”
- “文生图：……”

Treat the remainder as the prompt.

If the user specifies a count (e.g. “来 3 张/三张”), map it to `batchSize` (clamp 1–6).

## Inputs

- Prompt text (required)
- Optional: `batchSize` (1–6), `seed`

## Endpoints (defaults)

Configured via env vars so this is portable:

- `ZIT_API_BASE` (default: `https://changs-rig.tail7024f8.ts.net`)
- Start job: `POST {ZIT_API_BASE}/prompt`
- Status: `GET {ZIT_API_BASE}/history/{jobId}`
- Image fetch: `GET {ZIT_API_BASE}/view?filename={filename}`

Optional headers:

- `ZIT_HEADERS_JSON` (JSON object string), e.g. `{"Authorization":"Bearer ..."}`

## Quick run (script)

Run the script and it will:

1. start job
2. poll until images exist
3. download images to a temp output dir
4. print local file paths (send with `message` as photos)

```bash
node ./scripts/zit_t2i.mjs \
  --prompt "一只穿太空服的猫，电影光影" \
  --batch 2
```

## What to send back

The script writes `.png` files and prints their paths. Send them back on Telegram using OpenClaw’s `message` tool (action=send, path=...).

## Editing the generation graph

The payload template is in:

- `assets/zit_prompt_template.json`

The script mutates these fields (ComfyUI graph nodes):

- `prompt['6'].inputs.text` → user prompt
- `prompt['3'].inputs.seed` → seed
- `prompt['13'].inputs.batch_size` → batch size
- `prompt['9'].inputs.filename_prefix` → date-hour prefix

If your ComfyUI graph changes, update the template + the node ids above.
