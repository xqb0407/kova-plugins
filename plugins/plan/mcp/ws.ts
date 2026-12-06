/**
 * 进程内 WebSocket 实时通道（只读推送，不承载写请求）。
 *
 * 为什么放在 MCP 进程里：计划文件的写入口有两个（agent 走 MCP、用户走面板宿主桥），
 * 面板需要一个"落盘即推送"的低延迟通道；MCP 进程本来就会随首次工具调用拉起，
 * 顺手在 127.0.0.1 随机端口起一个 WS，不额外引入守护进程。
 *
 * 面板如何找到端口：MCP 启动后把 `{ws, token}` 写到工作区
 * `.kova/plan/runtime.json`（0600），面板经宿主 asset.request 读取。token 防止
 * 本机其它网页/进程随意订阅。MCP 空闲回收后文件由退出钩子清理；面板连不上
 * 就自动回退宿主的 600ms 文件轮询，实时通道从不成为唯一事实源。
 *
 * Bun 专属实现（插件 MCP 经 ${BUN} 启动）；运行时没有 Bun.serve 时返回 null。
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  unwatchFile,
  watchFile,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const WS_PATH = "/ws";
const RUNTIME_REL = ".kova/plan/runtime.json";
const RUNTIME_VERSION = 1;
const WATCH_INTERVAL_MS = 350;
const BROADCAST_DEBOUNCE_MS = 70;
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;

export type RealtimeHandle = {
  port: number;
  notify: (rel: string) => void;
  stop: () => void;
};

type ClientData = { path: string | null };
type WatchEntry = { refs: number; lastHash: string };

function sha1(value: string): string {
  return createHash("sha1").update(value).digest("hex");
}

function topicFor(rel: string): string {
  // Bun topic 名有长度限制，路径哈希后固定短键
  return `plan_${sha1(rel).slice(0, 24)}`;
}

function inside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function normalizeRelPath(raw: unknown): string | null {
  const value = typeof raw === "string" ? raw.trim().replace(/\\/g, "/") : "";
  if (!value || value.includes("\0") || value.startsWith("/")) return null;
  const parts = value.split("/").filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === "." || p === "..")) return null;
  const rel = parts.join("/");
  return rel.toLowerCase().endsWith(".plan.json") ? rel : null;
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/**
 * 尝试启动实时通道。任何失败都只写 stderr，不影响 MCP 工具面。
 * `log` 由 server.ts 注入，保持 stdout 只有协议行。
 */
export function startRealtime(workspace: string, log: (text: string) => void): RealtimeHandle | null {
  const bun = (globalThis as { Bun?: { serve?: (options: unknown) => any } }).Bun;
  if (!bun || typeof bun.serve !== "function") {
    log("运行时没有 Bun.serve，实时推送关闭（面板回退宿主轮询）");
    return null;
  }

  const root = resolve(workspace);
  const runtimePath = resolve(root, RUNTIME_REL);
  const token = randomBytes(24).toString("base64url");
  const watchers = new Map<string, WatchEntry>();
  const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; source: string }>();
  const invalidRetries = new Map<string, number>();
  let stopped = false;

  const absFor = (rel: string): string => resolve(root, rel);

  const sendJson = (ws: any, payload: unknown): void => {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // 关闭竞态：忽略
    }
  };

  let serverRef: any = null;

  const broadcast = (rel: string, source: string): void => {
    if (stopped || !serverRef) return;
    const entry = watchers.get(rel);
    const abs = absFor(rel);
    let raw: string;
    try {
      raw = readFileSync(abs, "utf8");
    } catch {
      if (entry) entry.lastHash = "";
      try {
        serverRef.publish(topicFor(rel), JSON.stringify({ type: "plan.deleted", path: rel }));
      } catch {}
      return;
    }
    const hash = sha1(raw);
    if (entry && entry.lastHash === hash) return;
    let parsed: { revision?: unknown } | null = null;
    try {
      const value = JSON.parse(raw) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) parsed = value as { revision?: unknown };
    } catch {}
    // 宿主桥的文件写入不是原子 rename，WS 可能在"截断后、写完前"读到半截 JSON。
    // 这种中间态绝不广播（面板会弹解析错误），短暂重试等完整内容落盘。
    if (!parsed) {
      const retries = invalidRetries.get(rel) ?? 0;
      if (retries < 4) {
        invalidRetries.set(rel, retries + 1);
        const retryTimer = setTimeout(() => broadcast(rel, source), 120);
        (retryTimer as { unref?: () => void }).unref?.();
      }
      return;
    }
    invalidRetries.delete(rel);
    if (entry) entry.lastHash = hash;
    let mtimeMs: number | undefined;
    try {
      mtimeMs = statSync(abs).mtimeMs;
    } catch {}
    const revision = typeof parsed.revision === "number" ? parsed.revision : null;
    try {
      serverRef.publish(
        topicFor(rel),
        JSON.stringify({
          type: "snapshot",
          path: rel,
          json: raw,
          revision,
          mtimeMs,
          source,
          at: new Date().toISOString(),
        }),
      );
    } catch (err) {
      log(`WebSocket 广播失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const scheduleBroadcast = (rel: string, source: string): void => {
    if (stopped) return;
    const prev = pending.get(rel);
    if (prev) clearTimeout(prev.timer);
    const timer = setTimeout(() => {
      pending.delete(rel);
      broadcast(rel, source);
    }, BROADCAST_DEBOUNCE_MS);
    (timer as { unref?: () => void }).unref?.();
    pending.set(rel, { timer, source });
  };

  const ensureWatcher = (rel: string): void => {
    const entry = watchers.get(rel);
    if (entry) {
      entry.refs += 1;
      return;
    }
    const next: WatchEntry = { refs: 1, lastHash: "" };
    watchers.set(rel, next);
    try {
      watchFile(absFor(rel), { interval: WATCH_INTERVAL_MS, persistent: false }, (curr, prev) => {
        if (curr.mtimeMs === prev.mtimeMs && curr.size === prev.size) return;
        scheduleBroadcast(rel, "disk");
      });
    } catch (err) {
      log(`监听计划文件失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const release = (rel: string | null): void => {
    if (!rel) return;
    const entry = watchers.get(rel);
    if (!entry) return;
    entry.refs -= 1;
    if (entry.refs > 0) return;
    watchers.delete(rel);
    try {
      unwatchFile(absFor(rel));
    } catch {}
  };

  const detach = (ws: any): void => {
    const rel = (ws.data as ClientData | undefined)?.path ?? null;
    if (rel) {
      try {
        ws.unsubscribe(topicFor(rel));
      } catch {}
      release(rel);
      ws.data.path = null;
    }
  };

  const handleMessage = (ws: any, message: string): void => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(message) as Record<string, unknown>;
    } catch {
      sendJson(ws, { type: "error", message: "消息不是合法 JSON" });
      return;
    }
    if (msg.type === "ping") {
      sendJson(ws, { type: "pong", at: Date.now() });
      return;
    }
    if (msg.type === "unsubscribe") {
      detach(ws);
      sendJson(ws, { type: "unsubscribed" });
      return;
    }
    if (msg.type !== "subscribe") {
      sendJson(ws, { type: "error", message: `未知消息类型：${String(msg.type)}` });
      return;
    }
    const rel = normalizeRelPath(msg.path);
    if (!rel) {
      sendJson(ws, { type: "error", message: "subscribe.path 必须是工作区内的 *.plan.json 相对路径" });
      return;
    }
    const abs = absFor(rel);
    if (!inside(root, abs)) {
      sendJson(ws, { type: "error", message: "subscribe.path 越界" });
      return;
    }
    const previous = (ws.data as ClientData).path;
    if (previous === rel) {
      // 重复订阅：只补一帧当前内容
    } else {
      if (previous) {
        try {
          ws.unsubscribe(topicFor(previous));
        } catch {}
        release(previous);
      }
      ws.data.path = rel;
      try {
        ws.subscribe(topicFor(rel));
      } catch (err) {
        sendJson(ws, { type: "error", message: `订阅失败：${err instanceof Error ? err.message : String(err)}` });
        return;
      }
      ensureWatcher(rel);
    }
    let raw: string;
    try {
      raw = readFileSync(abs, "utf8");
    } catch {
      sendJson(ws, { type: "error", code: "missing", message: `计划文件还不存在：${rel}` });
      return;
    }
    const hash = sha1(raw);
    const entry = watchers.get(rel);
    if (entry) entry.lastHash = hash;
    let revision: number | null = null;
    let valid = false;
    try {
      const parsed = JSON.parse(raw) as { revision?: unknown };
      revision = typeof parsed.revision === "number" ? parsed.revision : null;
      valid = true;
    } catch {}
    if (!valid) {
      sendJson(ws, { type: "error", code: "invalid", message: `计划文件不是合法 JSON：${rel}` });
      return;
    }
    sendJson(ws, {
      type: "snapshot",
      path: rel,
      json: raw,
      revision,
      source: "subscribe",
      at: new Date().toISOString(),
    });
  };

  try {
    serverRef = bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      development: false,
      fetch(req: Request, server: any) {
        const url = new URL(req.url);
        if (url.pathname === "/health") {
          return new Response(JSON.stringify({ ok: true, server: "plan", version: RUNTIME_VERSION }), {
            headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
          });
        }
        if (url.pathname !== WS_PATH) return new Response("Not Found", { status: 404 });
        const given = url.searchParams.get("token") ?? "";
        if (!safeEqual(given, token)) return new Response("Forbidden", { status: 403 });
        if (server.upgrade(req, { data: { path: null } })) return undefined;
        return new Response("Upgrade Failed", { status: 400 });
      },
      websocket: {
        maxPayloadLength: MAX_PAYLOAD_BYTES,
        idleTimeout: 120,
        backpressureLimit: 2 * 1024 * 1024,
        closeOnBackpressureLimit: true,
        open(ws: any) {
          sendJson(ws, { type: "hello", server: "plan", version: RUNTIME_VERSION });
        },
        message(ws: any, message: string | Buffer) {
          handleMessage(ws, typeof message === "string" ? message : message.toString("utf8"));
        },
        close(ws: any) {
          detach(ws);
        },
      },
      error(err: unknown) {
        log(`WebSocket server 错误：${err instanceof Error ? err.message : String(err)}`);
        return new Response("Internal Error", { status: 500 });
      },
    });
  } catch (err) {
    log(`无法启动实时通道：${err instanceof Error ? err.message : String(err)}`);
    return null;
  }

  const port = Number(serverRef.port) || 0;
  if (!port) {
    try {
      serverRef.stop(true);
    } catch {}
    log("实时通道没有拿到可用端口，已关闭");
    return null;
  }

  const runtime = {
    version: RUNTIME_VERSION,
    ws: `ws://127.0.0.1:${port}${WS_PATH}`,
    token,
    workspace: root,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  };

  const publishRuntime = (): void => {
    try {
      mkdirSync(dirname(runtimePath), { recursive: true });
      writeFileSync(runtimePath, `${JSON.stringify(runtime, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      try {
        chmodSync(runtimePath, 0o600);
      } catch {}
    } catch (err) {
      log(`写实时通道发现文件失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const runtimeIsOurs = (): boolean => {
    try {
      const parsed = JSON.parse(readFileSync(runtimePath, "utf8")) as { token?: unknown };
      return parsed.token === token;
    } catch {
      return false;
    }
  };

  publishRuntime();

  // 多实例兜底：后启动的进程覆盖了发现文件后，先启动的进程在自己还被订阅时
  // 定期把自己的端口写回；发现文件完好且属于别人时不动，避免两个进程互抢。
  const republishTimer = setInterval(() => {
    if (stopped) return;
    if (!existsSync(runtimePath)) publishRuntime();
    else if (runtimeIsOurs()) publishRuntime();
  }, 15_000);
  (republishTimer as { unref?: () => void }).unref?.();

  const removeRuntimeFile = (): void => {
    try {
      if (runtimeIsOurs()) unlinkSync(runtimePath);
    } catch {}
  };

  let stoppedByStop = false;
  const stop = (): void => {
    if (stoppedByStop) return;
    stoppedByStop = true;
    stopped = true;
    clearInterval(republishTimer);
    for (const { timer } of pending.values()) clearTimeout(timer);
    pending.clear();
    for (const rel of watchers.keys()) {
      try {
        unwatchFile(absFor(rel));
      } catch {}
    }
    watchers.clear();
    removeRuntimeFile();
    try {
      serverRef.stop(true);
    } catch {}
  };

  // 正常退出兜底：server.ts 的 SIGTERM/SIGINT 也调 stop；exit 钩子只做同步清理
  process.once("exit", removeRuntimeFile);

  log(`实时通道已启动：127.0.0.1:${port}${WS_PATH}`);
  return {
    port,
    notify: (rel: string) => {
      const normalized = normalizeRelPath(rel);
      if (normalized) scheduleBroadcast(normalized, "mcp");
    },
    stop,
  };
}
