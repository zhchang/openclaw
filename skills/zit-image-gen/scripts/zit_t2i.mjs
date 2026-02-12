#!/usr/bin/env node
/* Zit text-to-image client (ComfyUI-style)

- POST /prompt -> { prompt_id }
- Poll GET /history/{prompt_id}
- Download images via /view?filename=...

Env:
- ZIT_API_BASE (default https://changs-rig.tail7024f8.ts.net)
- ZIT_HEADERS_JSON optional JSON string of headers
*/

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import template from "../assets/zit_prompt_template.js";

const argv = process.argv.slice(2);
const getArg = (name, def) => {
  const i = argv.indexOf(name);
  if (i === -1) return def;
  return argv[i + 1] ?? def;
};
const hasArg = (name) => argv.includes(name);

const prompt = getArg("--prompt", "").trim();
if (!prompt) {
  console.error("Missing --prompt");
  process.exit(2);
}

const batchSizeRaw = Number.parseInt(getArg("--batch", "1"), 10);
const batchSize = Number.isFinite(batchSizeRaw) ? Math.min(Math.max(batchSizeRaw, 1), 6) : 1;

const seedRaw = getArg("--seed", "");
const seed = seedRaw
  ? Number.parseInt(seedRaw, 10)
  : Math.floor(Math.random() * Number.MAX_SAFE_INTEGER);

const apiBase = (process.env.ZIT_API_BASE || "https://changs-rig.tail7024f8.ts.net").replace(
  /\/$/,
  "",
);
const headers = {
  "Content-Type": "application/json",
  ...(process.env.ZIT_HEADERS_JSON ? JSON.parse(process.env.ZIT_HEADERS_JSON) : {}),
};

const now = new Date();
const datePart = [
  now.getFullYear(),
  String(now.getMonth() + 1).padStart(2, "0"),
  String(now.getDate()).padStart(2, "0"),
].join("-");
const hourPart = now.getHours();

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function buildPayload(userPrompt) {
  const payload = clone(template);
  if (!payload.prompt || typeof payload.prompt !== "object") {
    throw new Error("Prompt template missing prompt object");
  }
  if (payload.prompt["3"]?.inputs) payload.prompt["3"].inputs.seed = seed;
  if (payload.prompt["6"]?.inputs) payload.prompt["6"].inputs.text = userPrompt;
  if (payload.prompt["9"]?.inputs)
    payload.prompt["9"].inputs.filename_prefix = `${datePart}-${hourPart}`;
  if (payload.prompt["13"]?.inputs) payload.prompt["13"].inputs.batch_size = batchSize;
  return payload;
}

async function httpJson(url, init) {
  const res = await fetch(url, init);
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

async function httpBin(url, init) {
  const res = await fetch(url, init);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return buf;
}

function unwrapJobPayload(payload, jobId) {
  if (!payload || typeof payload !== "object") return payload;
  const hasDirect = payload.status || payload.state || payload.status_str || payload.outputs;
  if (hasDirect) return payload;
  const keys = Object.keys(payload);
  if (jobId && payload[jobId]) return payload[jobId];
  if (keys.length === 1) return payload[keys[0]];
  return payload;
}

function extractImages(outputs) {
  const result = [];
  if (!outputs || typeof outputs !== "object") return result;
  for (const out of Object.values(outputs)) {
    const images = out?.images;
    if (!Array.isArray(images)) continue;
    for (const img of images) {
      if (!img) continue;
      const filename = img.filename;
      if (typeof filename === "string" && filename) {
        result.push({
          filename,
          subfolder: typeof img.subfolder === "string" ? img.subfolder : "",
          type: typeof img.type === "string" ? img.type : "output",
        });
      }
    }
  }
  return result;
}

async function main() {
  const startUrl = `${apiBase}/prompt`;
  const payload = buildPayload(prompt);
  const start = await httpJson(startUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  const jobId = start?.prompt_id;
  if (!jobId) throw new Error(`Missing prompt_id in response: ${JSON.stringify(start)}`);

  const statusUrl = `${apiBase}/history/${jobId}`;

  const timeoutMs = Number.parseInt(getArg("--timeout-ms", "300000"), 10);
  const pollMs = Number.parseInt(getArg("--poll-ms", "5000"), 10);
  const t0 = Date.now();

  let images = [];
  while (Date.now() - t0 < timeoutMs) {
    const raw = await httpJson(statusUrl, {
      headers: {
        ...(process.env.ZIT_HEADERS_JSON ? JSON.parse(process.env.ZIT_HEADERS_JSON) : {}),
      },
    });
    const status = unwrapJobPayload(raw, jobId);
    images = extractImages(status?.outputs);
    if (images.length > 0) break;
    await new Promise((r) => setTimeout(r, pollMs));
  }

  if (images.length === 0) {
    throw new Error(
      `Timed out waiting for images (${Math.round(timeoutMs / 1000)}s). jobId=${jobId}`,
    );
  }

  const outDir = getArg("--out", path.join(process.cwd(), `zit_out_${jobId}`));
  await fs.mkdir(outDir, { recursive: true });

  const downloaded = [];
  for (const img of images) {
    const viewUrl = new URL(`${apiBase}/view`);
    viewUrl.searchParams.set("filename", img.filename);
    if (img.subfolder) viewUrl.searchParams.set("subfolder", img.subfolder);
    if (img.type) viewUrl.searchParams.set("type", img.type);

    const buf = await httpBin(viewUrl.toString(), {
      headers: process.env.ZIT_HEADERS_JSON ? JSON.parse(process.env.ZIT_HEADERS_JSON) : {},
    });
    const filePath = path.join(outDir, path.basename(img.filename));
    await fs.writeFile(filePath, buf);
    downloaded.push(filePath);
  }

  // Print one path per line (easy for automation)
  for (const p of downloaded) console.log(p);
}

main().catch((err) => {
  console.error(String(err?.stack || err));
  process.exit(1);
});
