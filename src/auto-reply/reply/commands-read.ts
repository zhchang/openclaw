import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import type { CommandHandler } from "./commands-types.js";
import { logVerbose } from "../../globals.js";
import {
  getTtsMaxLength,
  maybeApplyTtsToPayload,
  resolveTtsConfig,
  resolveTtsPrefsPath,
} from "../../tts/tts.js";
import { routeReply } from "./route-reply.js";

const OWNER_TG_ID = "5382356979";
const AWAIT_TTL_MS = 2 * 60 * 1000;
const MAX_CHARS = 50_000;
const DELETE_DELAY_MS = 60 * 1000;

const STYLE_KEYWORDS = new Set([
  "台湾腔",
  "台灣腔",
  "嗲腔",
  "嗲音",
  "较嗲音",
  "福建腔",
  "甜美腔",
  "御姐腔",
  "缺省音色",
  "默认音色",
  "默认",
  "缺省",
]);

const awaitingRead = new Map<string, { expiresAt: number; styleSourceText?: string }>();

async function ensureFishTelegramWorkerReady(): Promise<boolean> {
  const healthUrl = "http://127.0.0.1:18798/health";
  try {
    const res = await fetch(healthUrl);
    if (res.ok) {
      return true;
    }
  } catch {
    // ignore
  }

  const script =
    "/Users/chang.zhao/personal/openclaw/skills/fish-telegram-tts/scripts/ensure_voicechain_worker_fish_only.sh";
  try {
    execFileSync("bash", [script], { stdio: "pipe" });
  } catch (err) {
    logVerbose(`fish-telegram-tts ensure script failed: ${String(err)}`);
  }

  try {
    const res = await fetch(healthUrl);
    return res.ok;
  } catch {
    return false;
  }
}

function extractLeadingStyle(argsRaw?: string) {
  const args = (argsRaw ?? "").trim();
  if (!args) {
    return { styleSourceText: undefined, rest: "" };
  }
  const parts = args.split(/\s+/);
  const head = (parts[0] ?? "").trim();
  if (!head) {
    return { styleSourceText: undefined, rest: args };
  }
  if (!STYLE_KEYWORDS.has(head)) {
    return { styleSourceText: undefined, rest: args };
  }
  const rest = parts.slice(1).join(" ").trim();
  const styleSourceText =
    head === "默认" || head === "缺省" || head === "缺省音色" || head === "默认音色"
      ? undefined
      : head;
  return { styleSourceText, rest };
}

type ReadCommandParsed =
  | { action: "await"; args: string; styleSourceText?: string }
  | { action: "help"; args: string; styleSourceText?: string }
  | { action: "cancel"; args: string; styleSourceText?: string }
  | { action: "read"; args: string; styleSourceText?: string };

function parseReadCommand(normalized: string): ReadCommandParsed | null {
  if (normalized === "/read") {
    return { action: "await", args: "", styleSourceText: undefined };
  }
  if (!normalized.startsWith("/read ")) {
    return null;
  }
  const rawArgs = normalized.slice(6).trim();
  if (!rawArgs) {
    return { action: "await", args: "", styleSourceText: undefined };
  }
  const lower = rawArgs.toLowerCase();
  if (lower === "help") {
    return { action: "help", args: "", styleSourceText: undefined };
  }
  if (lower === "cancel" || lower === "stop") {
    return { action: "cancel", args: "", styleSourceText: undefined };
  }
  const { styleSourceText, rest } = extractLeadingStyle(rawArgs);
  if (!rest) {
    return { action: "await", args: "", styleSourceText };
  }
  return { action: "read", args: rest, styleSourceText };
}

function readUsage() {
  return {
    text:
      "📣 /read 朗读\n\n" +
      "用法：\n" +
      "• /read <文字> — 直接朗读（最多 50k 字符）\n" +
      "• /read [腔调] <文字> — 直接朗读（最多 50k 字符）\n" +
      "• /read [腔调] — 然后发文字或 .txt（推荐长文本用 .txt）\n" +
      "• /read cancel — 取消等待\n\n" +
      "腔调例子：甜美腔 / 福建腔 / 台湾腔 / 嗲腔 / 御姐腔（缺省=不写）\n\n" +
      "只对 Chang 生效.",
  };
}

function safeDeleteLater(filePath: string | undefined) {
  const p = (filePath ?? "").trim();
  if (!p) {
    return;
  }
  const allowedPrefixes = [
    "/var/folders/",
    "/tmp/",
    "/Users/chang.zhao/.openclaw/media/",
    "/Users/chang.zhao/.openclaw/workspace/vc/tmp_voice_chain/",
  ];
  if (!allowedPrefixes.some((pre) => p.startsWith(pre))) {
    return;
  }
  const timer = setTimeout(async () => {
    try {
      await fs.unlink(p);
    } catch {
      // ignore
    }
  }, DELETE_DELAY_MS);
  timer.unref?.();
}

function chunkText(text: string, maxLen: number) {
  const raw = (text ?? "").trim();
  if (!raw) {
    return [] as string[];
  }
  let paras = raw
    .split(/\n\s*\n+/g)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paras.length <= 1 && raw.includes("\n")) {
    paras = raw
      .split(/\n+/g)
      .map((p) => p.trim())
      .filter(Boolean);
  }
  const chunks: string[] = [];
  let cur = "";
  const flush = () => {
    const t = cur.trim();
    if (t) {
      chunks.push(t);
    }
    cur = "";
  };
  for (const p of paras.length ? paras : [raw]) {
    if (p.length > maxLen) {
      flush();
      for (let i = 0; i < p.length; i += maxLen) {
        chunks.push(p.slice(i, i + maxLen));
      }
      continue;
    }
    const next = cur ? `${cur}\n\n${p}` : p;
    if (next.length > maxLen) {
      flush();
      cur = p;
      continue;
    }
    cur = next;
  }
  flush();
  return chunks;
}

async function ttsReply(
  params: Parameters<CommandHandler>[0],
  text: string,
  styleSourceText?: string,
) {
  if (params.command.channel === "telegram") {
    const ok = await ensureFishTelegramWorkerReady();
    if (!ok) {
      return {
        shouldContinue: false,
        reply: {
          text: "❌ 语音服务没起来（Fish worker）。请先配置 FISH_API_KEY 后再试。",
        },
      };
    }
  }

  const trimmed = text?.trim() ?? "";
  if (!trimmed) {
    return { shouldContinue: false, reply: { text: "发我点内容再读。" } };
  }
  if (trimmed.length > MAX_CHARS) {
    return {
      shouldContinue: false,
      reply: {
        text: `太长了（${trimmed.length} 字符），上限是 ${MAX_CHARS}。长文本建议用 .txt 文件。`,
      },
    };
  }

  const config = resolveTtsConfig(params.cfg);
  const prefsPath = resolveTtsPrefsPath(config);
  const maxLen = getTtsMaxLength(prefsPath);
  const parts = chunkText(trimmed, Math.max(200, Math.min(maxLen, 4096)));
  if (parts.length === 0) {
    return { shouldContinue: false, reply: { text: "发我点内容再读。" } };
  }

  const mediaUrls: string[] = [];
  for (const part of parts) {
    const out = await maybeApplyTtsToPayload({
      payload: { text: part },
      cfg: params.cfg,
      channel: params.command.channel,
      kind: "final",
      inboundAudio: false,
      ttsAuto: "always",
      userTextForTtsStyle: styleSourceText,
    });
    const urls = out.mediaUrls?.length ? out.mediaUrls : out.mediaUrl ? [out.mediaUrl] : [];
    for (const url of urls) {
      mediaUrls.push(url);
      safeDeleteLater(url);
    }
  }

  if (mediaUrls.length === 0) {
    return {
      shouldContinue: false,
      reply: { text: "❌ 生成语音失败（没有产出音频）。" },
    };
  }

  return { shouldContinue: false, reply: { mediaUrls, audioAsVoice: true } };
}

async function streamTxtTtsToTelegram(
  params: Parameters<CommandHandler>[0],
  text: string,
  styleSourceText?: string,
) {
  const ok = await ensureFishTelegramWorkerReady();
  if (!ok) {
    const channel = params.ctx.OriginatingChannel ?? params.command.channel;
    const to = params.ctx.OriginatingTo ?? params.command.to;
    if (!channel || to == null) {
      return;
    }
    await routeReply({
      payload: { text: "❌ 语音服务没起来（Fish worker）。请先配置 FISH_API_KEY 后再试。" },
      channel,
      to: String(to),
      accountId: params.ctx.AccountId,
      threadId: params.ctx.MessageThreadId ?? undefined,
      sessionKey: params.sessionKey,
      cfg: params.cfg,
    });
    return;
  }

  const trimmed = text?.trim() ?? "";
  if (!trimmed) {
    return;
  }
  const config = resolveTtsConfig(params.cfg);
  const prefsPath = resolveTtsPrefsPath(config);
  const maxLen = getTtsMaxLength(prefsPath);
  const parts = chunkText(trimmed, Math.max(200, Math.min(maxLen, 4096)));

  const channel = params.ctx.OriginatingChannel ?? params.command.channel;
  const toRaw = params.ctx.OriginatingTo ?? params.command.to;
  if (!channel || toRaw == null) {
    return;
  }
  const to = String(toRaw);

  for (const part of parts) {
    const out = await maybeApplyTtsToPayload({
      payload: { text: part },
      cfg: params.cfg,
      channel: params.command.channel,
      kind: "final",
      inboundAudio: false,
      ttsAuto: "always",
      userTextForTtsStyle: styleSourceText,
    });
    const urls = out.mediaUrls?.length ? out.mediaUrls : out.mediaUrl ? [out.mediaUrl] : [];
    for (const url of urls) {
      safeDeleteLater(url);
      await routeReply({
        payload: { mediaUrl: url, audioAsVoice: true },
        channel,
        to,
        accountId: params.ctx.AccountId,
        threadId: params.ctx.MessageThreadId ?? undefined,
        sessionKey: params.sessionKey,
        cfg: params.cfg,
      });
    }
  }
}

export const handleReadCommand: CommandHandler = async (params, allowTextCommands) => {
  if (!allowTextCommands) {
    return null;
  }
  const senderId = (params.command.senderId ?? "").trim();
  if (senderId !== OWNER_TG_ID) {
    return null;
  }
  const normalized = params.command.commandBodyNormalized.trim();

  const parsed = parseReadCommand(normalized);
  if (parsed) {
    if (!params.command.isAuthorizedSender) {
      logVerbose(`Ignoring /read from unauthorized sender: ${senderId || "<unknown>"}`);
      return { shouldContinue: false };
    }
    if (parsed.action === "help") {
      return { shouldContinue: false, reply: readUsage() };
    }
    if (parsed.action === "cancel") {
      awaitingRead.delete(senderId);
      return { shouldContinue: false, reply: { text: "✅ 已取消 /read。" } };
    }
    if (parsed.action === "await") {
      awaitingRead.set(senderId, {
        expiresAt: Date.now() + AWAIT_TTL_MS,
        styleSourceText: parsed.styleSourceText,
      });
      return {
        shouldContinue: false,
        reply: {
          text: `把文字贴过来（≤${MAX_CHARS} 字符），或发一个 .txt 文件（推荐长文本用 .txt）。`,
        },
      };
    }
    return await ttsReply(params, parsed.args, parsed.styleSourceText);
  }

  const state = awaitingRead.get(senderId);
  if (!state) {
    return null;
  }
  if (Date.now() > state.expiresAt) {
    awaitingRead.delete(senderId);
    return null;
  }

  awaitingRead.delete(senderId);
  const styleSourceText = state.styleSourceText;

  if (normalized.toLowerCase() === "<media:document>") {
    const mediaPath = (params.ctx.MediaPath ?? "").trim();
    if (!mediaPath) {
      return { shouldContinue: false, reply: { text: "我没拿到文件路径，再发一次 .txt？" } };
    }
    const ext = path.extname(mediaPath).toLowerCase();
    if (ext !== ".txt") {
      return { shouldContinue: false, reply: { text: "目前只支持 .txt 文件。" } };
    }
    let content = "";
    try {
      content = await fs.readFile(mediaPath, "utf8");
      safeDeleteLater(mediaPath);
    } catch (err) {
      return { shouldContinue: false, reply: { text: `读取文件失败：${String(err)}` } };
    }
    await streamTxtTtsToTelegram(params, content, styleSourceText);
    return { shouldContinue: false };
  }

  if (normalized.startsWith("/")) {
    return null;
  }

  return await ttsReply(params, params.command.rawBodyNormalized, styleSourceText);
};
