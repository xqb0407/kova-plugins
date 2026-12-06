/**
 * 计划文档模型（纯函数，无 DOM/Node 依赖）。
 *
 * 同一份实现同时被面板（乐观编辑）与 MCP（落盘校验）使用：文档 schema、
 * 状态/优先级归一化、拖拽排序与批量 ops 只有一处定义，避免"面板能拖、
 * agent 一写就坏"的双实现漂移。
 *
 * 文档就是工作区里普通的 `*.plan.json`：
 *   { version, title, description, columns[], tasks[], revision, createdAt, updatedAt }
 * `order` 只在同列内比较（升序），列顺序由 columns 决定。所有写入都走
 * applyOps（含 revision +1），MCP/面板都不会手改字段。
 */

export const PLAN_VERSION = 1 as const;
export const PLAN_SUFFIX = ".plan.json";
export const MAX_TASKS = 1000;
export const MAX_CHECKLIST_ITEMS = 100;
export const MAX_TAGS = 12;
export const MAX_TITLE_CHARS = 200;
export const MAX_DESCRIPTION_CHARS = 20_000;
export const MAX_TAG_CHARS = 32;

export type PlanPriority = "urgent" | "high" | "medium" | "low";

export const PRIORITIES: readonly PlanPriority[] = ["urgent", "high", "medium", "low"];

export const PRIORITY_LABEL: Record<PlanPriority, string> = {
  urgent: "紧急",
  high: "高",
  medium: "中",
  low: "低",
};

export type PlanColumn = {
  id: string;
  title: string;
  hint: string;
};

export type PlanChecklistItem = {
  id: string;
  text: string;
  done: boolean;
};

export type PlanTask = {
  id: string;
  title: string;
  description: string;
  status: string;
  priority: PlanPriority | null;
  tags: string[];
  assignee: string | null;
  checklist: PlanChecklistItem[];
  order: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

export type PlanDoc = {
  version: typeof PLAN_VERSION;
  title: string;
  description: string;
  columns: PlanColumn[];
  tasks: PlanTask[];
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export type PlanStats = {
  total: number;
  done: number;
  open: number;
  pct: number;
  byStatus: Record<string, { total: number; done: number }>;
  checklist: { total: number; done: number; pct: number };
};

/* ---------------- 默认列 ---------------- */

export const DEFAULT_COLUMNS: readonly PlanColumn[] = [
  { id: "backlog", title: "Backlog", hint: "待整理的想法与候选任务" },
  { id: "todo", title: "待办", hint: "已排期、尚未开始" },
  { id: "in_progress", title: "进行中", hint: "正在推进" },
  { id: "review", title: "待验收", hint: "等待确认或评审" },
  { id: "done", title: "已完成", hint: "完成并归档" },
];

/* ---------------- 错误与基础工具 ---------------- */

export class PlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlanError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isoOr(value: unknown, fallback: string): string {
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return fallback;
}

function clampText(value: unknown, max: number): string {
  return text(value).replace(/\r\n/g, "\n").slice(0, max);
}

/** 随机 6 位十六进制（任务/清单 id 的人读尾巴） */
function randomHex(bytes = 4): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.getRandomValues) {
    const buf = new Uint8Array(bytes);
    c.getRandomValues(buf);
    return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  let out = "";
  for (let i = 0; i < bytes * 2; i++) out += Math.floor(Math.random() * 16).toString(16);
  return out;
}

export function newTaskId(): string {
  return `t_${randomHex(4)}`;
}

export function newChecklistId(): string {
  return `c_${randomHex(3)}`;
}

export function nowIso(now: Date = new Date()): string {
  return now.toISOString();
}

export function isPlanFilePath(path: string): boolean {
  return path.trim().toLowerCase().endsWith(PLAN_SUFFIX);
}

/** 路径 → 计划显示名（去掉目录与 .plan.json 后缀） */
export function titleFromPath(path: string): string {
  const base = path.split(/[/\\]/).pop() ?? path;
  const name = base.replace(/\.plan\.json$/i, "").trim();
  return name || "未命名计划";
}

export function clonePlan<T>(value: T): T {
  const sc = (globalThis as { structuredClone?: <U>(v: U) => U }).structuredClone;
  if (sc) return sc(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

export function serializePlan(doc: PlanDoc): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/* ---------------- 状态列 ---------------- */

const STATUS_ALIASES: Record<string, string> = {
  backlog: "backlog",
  icebox: "backlog",
  想法: "backlog",
  todo: "todo",
  "to-do": "todo",
  ready: "todo",
  待办: "todo",
  待处理: "todo",
  in_progress: "in_progress",
  "in-progress": "in_progress",
  doing: "in_progress",
  progress: "in_progress",
  进行中: "in_progress",
  review: "review",
  verify: "review",
  qa: "review",
  待验收: "review",
  验收: "review",
  done: "done",
  complete: "done",
  completed: "done",
  已完成: "done",
  完成: "done",
};

/**
 * 把 agent/用户给的 status 解析成文档里的列 id。
 * 依次尝试：id 精确、标题精确、id/标题大小写不敏感、常见别名。
 */
export function resolveStatus(columns: readonly PlanColumn[], input: unknown): string | null {
  const raw = text(input).trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  for (const c of columns) if (c.id === raw) return c.id;
  for (const c of columns) if (c.title === raw) return c.id;
  for (const c of columns) if (c.id.toLowerCase() === lower) return c.id;
  for (const c of columns) if (c.title.toLowerCase() === lower) return c.id;
  const alias = STATUS_ALIASES[lower] ?? STATUS_ALIASES[raw];
  if (!alias) return null;
  const hit = columns.find((c) => c.id === alias);
  return hit ? hit.id : null;
}

function requireStatus(doc: PlanDoc, input: unknown, label: string): string {
  if (input === undefined || input === null || (typeof input === "string" && input.trim() === "")) {
    return doc.columns[0]!.id;
  }
  if (typeof input !== "string") throw new PlanError(`${label} 必须是字符串（列 id 或标题）`);
  const id = resolveStatus(doc.columns, input);
  if (!id) {
    const available = doc.columns.map((c) => `${c.id}(${c.title})`).join("、");
    throw new PlanError(`${label}「${input}」不是有效状态。可用：${available}`);
  }
  return id;
}

/** 完成列：优先语义列 done，其次最后一列（自定义列时兜底） */
export function doneStatusOf(doc: PlanDoc): string {
  return doc.columns.find((c) => c.id === "done")?.id ?? doc.columns[doc.columns.length - 1]!.id;
}

/* ---------------- 优先级 ---------------- */

const PRIORITY_ALIASES: Record<string, PlanPriority> = {
  urgent: "urgent",
  p0: "urgent",
  critical: "urgent",
  blocker: "urgent",
  紧急: "urgent",
  high: "high",
  p1: "high",
  高: "high",
  medium: "medium",
  normal: "medium",
  p2: "medium",
  中: "medium",
  low: "low",
  p3: "low",
  低: "low",
};

export function parsePriority(input: unknown): PlanPriority | null {
  if (input === null || input === undefined) return null;
  const raw = text(input).trim().toLowerCase();
  if (!raw) return null;
  return PRIORITY_ALIASES[raw] ?? null;
}

const NO_PRIORITY = new Set(["", "none", "no", "null", "n/a", "无", "不设"]);

function resolveStatusStrict(doc: PlanDoc, input: unknown, label: string): string {
  if (typeof input !== "string" || !input.trim()) throw new PlanError(`${label} 必须是列 id 或标题`);
  const id = resolveStatus(doc.columns, input);
  if (!id) {
    const available = doc.columns.map((c) => `${c.id}(${c.title})`).join("、");
    throw new PlanError(`${label}「${input}」不是有效状态。可用：${available}`);
  }
  return id;
}

function requirePriority(input: unknown, label: string): PlanPriority | null {
  if (input === null || input === undefined) return null;
  if (typeof input !== "string") throw new PlanError(`${label} 必须是字符串或 null`);
  const raw = input.trim();
  if (NO_PRIORITY.has(raw.toLowerCase())) return null;
  const parsed = parsePriority(raw);
  if (!parsed) throw new PlanError(`${label}「${input}」不是有效优先级。可用：urgent / high / medium / low（或 null）`);
  return parsed;
}

/* ---------------- 归一化 ---------------- */

function idFromTitle(title: string, fallback: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return slug || fallback;
}

function validId(value: unknown): string | null {
  const raw = text(value).trim();
  return /^[A-Za-z0-9_-]{1,64}$/.test(raw) ? raw : null;
}

function normalizeColumn(raw: unknown, index: number, seen: Set<string>): PlanColumn | null {
  const src = isRecord(raw) ? raw : typeof raw === "string" ? { title: raw } : null;
  if (!src) return null;
  const title = clampText(src.title ?? src.name, 80).trim() || `列 ${index + 1}`;
  let id = validId(src.id) ?? idFromTitle(title, `col_${index + 1}`);
  while (seen.has(id)) id = `${id}_${index + 1}`.slice(0, 64);
  seen.add(id);
  return { id, title, hint: clampText(src.hint, 120).trim() };
}

export function normalizeColumns(raw: unknown): PlanColumn[] {
  if (!Array.isArray(raw)) return clonePlan(DEFAULT_COLUMNS) as PlanColumn[];
  const seen = new Set<string>();
  const out = raw
    .map((item, i) => normalizeColumn(item, i, seen))
    .filter((c): c is PlanColumn => c !== null)
    .slice(0, 8);
  return out.length > 0 ? out : (clonePlan(DEFAULT_COLUMNS) as PlanColumn[]);
}

function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const tag = clampText(item, MAX_TAG_CHARS).trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

export function normalizeChecklist(raw: unknown): PlanChecklistItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: PlanChecklistItem[] = [];
  for (const item of raw) {
    const src: Record<string, unknown> = isRecord(item) ? item : { text: item };
    const label = clampText(src.text ?? src.title, 400).trim();
    if (!label) continue;
    let id = validId(src.id) ?? newChecklistId();
    while (seen.has(id)) id = newChecklistId();
    seen.add(id);
    out.push({ id, text: label, done: src.done === true });
    if (out.length >= MAX_CHECKLIST_ITEMS) break;
  }
  return out;
}

function normalizeTask(
  raw: unknown,
  columns: readonly PlanColumn[],
  index: number,
  seen: Set<string>,
  fallbackNow: string,
): PlanTask | null {
  const src = isRecord(raw) ? raw : typeof raw === "string" ? { title: raw } : null;
  if (!src) return null;
  const title = clampText(src.title ?? src.name, MAX_TITLE_CHARS).trim();
  if (!title) return null;
  let id = validId(src.id) ?? "";
  if (!id || seen.has(id)) {
    do id = newTaskId();
    while (seen.has(id));
  }
  seen.add(id);
  const status = resolveStatus(columns, src.status) ?? columns[0]!.id;
  const priority = parsePriority(src.priority);
  const createdAt = isoOr(src.createdAt, fallbackNow);
  const updatedAt = isoOr(src.updatedAt, createdAt);
  return {
    id,
    title,
    description: clampText(src.description, MAX_DESCRIPTION_CHARS),
    status,
    priority,
    tags: normalizeTags(src.tags),
    assignee: clampText(src.assignee, 80).trim() || null,
    checklist: normalizeChecklist(src.checklist),
    order: finite(src.order) ?? (index + 1) * 1024,
    createdAt,
    updatedAt,
    completedAt:
      status === (columns.find((c) => c.id === "done")?.id ?? columns[columns.length - 1]!.id)
        ? isoOr(src.completedAt, updatedAt)
        : null,
  };
}

export function emptyPlan(title = "未命名计划"): PlanDoc {
  const now = nowIso();
  return {
    version: PLAN_VERSION,
    title: clampText(title, 120).trim() || "未命名计划",
    description: "",
    columns: clonePlan(DEFAULT_COLUMNS) as PlanColumn[],
    tasks: [],
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * 容错归一化：未知字段忽略、坏任务丢弃、未知状态落回首列。
 * 用于面板打开手改档与 MCP 读档；真正写盘前仍会经过 applyOps 校验。
 */
export function normalizePlan(raw: unknown, fallbackTitle = "未命名计划"): PlanDoc {
  const src = isRecord(raw) ? raw : {};
  const now = nowIso();
  const columns = normalizeColumns(src.columns);
  const seen = new Set<string>();
  const rawTasks = Array.isArray(src.tasks) ? src.tasks : Array.isArray(src.items) ? src.items : [];
  const tasks: PlanTask[] = [];
  for (const [i, item] of rawTasks.entries()) {
    const task = normalizeTask(item, columns, i, seen, now);
    if (task) tasks.push(task);
    if (tasks.length >= MAX_TASKS) break;
  }
  const doc: PlanDoc = {
    version: PLAN_VERSION,
    title: clampText(src.title ?? src.name, 120).trim() || fallbackTitle,
    description: clampText(src.description, MAX_DESCRIPTION_CHARS),
    columns,
    tasks,
    revision: Math.max(0, Math.floor(finite(src.revision) ?? 0)),
    createdAt: isoOr(src.createdAt, now),
    updatedAt: isoOr(src.updatedAt, now),
  };
  doc.tasks = sortTasks(doc);
  return doc;
}

/** JSON 文本 → 文档；解析失败抛出可读错误（调用方不得静默覆盖坏档） */
export function parsePlanJson(json: string, fallbackTitle = "未命名计划"): PlanDoc {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new PlanError(`JSON 解析失败：${message}`);
  }
  if (!isRecord(parsed)) throw new PlanError("计划文件顶层必须是 JSON 对象");
  return normalizePlan(parsed, fallbackTitle);
}

/* ---------------- 排序 ---------------- */

function compareOrder(a: PlanTask, b: PlanTask): number {
  if (a.order !== b.order) return a.order - b.order;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function tasksInColumn(doc: PlanDoc, status: string): PlanTask[] {
  return doc.tasks.filter((t) => t.status === status).sort(compareOrder);
}

/** 稳定排序：先按列顺序、列内按 order/创建时间（文件写入后 diff 更安静） */
export function sortTasks(doc: PlanDoc): PlanTask[] {
  const index = new Map(doc.columns.map((c, i) => [c.id, i]));
  return [...doc.tasks].sort((a, b) => {
    const ca = index.get(a.status) ?? doc.columns.length;
    const cb = index.get(b.status) ?? doc.columns.length;
    if (ca !== cb) return ca - cb;
    return compareOrder(a, b);
  });
}

/* ---------------- 进度 ---------------- */

export function planStats(doc: PlanDoc): PlanStats {
  const doneStatus = doneStatusOf(doc);
  const byStatus: Record<string, { total: number; done: number }> = {};
  for (const c of doc.columns) byStatus[c.id] = { total: 0, done: 0 };
  let done = 0;
  let checklistTotal = 0;
  let checklistDone = 0;
  for (const task of doc.tasks) {
    const bucket = (byStatus[task.status] ??= { total: 0, done: 0 });
    bucket.total += 1;
    if (task.status === doneStatus) {
      bucket.done += 1;
      done += 1;
    }
    for (const item of task.checklist) {
      checklistTotal += 1;
      if (item.done) checklistDone += 1;
    }
  }
  const total = doc.tasks.length;
  return {
    total,
    done,
    open: total - done,
    pct: total > 0 ? Math.round((done / total) * 100) : 0,
    byStatus,
    checklist: {
      total: checklistTotal,
      done: checklistDone,
      pct: checklistTotal > 0 ? Math.round((checklistDone / checklistTotal) * 100) : 0,
    },
  };
}

/* ---------------- 模糊筛选（面板搜索） ---------------- */

export function filterTasks(doc: PlanDoc, query: string): PlanTask[] {
  const q = query.trim().toLowerCase();
  if (!q) return doc.tasks;
  return doc.tasks.filter((task) => {
    const hay = [task.title, task.description, task.assignee ?? "", task.id, ...task.tags]
      .join("\n")
      .toLowerCase();
    return q.split(/\s+/).every((part) => hay.includes(part));
  });
}

/* ---------------- 列内排序计算 ---------------- */

function gapOrder(prev: PlanTask | undefined, next: PlanTask | undefined): number {
  if (prev && next) {
    if (next.order - prev.order > 1) return (prev.order + next.order) / 2;
    return prev.order + 0.5;
  }
  if (next) return next.order - 1024;
  if (prev) return prev.order + 1024;
  return 1024;
}

type Placement = { beforeId?: unknown; afterId?: unknown; index?: unknown };

/** 计算插入列内某位置的 order；排除正在移动的任务自身 */
function orderForPlacement(doc: PlanDoc, status: string, placement: Placement, excludeId?: string): number {
  const list = tasksInColumn(doc, status).filter((t) => t.id !== excludeId);
  const beforeId = text(placement.beforeId).trim();
  const afterId = text(placement.afterId).trim();
  let index = list.length;
  if (beforeId) {
    const at = list.findIndex((t) => t.id === beforeId);
    if (at < 0) throw new PlanError(`beforeId「${beforeId}」不在列「${status}」中`);
    index = at;
  } else if (afterId) {
    const at = list.findIndex((t) => t.id === afterId);
    if (at < 0) throw new PlanError(`afterId「${afterId}」不在列「${status}」中`);
    index = at + 1;
  } else if (placement.index !== undefined && placement.index !== null) {
    const raw = finite(placement.index);
    if (raw === null) throw new PlanError("index 必须是数字");
    index = Math.max(0, Math.min(list.length, Math.trunc(raw)));
  }
  return gapOrder(list[index - 1], list[index]);
}

/** order 挤到无法再分时（同一位置反复拖），按 1024 重新铺开整列 */
function rebalanceColumn(doc: PlanDoc, status: string): void {
  const list = tasksInColumn(doc, status);
  for (let i = 0; i < list.length; i++) list[i]!.order = (i + 1) * 1024;
}

/** 仅当列内相邻 order 已挤到不可再分时才重排（避免改个标题也重写所有 order） */
function ensureColumnOrder(doc: PlanDoc, status: string): void {
  const list = tasksInColumn(doc, status);
  for (let i = 1; i < list.length; i++) {
    if (list[i]!.order - list[i - 1]!.order < 0.5) {
      rebalanceColumn(doc, status);
      return;
    }
  }
}

/* ---------------- 操作（面板与 MCP 共用） ---------------- */

export type ChecklistInput = string | { id?: string; text: string; done?: boolean };

export type TaskAddOp = {
  op: "task.add";
  id?: string;
  title: string;
  description?: string;
  status?: string;
  priority?: PlanPriority | string | null;
  tags?: string[];
  assignee?: string | null;
  checklist?: ChecklistInput[];
  order?: number;
  beforeId?: string;
  afterId?: string;
  index?: number;
};

export type TaskPatch = {
  title?: string;
  description?: string;
  status?: string;
  priority?: PlanPriority | string | null;
  tags?: string[];
  assignee?: string | null;
  checklist?: ChecklistInput[];
  order?: number;
};

export type TaskUpdateOp = {
  op: "task.update";
  id: string;
  patch: TaskPatch;
};

export type TaskMoveOp = {
  op: "task.move";
  id: string;
  status?: string;
  beforeId?: string;
  afterId?: string;
  index?: number;
};

export type TaskDeleteOp = {
  op: "task.delete";
  id: string;
};

export type PlanUpdateOp = {
  op: "plan.update";
  title?: string;
  description?: string;
  columns?: Array<{ id?: string; title: string; hint?: string } | string>;
};

export type PlanOp = TaskAddOp | TaskUpdateOp | TaskMoveOp | TaskDeleteOp | PlanUpdateOp;

export type ApplyResult = {
  doc: PlanDoc;
  addedIds: string[];
  updatedIds: string[];
  deletedIds: string[];
};

function assertKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new PlanError(`${label} 含未知字段「${key}」。可用：${allowed.join(" / ")}`);
    }
  }
}

function opLabel(op: unknown, index: number): string {
  return isRecord(op) && typeof op.op === "string" ? `第 ${index + 1} 个操作（${op.op}）` : `第 ${index + 1} 个操作`;
}

function findTaskOrThrow(doc: PlanDoc, id: unknown): PlanTask {
  const wanted = text(id).trim();
  if (!wanted) throw new PlanError("缺少任务 id");
  const task = doc.tasks.find((t) => t.id === wanted);
  if (!task) {
    const sample = doc.tasks.slice(0, 8).map((t) => `${t.id}「${t.title}」`).join("、");
    throw new PlanError(`任务「${wanted}」不存在。${sample ? `现有：${sample}` : "计划里还没有任务"}`);
  }
  return task;
}

const ADD_FIELDS = ["op", "id", "title", "description", "status", "priority", "tags", "assignee", "checklist", "order", "beforeId", "afterId", "index"] as const;
const UPDATE_FIELDS = ["op", "id", "patch"] as const;
const PATCH_FIELDS = ["title", "description", "status", "priority", "tags", "assignee", "checklist", "order"] as const;
const MOVE_FIELDS = ["op", "id", "status", "beforeId", "afterId", "index"] as const;
const DELETE_FIELDS = ["op", "id"] as const;
const PLAN_UPDATE_FIELDS = ["op", "title", "description", "columns"] as const;

function addTask(doc: PlanDoc, op: TaskAddOp, now: string, seenIds: Set<string>, added: string[]): PlanTask {
  if (!isRecord(op)) throw new PlanError("task.add 必须是对象");
  assertKeys(op, ADD_FIELDS, "task.add");
  const title = clampText(op.title, MAX_TITLE_CHARS).trim();
  if (!title) throw new PlanError("task.add 缺少 title");
  if (doc.tasks.length >= MAX_TASKS) throw new PlanError(`任务数已达上限 ${MAX_TASKS}`);
  let id = validId(op.id) ?? "";
  if (id && seenIds.has(id)) throw new PlanError(`任务 id「${id}」已存在`);
  if (!id) {
    do id = newTaskId();
    while (seenIds.has(id));
  }
  seenIds.add(id);
  const status = requireStatus(doc, op.status, "status");
  const order = finite(op.order) ?? orderForPlacement(doc, status, op);
  const task: PlanTask = {
    id,
    title,
    description: clampText(op.description, MAX_DESCRIPTION_CHARS),
    status,
    priority: requirePriority(op.priority, "priority"),
    tags: normalizeTags(op.tags),
    assignee: clampText(op.assignee, 80).trim() || null,
    checklist: normalizeChecklist(op.checklist),
    order,
    createdAt: now,
    updatedAt: now,
    completedAt: status === doneStatusOf(doc) ? now : null,
  };
  doc.tasks.push(task);
  added.push(id);
  return task;
}

function updateTask(doc: PlanDoc, op: TaskUpdateOp, now: string, updated: string[]): PlanTask {
  if (!isRecord(op)) throw new PlanError("task.update 必须是对象");
  assertKeys(op, UPDATE_FIELDS, "task.update");
  const task = findTaskOrThrow(doc, op.id);
  const patch = op.patch;
  if (!isRecord(patch)) throw new PlanError(`task.update「${task.id}」缺少 patch 对象`);
  assertKeys(patch, PATCH_FIELDS, `task.update「${task.id}」的 patch`);
  if (patch.title !== undefined) {
    const title = clampText(patch.title, MAX_TITLE_CHARS).trim();
    if (!title) throw new PlanError(`task.update「${task.id}」的 title 不能为空`);
    task.title = title;
  }
  if (patch.description !== undefined) task.description = clampText(patch.description, MAX_DESCRIPTION_CHARS);
  if (patch.priority !== undefined) task.priority = requirePriority(patch.priority, "priority");
  if (patch.tags !== undefined) task.tags = normalizeTags(patch.tags);
  if (patch.assignee !== undefined) task.assignee = clampText(patch.assignee, 80).trim() || null;
  if (patch.checklist !== undefined) task.checklist = normalizeChecklist(patch.checklist);
  const nextStatus =
    patch.status !== undefined ? resolveStatusStrict(doc, patch.status, "status") : task.status;
  const statusChanged = nextStatus !== task.status;
  if (patch.order !== undefined) {
    const order = finite(patch.order);
    if (order === null) throw new PlanError(`task.update「${task.id}」的 order 必须是数字`);
    task.order = order;
  } else if (statusChanged) {
    task.order = orderForPlacement(doc, nextStatus, {}, task.id);
  }
  if (statusChanged) {
    task.status = nextStatus;
    task.completedAt = nextStatus === doneStatusOf(doc) ? now : null;
  }
  task.updatedAt = now;
  if (!updated.includes(task.id)) updated.push(task.id);
  return task;
}

function moveTask(doc: PlanDoc, op: TaskMoveOp, now: string, updated: string[]): PlanTask {
  if (!isRecord(op)) throw new PlanError("task.move 必须是对象");
  assertKeys(op, MOVE_FIELDS, "task.move");
  const task = findTaskOrThrow(doc, op.id);
  const status = op.status !== undefined ? resolveStatusStrict(doc, op.status, "status") : task.status;
  task.order = orderForPlacement(doc, status, op, task.id);
  if (status !== task.status) {
    task.status = status;
    task.completedAt = status === doneStatusOf(doc) ? now : null;
  }
  task.updatedAt = now;
  if (!updated.includes(task.id)) updated.push(task.id);
  return task;
}

function deleteTask(doc: PlanDoc, op: TaskDeleteOp, deleted: string[]): void {
  if (!isRecord(op)) throw new PlanError("task.delete 必须是对象");
  assertKeys(op, DELETE_FIELDS, "task.delete");
  const task = findTaskOrThrow(doc, op.id);
  doc.tasks = doc.tasks.filter((t) => t.id !== task.id);
  deleted.push(task.id);
}

function updatePlan(doc: PlanDoc, op: PlanUpdateOp): void {
  if (!isRecord(op)) throw new PlanError("plan.update 必须是对象");
  assertKeys(op, PLAN_UPDATE_FIELDS, "plan.update");
  let touched = false;
  if (op.title !== undefined) {
    const title = clampText(op.title, 120).trim();
    if (!title) throw new PlanError("计划标题不能为空");
    doc.title = title;
    touched = true;
  }
  if (op.description !== undefined) {
    doc.description = clampText(op.description, MAX_DESCRIPTION_CHARS);
    touched = true;
  }
  if (op.columns !== undefined) {
    if (!Array.isArray(op.columns) || op.columns.length === 0) {
      throw new PlanError("columns 必须是非空数组");
    }
    const next = normalizeColumns(op.columns);
    const ids = new Set(next.map((c) => c.id));
    for (const task of doc.tasks) {
      if (!ids.has(task.status)) {
        throw new PlanError(
          `列「${task.status}」还有任务在使用，不能删除；先移动这些任务或保留该列`,
        );
      }
    }
    // 保留同 id 列的 hint，避免 agent 只传标题时把提示丢掉
    const prev = new Map(doc.columns.map((c) => [c.id, c]));
    doc.columns = next.map((c) => ({ ...c, hint: c.hint || prev.get(c.id)?.hint || "" }));
    touched = true;
  }
  if (!touched) throw new PlanError("plan.update 未提供 title / description / columns");
}

/**
 * 按序执行操作；任一条校验失败整体拒绝（调用方不会拿到半成品文档）。
 * revision 整体 +1，tasks 重新按列/order 排序，便于落盘后稳定 diff。
 */
export function applyOps(doc: PlanDoc, ops: PlanOp[], now: Date = new Date()): ApplyResult {
  if (!Array.isArray(ops) || ops.length === 0) throw new PlanError("ops 不能为空");
  if (ops.length > 200) throw new PlanError("单次最多 200 个操作");
  const next = clonePlan(doc);
  const stamp = nowIso(now);
  const seenIds = new Set(next.tasks.map((t) => t.id));
  const addedIds: string[] = [];
  const updatedIds: string[] = [];
  const deletedIds: string[] = [];
  const orderTouched = new Set<string>();

  for (const [i, raw] of ops.entries()) {
    if (!isRecord(raw)) throw new PlanError(`${opLabel(raw, i)}必须是对象`);
    const op = raw.op;
    try {
      switch (op) {
        case "task.add": {
          const task = addTask(next, raw as TaskAddOp, stamp, seenIds, addedIds);
          orderTouched.add(task.status);
          break;
        }
        case "task.update": {
          const task = updateTask(next, raw as unknown as TaskUpdateOp, stamp, updatedIds);
          orderTouched.add(task.status);
          break;
        }
        case "task.move": {
          const task = moveTask(next, raw as unknown as TaskMoveOp, stamp, updatedIds);
          orderTouched.add(task.status);
          break;
        }
        case "task.delete":
          deleteTask(next, raw as unknown as TaskDeleteOp, deletedIds);
          break;
        case "plan.update":
          updatePlan(next, raw as unknown as PlanUpdateOp);
          break;
        default:
          throw new PlanError(
            `未知 op「${String(op)}」。可用：task.add / task.update / task.move / task.delete / plan.update`,
          );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new PlanError(`${opLabel(raw, i)}失败：${message}`);
    }
  }

  for (const status of orderTouched) ensureColumnOrder(next, status);
  next.tasks = sortTasks(next);
  next.revision = Math.max(0, Math.floor(next.revision)) + 1;
  next.updatedAt = stamp;
  return { doc: next, addedIds, updatedIds, deletedIds };
}
