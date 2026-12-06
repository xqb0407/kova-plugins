/**
 * 计划档读写层（MCP 侧）：路径守卫、原子落盘、跨进程锁、批量 ops、长轮询。
 *
 * 文件是唯一事实源：面板经宿主桥写同一份文件，MCP 每次操作都在锁内重新读取，
 * 避免 agent 拿着过期快照覆盖用户刚拖过的看板。WebSocket 只做"落盘后通知"，
 * 不承载数据写入，因此实时通道挂了也不会丢数据（宿主 600ms 轮询兜底）。
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  PLAN_SUFFIX,
  PlanError,
  applyOps,
  emptyPlan,
  normalizeColumns,
  parsePlanJson,
  planStats,
  serializePlan,
  sortTasks,
  titleFromPath,
  type PlanDoc,
  type PlanOp,
  type PlanPriority,
  type ChecklistInput,
} from "../ui/src/model";

const MAX_PLAN_BYTES = 1_500_000;
const MAX_DISCOVER_DEPTH = 4;
const MAX_DISCOVER_DIRS = 240;
const MAX_DISCOVER_FILES = 400;
const SKIP_DIRS = new Set([
  ".git",
  ".kova",
  "node_modules",
  "dist",
  "out",
  ".next",
  ".turbo",
  "build",
  "coverage",
  "vendor",
]);

export type PlanFileRef = {
  workspace: string;
  /** workspace 相对路径，统一使用 "/" 分隔（也是 WebSocket 订阅键） */
  rel: string;
  abs: string;
};

export type PlanRead = {
  ref: PlanFileRef;
  doc: PlanDoc;
  raw: string;
  mtimeMs: number;
  size: number;
};

export type PlanMutation = PlanRead & {
  addedIds: string[];
  updatedIds: string[];
  deletedIds: string[];
};

export type PlanListEntry = {
  path: string;
  title: string;
  revision: number;
  total: number;
  done: number;
  pct: number;
  mtimeMs: number;
  size: number;
  updatedAt: string;
  corrupt?: boolean;
  error?: string;
};

export type PlanTaskInput = {
  id?: string;
  title: string;
  description?: string;
  status?: string;
  priority?: PlanPriority | string | null;
  tags?: string[];
  assignee?: string | null;
  checklist?: ChecklistInput[];
  order?: number;
};

/** 最近一次可观测的落盘时间（WebSocket 侧用它做通知去重） */
export function fileHash(textValue: string): string {
  return createHash("sha1").update(textValue).digest("hex");
}

function fallbackTitleFor(rel: string): string {
  return rel === "plan.plan.json" ? "我的计划" : titleFromPath(rel);
}

function inside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function normalizeRel(raw: string): string {
  const value = raw.trim().replace(/\\/g, "/");
  if (!value) throw new PlanError("path 不能为空");
  if (value.includes("\0")) throw new PlanError("path 含非法字符");
  const parts = value.split("/").filter((part) => part !== "");
  if (parts.some((part) => part === "." || part === "..")) {
    throw new PlanError("path 必须是工作区内的相对路径（不允许 ..）");
  }
  if (value.startsWith("/")) throw new PlanError("path 必须是工作区相对路径");
  return parts.join("/");
}

/** path 归一化：接受相对/绝对（绝对必须落工作区）；缺后缀时补 .plan.json 或给出清晰错误 */
export function resolvePlanInput(workspace: string, input: unknown): PlanFileRef {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw) throw new PlanError("path 不能为空");
  let rel: string;
  if (isAbsolute(raw)) {
    const abs = resolve(raw);
    if (!inside(resolve(workspace), abs)) {
      throw new PlanError(`path 必须在工作区内：${raw}`);
    }
    rel = relative(resolve(workspace), abs).split(sep).join("/");
    if (!rel) throw new PlanError("path 不能是工作区根目录");
  } else {
    rel = normalizeRel(raw);
    if (!rel.toLowerCase().endsWith(PLAN_SUFFIX)) {
      if (/\.json$/i.test(rel)) {
        throw new PlanError(`计划文件必须以 ${PLAN_SUFFIX} 结尾：${rel}`);
      }
      rel = `${rel}${PLAN_SUFFIX}`;
    }
  }
  if (!rel.toLowerCase().endsWith(PLAN_SUFFIX)) {
    throw new PlanError(`计划文件必须以 ${PLAN_SUFFIX} 结尾：${rel}`);
  }
  const abs = resolve(workspace, rel);
  if (!inside(resolve(workspace), abs)) throw new PlanError(`path 越界：${raw}`);
  return { workspace, rel, abs };
}

export function isInsideWorkspace(workspace: string, abs: string): boolean {
  return inside(resolve(workspace), resolve(abs));
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** 浅层盘点工作区计划档（跳过依赖/构建目录；坏档也返回，交给 plan_list 标注） */
export async function discoverPlanFiles(workspace: string): Promise<PlanFileRef[]> {
  const root = resolve(workspace);
  if (!(await isDirectory(root))) return [];
  const out: PlanFileRef[] = [];
  let visited = 0;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length > 0 && visited < MAX_DISCOVER_DIRS && out.length < MAX_DISCOVER_FILES) {
    const current = queue.shift()!;
    visited += 1;
    let entries;
    try {
      entries = await readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (out.length >= MAX_DISCOVER_FILES) break;
      if (entry.isDirectory()) {
        if (current.depth >= MAX_DISCOVER_DEPTH || SKIP_DIRS.has(entry.name)) continue;
        queue.push({ dir: resolve(current.dir, entry.name), depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(PLAN_SUFFIX)) continue;
      const abs = resolve(current.dir, entry.name);
      out.push({
        workspace,
        rel: relative(root, abs).split(sep).join("/"),
        abs,
      });
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

/** 未传 path 时自动选：唯一档直接用，多档列出候选让 agent 明确选择 */
export async function choosePlanRef(workspace: string, input: unknown): Promise<PlanFileRef> {
  const raw = typeof input === "string" ? input.trim() : "";
  if (raw) return resolvePlanInput(workspace, raw);
  const found = await discoverPlanFiles(workspace);
  if (found.length === 0) {
    throw new PlanError(
      `工作区里还没有 ${PLAN_SUFFIX} 计划文件。先用 plan_create 新建（或用 path 指定一个已有档）`,
    );
  }
  if (found.length === 1) return found[0]!;
  const names = found.slice(0, 10).map((f) => f.rel).join("、");
  throw new PlanError(
    `找到 ${found.length} 个计划文件，请用 path 指定：${names}${found.length > 10 ? " …" : ""}`,
  );
}

/* ---------------- 跨进程锁 ---------------- */

const LOCK_STALE_MS = 15_000;
const LOCK_WAIT_MS = 6_000;
const LOCK_RETRY_MS = 40;

export async function withPlanLock<T>(workspace: string, rel: string, fn: () => Promise<T>): Promise<T> {
  const dir = resolve(workspace, ".kova/plan/locks");
  await mkdir(dir, { recursive: true });
  const key = createHash("sha1").update(rel).digest("hex").slice(0, 24);
  const lockPath = resolve(dir, `${key}.lock`);
  const deadline = Date.now() + LOCK_WAIT_MS;
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  for (;;) {
    try {
      handle = await open(lockPath, "wx");
      await handle.writeFile(`${process.pid}\n${new Date().toISOString()}\n`);
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw err;
      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
          await unlink(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() > deadline) {
        throw new PlanError("计划文件正被其他进程修改，请稍后重试");
      }
      await new Promise((r) => setTimeout(r, LOCK_RETRY_MS));
    }
  }
  try {
    return await fn();
  } finally {
    try {
      await handle?.close();
    } catch {}
    try {
      await unlink(lockPath);
    } catch {}
  }
}

/* ---------------- 读写 ---------------- */

export async function readPlanFile(ref: PlanFileRef): Promise<PlanRead> {
  let raw: string;
  try {
    raw = await readFile(ref.abs, "utf8");
  } catch {
    throw new PlanError(
      `计划文件不存在或不可读：${ref.rel}。用 plan_create 新建，或 plan_list 找现有档`,
    );
  }
  let info;
  try {
    info = await stat(ref.abs);
  } catch {
    throw new PlanError(`计划文件不可读：${ref.rel}`);
  }
  let doc: PlanDoc;
  try {
    doc = parsePlanJson(raw, fallbackTitleFor(ref.rel));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new PlanError(`${ref.rel} 不是合法计划 JSON：${message}（文件未被改动）`);
  }
  return { ref, doc, raw, mtimeMs: info.mtimeMs, size: info.size };
}

async function atomicWrite(abs: string, content: string): Promise<void> {
  await mkdir(dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await writeFile(tmp, content, "utf8");
    await rename(tmp, abs);
  } catch (err) {
    try {
      await unlink(tmp);
    } catch {}
    throw err;
  }
}

export async function writePlanFile(
  ref: PlanFileRef,
  doc: PlanDoc,
  notify?: (rel: string) => void,
): Promise<PlanRead> {
  const raw = serializePlan(doc);
  if (Buffer.byteLength(raw, "utf8") > MAX_PLAN_BYTES) {
    throw new PlanError(
      `计划档超过 ${Math.round(MAX_PLAN_BYTES / 1024)}KB，面板无法可靠打开；请精简描述/清单，或拆成多张计划档`,
    );
  }
  await atomicWrite(ref.abs, raw);
  const info = await stat(ref.abs);
  notify?.(ref.rel);
  return { ref, doc, raw, mtimeMs: info.mtimeMs, size: info.size };
}

/** 读 → applyOps → 原子写；整段在跨进程锁内完成 */
export async function mutatePlan(
  workspace: string,
  pathInput: unknown,
  ops: PlanOp[],
  notify?: (rel: string) => void,
): Promise<PlanMutation> {
  const ref = await choosePlanRef(workspace, pathInput);
  return withPlanLock(workspace, ref.rel, async () => {
    const current = await readPlanFile(ref);
    const result = applyOps(current.doc, ops);
    const written = await writePlanFile(ref, result.doc, notify);
    return {
      ...written,
      addedIds: result.addedIds,
      updatedIds: result.updatedIds,
      deletedIds: result.deletedIds,
    };
  });
}

export type CreatePlanOptions = {
  path?: unknown;
  title?: string;
  description?: string;
  columns?: unknown;
  tasks?: PlanTaskInput[];
  overwrite?: boolean;
};

/** 新建计划：默认 plan.plan.json；默认拒绝覆盖已有档 */
export async function createPlan(
  workspace: string,
  opts: CreatePlanOptions,
  notify?: (rel: string) => void,
): Promise<PlanRead & { created: boolean }> {
  const ref = resolvePlanInput(workspace, opts.path || "plan.plan.json");
  return withPlanLock(workspace, ref.rel, async () => {
    const exists = existsSync(ref.abs);
    if (exists && opts.overwrite !== true) {
      throw new PlanError(`计划文件已存在：${ref.rel}。用 plan_get 读取，或传 overwrite:true 覆盖`);
    }
    let doc = emptyPlan(opts.title?.trim() || fallbackTitleFor(ref.rel));
    if (opts.description !== undefined) doc.description = String(opts.description).slice(0, 20_000);
    if (opts.columns !== undefined) doc.columns = normalizeColumns(opts.columns);
    const tasks = Array.isArray(opts.tasks) ? opts.tasks : [];
    if (tasks.length > 0) {
      const ops: PlanOp[] = tasks.map((task) => {
        const { op: _ignored, ...fields } = task as Record<string, unknown>;
        return { op: "task.add", ...fields } as unknown as PlanOp;
      });
      const result = applyOps(doc, ops);
      doc = result.doc;
    } else {
      doc.revision = 1;
      doc.updatedAt = new Date().toISOString();
    }
    doc.tasks = sortTasks(doc);
    const written = await writePlanFile(ref, doc, notify);
    return { ...written, created: !exists };
  });
}

/* ---------------- 盘点/长轮询 ---------------- */

export async function listPlanFiles(workspace: string): Promise<PlanListEntry[]> {
  const refs = await discoverPlanFiles(workspace);
  const entries: PlanListEntry[] = [];
  for (const ref of refs) {
    try {
      const read = await readPlanFile(ref);
      const stats = planStats(read.doc);
      entries.push({
        path: ref.rel,
        title: read.doc.title,
        revision: read.doc.revision,
        total: stats.total,
        done: stats.done,
        pct: stats.pct,
        mtimeMs: read.mtimeMs,
        size: read.size,
        updatedAt: read.doc.updatedAt,
      });
    } catch (err) {
      let info = { mtimeMs: 0, size: 0 };
      try {
        info = await stat(ref.abs);
      } catch {}
      entries.push({
        path: ref.rel,
        title: fallbackTitleFor(ref.rel),
        revision: 0,
        total: 0,
        done: 0,
        pct: 0,
        mtimeMs: info.mtimeMs,
        size: info.size,
        updatedAt: "",
        corrupt: true,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export type WatchPlanResult = {
  changed: boolean;
  timedOut?: boolean;
  missing?: boolean;
  path: string;
  revision?: number;
  mtimeMs?: number;
  plan?: PlanDoc;
};

/** 内容哈希轮询：等面板侧用户拖动/编辑落盘（revision 可能没变，所以不能只看 revision） */
export async function watchPlanFile(
  workspace: string,
  pathInput: unknown,
  opts: { sinceMtimeMs?: number; timeoutMs?: number } = {},
): Promise<WatchPlanResult> {
  const ref = await choosePlanRef(workspace, pathInput);
  let baseline: PlanRead | null = null;
  try {
    baseline = await readPlanFile(ref);
  } catch {
    // 文件可能刚被删除：从当前时刻开始等出现/变化
  }
  const baselineHash = baseline ? fileHash(baseline.raw) : "";
  // 调用方给了上次看到的 mtime：若 watch 开始前文件已经变过，立即返回，
  // 避免漏掉「plan_get → plan_watch」之间的窗口。
  if (baseline && opts.sinceMtimeMs !== undefined && baseline.mtimeMs > opts.sinceMtimeMs + 1) {
    return {
      changed: true,
      path: ref.rel,
      revision: baseline.doc.revision,
      mtimeMs: baseline.mtimeMs,
      plan: baseline.doc,
    };
  }
  const timeout = Math.min(Math.max(Math.floor(opts.timeoutMs ?? 25_000), 1_000), 60_000);
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 350));
    let current: PlanRead;
    try {
      current = await readPlanFile(ref);
    } catch {
      // 文件存在但读到半截/坏 JSON（宿主桥写盘非原子）→ 继续等完整内容；
      // 只有真的被删掉才报 missing。
      if (baseline && !existsSync(ref.abs)) {
        return { changed: true, missing: true, path: ref.rel, mtimeMs: Date.now() };
      }
      continue;
    }
    if (!baseline || fileHash(current.raw) !== baselineHash) {
      return {
        changed: true,
        path: ref.rel,
        revision: current.doc.revision,
        mtimeMs: current.mtimeMs,
        plan: current.doc,
      };
    }
  }
  let revision: number | undefined;
  let mtimeMs: number | undefined;
  try {
    const now = await readPlanFile(ref);
    revision = now.doc.revision;
    mtimeMs = now.mtimeMs;
  } catch {}
  return { changed: false, timedOut: true, path: ref.rel, revision, mtimeMs };
}
