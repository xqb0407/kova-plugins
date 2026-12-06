/**
 * MCP server 协议 + WebSocket 实时链路端到端：
 * spawn 真实 server.ts → initialize/tools/list → plan_create →
 * 读 .kova/plan/runtime.json → WS subscribe 拿首帧 → plan_add →
 * WS 收到同一份新 JSON（revision 递增）→ 关闭进程后 runtime 文件清理。
 *
 * 不走宿主的 600ms 轮询，验证"MCP 落盘即推送"这条独立通道。
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const SERVER = path.resolve(import.meta.dir, "..", "server.ts");
let workspace = "";
let proc: ChildProcessWithoutNullStreams | null = null;
let stdout = "";
let stderr = "";
const replies = new Map<number, any>();

function waitFor<T>(fn: () => T | null | undefined | false, timeoutMs = 10_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const value = fn();
      if (value) return resolve(value);
      if (Date.now() - started > timeoutMs) return reject(new Error(`等待超时\nstdout: ${stdout}\nstderr: ${stderr}`));
      setTimeout(tick, 50);
    };
    tick();
  });
}

function send(message: Record<string, unknown>): void {
  proc!.stdin.write(`${JSON.stringify(message)}\n`);
}

function reply(id: number): Promise<any> {
  return waitFor(() => replies.get(id), 10_000);
}

beforeAll(() => {
  workspace = mkdtempSync(path.join(tmpdir(), "plan-mcp-server-"));
  proc = spawn("bun", ["run", SERVER], {
    env: { ...process.env, KOVA_WORKSPACE: workspace },
    stdio: ["pipe", "pipe", "pipe"],
  });
  proc.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
    let index = stdout.indexOf("\n");
    while (index >= 0) {
      const line = stdout.slice(0, index).trim();
      stdout = stdout.slice(index + 1);
      if (line) {
        try {
          const message = JSON.parse(line);
          if (typeof message.id === "number") replies.set(message.id, message);
        } catch {}
      }
      index = stdout.indexOf("\n");
    }
  });
  proc.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
});

afterAll(() => {
  try {
    proc?.stdin.end();
  } catch {}
  proc?.kill();
  rmSync(workspace, { recursive: true, force: true });
});

describe("MCP server + WS 实时通道", () => {
  test("initialize / tools/list 协议面", async () => {
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const init = await reply(1);
    expect(init.result.serverInfo.name).toBe("plan");
    expect(init.result.protocolVersion).toBe("2025-06-18");
    const list = await reply(2);
    expect(list.result.tools.map((tool: any) => tool.name)).toEqual([
      "plan_list",
      "plan_get",
      "plan_create",
      "plan_add",
      "plan_update",
      "plan_move",
      "plan_delete",
      "plan_batch",
      "plan_watch",
    ]);
  });

  test("WS 订阅首帧 + MCP 落盘实时推送", async () => {
    send({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "plan_create",
        arguments: {
          path: "live.plan.json",
          title: "实时计划",
          tasks: [{ title: "首个任务", status: "backlog" }],
        },
      },
    });
    const created = await reply(10);
    expect(created.result.isError).toBeUndefined();
    const createdPayload = JSON.parse(created.result.content[0].text);
    expect(createdPayload.path).toBe("live.plan.json");
    expect(existsSync(path.join(workspace, "live.plan.json"))).toBe(true);

    const runtimePath = path.join(workspace, ".kova/plan/runtime.json");
    const runtime = await waitFor(() => {
      if (!existsSync(runtimePath)) return null;
      try {
        const parsed = JSON.parse(readFileSync(runtimePath, "utf8"));
        return typeof parsed.ws === "string" && typeof parsed.token === "string" ? parsed : null;
      } catch {
        return null;
      }
    });

    const messages: any[] = [];
    const socket = new WebSocket(`${runtime.ws}?token=${encodeURIComponent(runtime.token)}`);
    socket.onmessage = (event) => {
      try {
        messages.push(JSON.parse(String(event.data)));
      } catch {}
    };
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error("WS 连接失败"));
      setTimeout(() => reject(new Error("WS 连接超时")), 8000);
    });
    socket.send(JSON.stringify({ type: "subscribe", path: "live.plan.json" }));

    const initial = await waitFor(() => messages.find((message) => message.type === "snapshot"));
    expect(initial.path).toBe("live.plan.json");
    expect(initial.json).toContain("首个任务");
    const initialRevision = initial.revision;

    send({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "plan_add",
        arguments: { path: "live.plan.json", tasks: [{ title: "实时推送任务", status: "todo", priority: "high" }] },
      },
    });
    const added = await reply(11);
    expect(added.result.isError).toBeUndefined();
    const addedPayload = JSON.parse(added.result.content[0].text);
    expect(addedPayload.addedIds).toHaveLength(1);

    const pushed = await waitFor(() =>
      messages.find(
        (message) =>
          message.type === "snapshot" &&
          message.source === "mcp" &&
          typeof message.json === "string" &&
          message.json.includes("实时推送任务"),
      ),
    );
    expect(pushed.revision).toBe(initialRevision + 1);
    const pushedDoc = JSON.parse(pushed.json);
    expect(pushedDoc.tasks).toHaveLength(2);

    // 半截 JSON（宿主 write 非原子）不能被广播；随后完整内容仍要推上来
    const planPath = path.join(workspace, "live.plan.json");
    const fullDoc = JSON.parse(readFileSync(planPath, "utf8"));
    fullDoc.title = "部分写恢复";
    fullDoc.revision += 1;
    writeFileSync(planPath, '{"version":1,"title":"半截', "utf8");
    await new Promise((r) => setTimeout(r, 250));
    writeFileSync(planPath, JSON.stringify(fullDoc, null, 2), "utf8");
    const recovered = await waitFor(() =>
      messages.find(
        (message) =>
          message.type === "snapshot" &&
          typeof message.json === "string" &&
          message.json.includes("部分写恢复"),
      ),
    );
    expect(recovered.revision).toBe(fullDoc.revision);
    for (const message of messages) {
      if (message.type !== "snapshot") continue;
      expect(() => JSON.parse(message.json)).not.toThrow();
    }

    // 订阅另一档：服务端只推对应 topic
    socket.send(JSON.stringify({ type: "subscribe", path: "other.plan.json" }));
    const missing = await waitFor(() =>
      messages.find((message) => message.type === "error" && message.code === "missing"),
    );
    expect(missing.message).toContain("other.plan.json");

    socket.close();
  }, 20_000);
});
