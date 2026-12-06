/**
 * wiki-mcp：项目 Wiki 的仓库侧工具面（stdio，NDJSON JSON-RPC 2.0）。
 *
 * 与 rea 插件同款手写协议循环（零依赖）：只实现 initialize /
 * notifications.initialized / ping / tools/list / tools/call；stdout 只写协议行，
 * 日志走 stderr。工作区根经 KOVA_WORKSPACE 传入（.mcp.json 的 `${WORKSPACE}`）。
 *
 * 工具全部只读：不写仓库、不联网。资料库读写仍由宿主 kb_* 工具负责。
 */
import { createInterface } from "node:readline";
import { TOOL_DEFS, callTool, type ToolCtx } from "./tools";

const SERVER_NAME = "wiki";
const SERVER_VERSION = "0.1.0";
const FALLBACK_PROTOCOL = "2025-06-18";
const KNOWN_PROTOCOLS = new Set([
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
]);

// 工作区占位符可能因启动早于工作区就绪而未展开（字面量 "${WORKSPACE}"）：
// 这种情况视为没有工作区，由每次调用的 root 参数补齐（见 tools.resolveRoot）
const rawWorkspace = process.env.KOVA_WORKSPACE?.trim() ?? "";
const workspace =
  rawWorkspace && !rawWorkspace.includes("${") ? rawWorkspace : "";
const ctx: ToolCtx = { workspace };

const log = (text: string): void => {
  process.stderr.write(`[wiki-mcp] ${text}\n`);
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

async function handleAsync(message: Record<string, unknown>): Promise<void> {
  const { id, method, params } = message;
  if (id === undefined || id === null) return;

  switch (method) {
    case "initialize": {
      const p = (params ?? {}) as Record<string, unknown>;
      const requested = typeof p.protocolVersion === "string" ? p.protocolVersion : "";
      reply(id, {
        protocolVersion: KNOWN_PROTOCOLS.has(requested) ? requested : FALLBACK_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      });
      return;
    }
    case "ping":
      reply(id, {});
      return;
    case "tools/list":
      reply(id, { tools: TOOL_DEFS });
      return;
    case "tools/call": {
      const p = (params ?? {}) as Record<string, unknown>;
      const name = typeof p.name === "string" ? p.name : "";
      const args = (p.arguments ?? {}) as Record<string, unknown>;
      try {
        const result = await callTool(ctx, name, args);
        reply(id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          isError: false,
        });
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        log(`tool ${name} failed: ${text}`);
        reply(id, {
          content: [{ type: "text", text: `工具执行失败：${text}` }],
          isError: true,
        });
      }
      return;
    }
    default:
      replyError(id, -32601, `method not found: ${String(method)}`);
  }
}

function handle(line: string): void {
  const text = line.trim();
  if (!text) return;
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(text) as Record<string, unknown>;
  } catch {
    log("无法解析的输入行");
    return;
  }
  void handleAsync(message).catch((err) => {
    log(`处理失败：${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    const id = message.id;
    if (id !== undefined && id !== null) replyError(id, -32603, "internal error");
  });
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", handle);
rl.on("close", () => process.exit(0));
log(`started (workspace=${workspace})`);
