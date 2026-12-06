/**
 * 面板侧实时链路：发现 MCP 进程内的 WebSocket 并订阅当前计划档。
 *
 * 发现方式：读取工作区 `.kova/plan/runtime.json`（经宿主 asset.request），
 * 只接受 127.0.0.1/localhost 的 ws:// 地址 + token。MCP 没启动/已空闲回收
 * 时拿不到文件或连不上，自动退避重试；宿主 600ms 文件轮询始终在跑，
 * 因此实时链路只是"更快"，不是唯一数据源。
 */
const RUNTIME_PATH = ".kova/plan/runtime.json";

export type LiveStatus = "connecting" | "live" | "host";

type RuntimeInfo = { url: string; token: string };

export type SnapshotInfo = {
  revision: number | null;
  mtimeMs?: number;
  source?: string;
};

type Options = {
  path: string;
  requestAsset: (path: string) => Promise<string | null>;
  onSnapshot: (json: string, info: SnapshotInfo) => void;
  onStatus: (status: LiveStatus) => void;
};

const RETRY_DELAYS = [1_000, 2_000, 4_000, 8_000, 15_000];
const CONNECT_TIMEOUT_MS = 5_000;
const PING_INTERVAL_MS = 25_000;

function decodeBase64(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

function localWsUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "ws:") return null;
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return null;
    return raw;
  } catch {
    return null;
  }
}

function parseRuntime(base64: string | null): RuntimeInfo | null {
  if (!base64) return null;
  try {
    const parsed = JSON.parse(decodeBase64(base64)) as { ws?: unknown; token?: unknown };
    const url = typeof parsed.ws === "string" ? localWsUrl(parsed.ws) : null;
    const token = typeof parsed.token === "string" ? parsed.token : "";
    if (!url || token.length < 16) return null;
    return { url, token };
  } catch {
    return null;
  }
}

export type LiveLink = {
  poke: () => void;
  stop: () => void;
};

export function startLiveLink(options: Options): LiveLink {
  const subscribePath = options.path.replace(/\\/g, "/").replace(/^\.\//, "");
  let stopped = false;
  let socket: WebSocket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let attempt = 0;

  const clearTimers = (): void => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    if (connectTimer) clearTimeout(connectTimer);
    connectTimer = null;
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
  };

  const closeSocket = (): void => {
    if (!socket) return;
    const ws = socket;
    socket = null;
    try {
      ws.close();
    } catch {}
  };

  const schedule = (delay: number): void => {
    if (stopped) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, delay);
  };

  const scheduleRetry = (): void => {
    const delay = RETRY_DELAYS[Math.min(attempt, RETRY_DELAYS.length - 1)]!;
    attempt += 1;
    schedule(delay);
  };

  const connect = async (): Promise<void> => {
    if (stopped || socket) return;
    const runtime = parseRuntime(await options.requestAsset(RUNTIME_PATH).catch(() => null));
    if (stopped) return;
    if (!runtime) {
      options.onStatus("host");
      scheduleRetry();
      return;
    }
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${runtime.url}?token=${encodeURIComponent(runtime.token)}`);
    } catch {
      options.onStatus("host");
      scheduleRetry();
      return;
    }
    socket = ws;
    connectTimer = setTimeout(() => {
      if (socket !== ws) return;
      closeSocket();
      options.onStatus("host");
      scheduleRetry();
    }, CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      if (socket !== ws || stopped) return;
      if (connectTimer) clearTimeout(connectTimer);
      connectTimer = null;
      attempt = 0;
      options.onStatus("live");
      try {
        ws.send(JSON.stringify({ type: "subscribe", path: subscribePath }));
      } catch {}
      pingTimer = setInterval(() => {
        if (socket !== ws) return;
        try {
          ws.send(JSON.stringify({ type: "ping" }));
        } catch {}
      }, PING_INTERVAL_MS);
    };

    ws.onmessage = (event) => {
      if (socket !== ws || stopped) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.type !== "snapshot") return;
      if (typeof msg.path !== "string" || msg.path !== subscribePath) return;
      if (typeof msg.json !== "string") return;
      options.onSnapshot(msg.json, {
        revision: typeof msg.revision === "number" ? msg.revision : null,
        mtimeMs: typeof msg.mtimeMs === "number" ? msg.mtimeMs : undefined,
        source: typeof msg.source === "string" ? msg.source : undefined,
      });
    };

    ws.onerror = () => {
      if (socket !== ws) return;
      closeSocket();
    };

    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = null;
      options.onStatus("host");
      if (!stopped) scheduleRetry();
    };
  };

  options.onStatus("connecting");
  void connect();

  return {
    poke: () => {
      if (stopped) return;
      attempt = 0;
      if (socket) return;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      void connect();
    },
    stop: () => {
      stopped = true;
      clearTimers();
      closeSocket();
      options.onStatus("host");
    },
  };
}
