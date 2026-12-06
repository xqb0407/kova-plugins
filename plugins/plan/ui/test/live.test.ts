/**
 * 面板侧实时链路单测：真实 Bun WS server + live.ts 客户端。
 * 验证 runtime 发现载荷（base64）→ 连本地端口 → 订阅 → 收首帧 → stop 清理。
 */
import { describe, expect, test } from "bun:test";
import { startLiveLink, type LiveStatus } from "../src/live";

const TOKEN = "test-token-0123456789abcdef";

function runtimeBase64(url: string): string {
  return Buffer.from(JSON.stringify({ ws: url, token: TOKEN }), "utf8").toString("base64");
}

describe("startLiveLink", () => {
  test("发现 runtime → 连接 → subscribe → snapshot", async () => {
    const subscribed: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname !== "/ws" || url.searchParams.get("token") !== TOKEN) {
          return new Response("Forbidden", { status: 403 });
        }
        if (srv.upgrade(req, { data: { path: null } })) return undefined;
        return new Response("Upgrade failed", { status: 400 });
      },
      websocket: {
        open(ws) {
          ws.send(JSON.stringify({ type: "hello" }));
        },
        message(ws, raw) {
          const msg = JSON.parse(String(raw)) as { type?: string; path?: string };
          if (msg.type === "subscribe" && msg.path) {
            subscribed.push(msg.path);
            ws.send(
              JSON.stringify({
                type: "snapshot",
                path: msg.path,
                json: JSON.stringify({ version: 1, title: "实时", tasks: [], revision: 7 }),
                revision: 7,
                source: "subscribe",
              }),
            );
          }
        },
      },
    });
    const url = `ws://127.0.0.1:${server.port}/ws`;
    const statuses: LiveStatus[] = [];
    const snapshots: string[] = [];
    let revision: number | null = null;
    let markLive: () => void = () => {};
    const live = new Promise<void>((resolve) => {
      markLive = resolve;
    });

    const link = startLiveLink({
      path: "demo.plan.json",
      requestAsset: async (path) => {
        expect(path).toBe(".kova/plan/runtime.json");
        return runtimeBase64(url);
      },
      onSnapshot: (json, info) => {
        snapshots.push(json);
        revision = info.revision;
        markLive();
      },
      onStatus: (status) => {
        statuses.push(status);
        if (status === "live") markLive();
      },
    });

    await Promise.race([
      live,
      new Promise((_, reject) => setTimeout(() => reject(new Error(`未连上 WS；状态：${statuses.join(",")}`)), 8000)),
    ]);
    // 等到 snapshot（live 状态可能先到）
    const deadline = Date.now() + 5000;
    while (snapshots.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(statuses).toContain("live");
    expect(subscribed).toEqual(["demo.plan.json"]);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toContain('"revision":7');
    expect(revision).toBe(7);

    link.stop();
    server.stop(true);
  }, 15_000);

  test("runtime 文件不存在时回退 host（不会挂掉）", async () => {
    const statuses: LiveStatus[] = [];
    const link = startLiveLink({
      path: "missing.plan.json",
      requestAsset: async () => null,
      onSnapshot: () => {
        throw new Error("不应收到 snapshot");
      },
      onStatus: (status) => statuses.push(status),
    });
    const deadline = Date.now() + 1500;
    while (!statuses.includes("host") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(statuses).toContain("host");
    link.stop();
  }, 10_000);
});
