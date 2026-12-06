/**
 * 计划看板 MCP server（stdio，NDJSON JSON-RPC 2.0）+ 进程内 WebSocket 实时通道。
 *
 * - stdio 面：initialize / notifications.initialized / ping / tools/list / tools/call；
 *   stdout 只写协议行，日志一律 stderr。
 * - WebSocket 面：127.0.0.1 随机端口，端口/token 写入工作区
 *   `.kova/plan/runtime.json`，面板经宿主 asset.request 发现并订阅；落盘后推送
 *   最新 JSON（只读推送，写永远走文件锁）。
 *
 * 由插件 .mcp.json 用 `${BUN}` 拉起；工作区经 KOVA_WORKSPACE 传入。
 */
import { createInterface } from "node:readline";
import { TOOL_DEFS, type ToolCtx } from "./tools";
import { startRealtime } from "./ws";

const SERVER_NAME = "plan";
const SERVER_VERSION = "0.1.0";
const FALLBACK_PROTOCOL = "2025-06-18";
const KNOWN_PROTOCOLS = new Set([
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
]);

const workspace = process.env.KOVA_WORKSPACE?.trim() || process.cwd();
const log = (text: string): void => {
  process.stderr.write(`[plan-mcp] ${text}\n`);
};

const realtime = startRealtime(workspace, log);
const ctx: ToolCtx = {
  workspace,
  notify: (rel) => realtime?.notify(rel),
};

const send = (msg: unknown): void => {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
};

const reply = (id: unknown, result: unknown): void => {
  send({ jsonrpc: "2.0", id, result });
};

const replyError = (id: unknown, code: number, message: string): void => {
  send({ jsonrpc: "2.0", id, error: { code, message } });
};

function handle(message: Record<string, unknown>): void {
  void handleAsync(message).catch((err) => {
    const text = err instanceof Error ? err.message : String(err);
    log(`处理失败：${err instanceof Error ? err.stack ?? text : text}`);
  });
}

async function handleAsync(message: Record<string, unknown>): Promise<void> {
  const { id, method, params } = message;
  // 通知（无 id）：initialized / cancelled 等一律静默
  if (id === undefined || id === null) return;
  switch (method) {
    case "initialize": {
      const p = (params ?? {}) as Record<string, unknown>;
      const requested = typeof p.protocolVersion === "string" ? p.protocolVersion : "";
      reply(id, {
        protocolVersion: KNOWN_PROTOCOLS.has(requested) ? requested : FALLBACK_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions:
          "计划看板（*.plan.json）控制面。文件是唯一事实源，面板会把用户在「计划看板」里的拖动/编辑防抖写回同一文件。" +
          "工作流：plan_list 找档 → plan_get 拿 path/revision/mtimeMs 与任务 id → 用 plan_add / plan_update / plan_move / plan_delete 推进，或 plan_batch 原子批量执行 → 再次 plan_get 验证。\n" +
          "写前永远先 plan_get：你上次写的内容可能已被用户改动。status 可用列 id 或标题（backlog/todo/in_progress/review/done，也接受中文「待办/进行中/待验收/已完成」）；" +
          "列内精确位置用 plan_move 的 beforeId/afterId/index。plan_batch 任一操作失败整批拒绝，不会写半成品。\n" +
          "落盘后本进程内的 WebSocket 会把最新档实时推给已打开的面板；MCP 落盘不会自动开板，需要用户看到时调用 " +
          "open_plugin_panel(plugin:\"plan\", panel:\"plan\", path:\"<档路径>\")。" +
          "想等用户在面板里的手动修改，用 plan_watch 长轮询（传上次 plan_get 的 mtimeMs）。\n" +
          "任务建议拆小、可验收：标题动词开头，description 写清完成标准，checklist 放验收项；执行中及时 plan_move 到 in_progress / review / done，让看板成为真实进度而不是事后补记。",
      });
      return;
    }
    case "ping":
      reply(id, {});
      return;
    case "tools/list":
      reply(id, {
        tools: TOOL_DEFS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      });
      return;
    case "tools/call": {
      const p = (params ?? {}) as Record<string, unknown>;
      const name = typeof p.name === "string" ? p.name : "";
      const tool = TOOL_DEFS.find((t) => t.name === name);
      if (!tool) {
        replyError(id, -32602, `未知工具 "${name}"；可用：${TOOL_DEFS.map((t) => t.name).join(", ")}`);
        return;
      }
      const args =
        p.arguments && typeof p.arguments === "object" && !Array.isArray(p.arguments)
          ? (p.arguments as Record<string, unknown>)
          : {};
      try {
        const payload = await tool.run(args, ctx);
        reply(id, { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        reply(id, { content: [{ type: "text", text: `错误：${message}` }], isError: true });
      }
      return;
    }
    default:
      replyError(id, -32601, `Method not found: ${String(method)}`);
  }
}

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    log("忽略无法解析的输入行");
    return;
  }
  if (!message || typeof message !== "object") return;
  handle(message as Record<string, unknown>);
});
rl.on("close", () => {
  realtime?.stop();
  process.exit(0);
});

const shutdown = (): void => {
  realtime?.stop();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
process.on("uncaughtException", (err) => {
  log(`未捕获异常：${err.stack ?? err.message}`);
});
process.on("unhandledRejection", (err) => {
  log(`未处理 Promise：${err instanceof Error ? err.stack ?? err.message : String(err)}`);
});
