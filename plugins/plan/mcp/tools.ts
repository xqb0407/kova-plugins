/**
 * plan MCP 工具面（9 件套）。
 *
 * 设计原则：
 * - 文件是唯一事实源：每次写都在锁内重新读取，agent 不会拿过期快照覆盖用户拖拽；
 * - 批量优先：plan_batch / plan_add 一次落盘一批任务，面板每落一次盘就刷新一次；
 * - 返回体克制：写操作只回 ids + 进度，不把整张计划塞回上下文（要看再 plan_get）；
 * - 错误可操作：状态/任务 id 不存在时列出可用值，路径/后缀给出下一步。
 */
import {
  PlanError,
  filterTasks,
  planStats,
  resolveStatus,
  type PlanOp,
  type PlanTask,
  type TaskPatch,
} from "../ui/src/model";
import {
  createPlan,
  listPlanFiles,
  mutatePlan,
  readPlanFile,
  watchPlanFile,
  choosePlanRef,
  type PlanTaskInput,
  type PlanRead,
} from "./store";

export type ToolCtx = {
  workspace: string;
  notify: (rel: string) => void;
};

export type ToolDef = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>, ctx: ToolCtx) => Promise<unknown> | unknown;
};

/* ---------------- schema 片段 ---------------- */

const pathSchema = {
  type: "string",
  description:
    "计划文件路径（工作区相对或绝对，必须以 .plan.json 结尾）。省略时自动选择唯一的计划档；有多个时会列出候选。",
};

const prioritySchema = {
  type: ["string", "null"],
  enum: ["urgent", "high", "medium", "low", null],
  description: "优先级：urgent / high / medium / low；null 或省略表示不设。也接受 p0-p3。",
};

const checklistSchema = {
  type: "array",
  description: "验收清单项；字符串等价于未完成项。",
  items: {
    anyOf: [
      { type: "string" },
      {
        type: "object",
        properties: {
          id: { type: "string" },
          text: { type: "string" },
          done: { type: "boolean" },
        },
        required: ["text"],
        additionalProperties: false,
      },
    ],
  },
};

const taskInputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "可选；省略自动生成稳定 id" },
    title: { type: "string", description: "任务标题（必填，≤200 字）" },
    description: { type: "string", description: "任务说明 / 验收上下文" },
    status: {
      type: "string",
      description:
        "列 id 或列标题；缺省为第一列（默认 backlog）。内置列：backlog / todo / in_progress / review / done，也接受「待办 / 进行中 / 待验收 / 已完成」",
    },
    priority: prioritySchema,
    tags: { type: "array", items: { type: "string" }, description: "标签，最多 12 个" },
    assignee: { type: ["string", "null"], description: "负责人；null 表示未分配" },
    checklist: checklistSchema,
    order: { type: "number", description: "列内排序值；通常省略，用 beforeId/afterId/index 更直观" },
    beforeId: { type: "string", description: "插到该任务之前（同列任务 id）" },
    afterId: { type: "string", description: "插到该任务之后（同列任务 id）" },
    index: { type: "number", description: "插到列内第几个位置（0 起）" },
  },
  required: ["title"],
  additionalProperties: false,
};

const taskPatchSchema = {
  type: "object",
  properties: {
    title: { type: "string" },
    description: { type: "string" },
    status: { type: "string" },
    priority: prioritySchema,
    tags: { type: "array", items: { type: "string" } },
    assignee: { type: ["string", "null"] },
    checklist: checklistSchema,
    order: { type: "number" },
  },
  additionalProperties: false,
};

const columnsSchema = {
  type: "array",
  maxItems: 8,
  description: "自定义列（最多 8 列）；元素可以是标题字符串或 {id,title,hint} 对象。",
  items: {
    anyOf: [
      { type: "string" },
      {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          hint: { type: "string" },
        },
        required: ["title"],
        additionalProperties: false,
      },
    ],
  },
};

const batchOpSchema = {
  type: "object",
  description:
    "操作对象：{op:'task.add',...} / {op:'task.update',id,patch} / {op:'task.move',id,status,beforeId?} / {op:'task.delete',id} / {op:'plan.update',title?,description?,columns?}",
  properties: {
    op: { type: "string", enum: ["task.add", "task.update", "task.move", "task.delete", "plan.update"] },
    id: { type: "string" },
    title: { type: "string" },
    description: { type: "string" },
    status: { type: "string" },
    priority: prioritySchema,
    tags: { type: "array", items: { type: "string" } },
    assignee: { type: ["string", "null"] },
    checklist: checklistSchema,
    order: { type: "number" },
    beforeId: { type: "string" },
    afterId: { type: "string" },
    index: { type: "number" },
    patch: taskPatchSchema,
    columns: columnsSchema,
  },
  required: ["op"],
  additionalProperties: false,
};

/* ---------------- 参数校验 ---------------- */

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function optStr(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new PlanError("字符串参数类型不对");
  return value;
}

function arrayArg(value: unknown, label: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new PlanError(`${label} 必须是非空数组`);
  }
  if (value.length > max) throw new PlanError(`${label} 最多 ${max} 条`);
  return value;
}

function intArg(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null) return fallback;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) throw new PlanError("数字参数类型不对");
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

const PATCH_FIELDS = new Set([
  "title",
  "description",
  "status",
  "priority",
  "tags",
  "assignee",
  "checklist",
  "order",
]);

function updatePatch(raw: unknown): { id: string; patch: TaskPatch } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new PlanError("updates 里的每一项必须是对象");
  }
  const src = raw as Record<string, unknown>;
  const id = str(src.id);
  if (!id) throw new PlanError("updates 里缺少 id");
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(src)) {
    if (key === "id") continue;
    if (!PATCH_FIELDS.has(key)) {
      throw new PlanError(`未知更新字段「${key}」。可用：${[...PATCH_FIELDS].join(" / ")}`);
    }
    patch[key] = src[key];
  }
  if (Object.keys(patch).length === 0) throw new PlanError(`任务 ${id} 没有任何更新字段`);
  return { id, patch: patch as TaskPatch };
}

function taskAddOps(rawTasks: unknown[]): PlanOp[] {
  return rawTasks.map((task, i) => {
    if (typeof task !== "object" || task === null || Array.isArray(task)) {
      throw new PlanError(`tasks[${i}] 必须是对象`);
    }
    const src = task as Record<string, unknown>;
    if (!str(src.title)) throw new PlanError(`tasks[${i}] 缺少 title`);
    const { op: _ignored, ...fields } = src;
    return { op: "task.add", ...fields } as PlanOp;
  });
}

function taskSummary(task: PlanTask): Record<string, unknown> {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    tags: task.tags,
    checklist: `${task.checklist.filter((c) => c.done).length}/${task.checklist.length}`,
  };
}

function summary(read: PlanRead): Record<string, unknown> {
  const stats = planStats(read.doc);
  return {
    path: read.ref.rel,
    revision: read.doc.revision,
    mtimeMs: read.mtimeMs,
    title: read.doc.title,
    stats,
  };
}

function planPayload(read: PlanRead, tasks: PlanTask[], total: number): Record<string, unknown> {
  return {
    path: read.ref.rel,
    title: read.doc.title,
    description: read.doc.description,
    revision: read.doc.revision,
    createdAt: read.doc.createdAt,
    updatedAt: read.doc.updatedAt,
    mtimeMs: read.mtimeMs,
    columns: read.doc.columns,
    stats: planStats(read.doc),
    total,
    returned: tasks.length,
    truncated: tasks.length < total,
    tasks,
  };
}

/* ---------------- 工具定义 ---------------- */

export const TOOL_DEFS: ToolDef[] = [
  {
    name: "plan_list",
    description:
      "列出工作区里的 *.plan.json 计划档（标题、进度、revision、修改时间；坏档也列出并标注）。不确定该用哪个档时先调用它。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (_args, ctx) => {
      const docs = await listPlanFiles(ctx.workspace);
      return { workspace: ctx.workspace, count: docs.length, docs };
    },
  },

  {
    name: "plan_get",
    description:
      "读取计划：完整列/任务/进度 + revision 与 mtimeMs。写完或用户拖动后必须重新 get 拿最新内容。可按 status/query 过滤，limit 控制返回任务数。",
    inputSchema: {
      type: "object",
      properties: {
        path: pathSchema,
        status: { type: "string", description: "只看某一列（列 id 或标题）" },
        query: { type: "string", description: "标题/描述/标签/负责人模糊搜索" },
        limit: { type: "number", description: "最多返回多少任务（默认 500，上限 1000）" },
        includeDone: { type: "boolean", description: "是否包含完成列，默认 true" },
      },
      additionalProperties: false,
    },
    run: async (args, ctx) => {
      const ref = await choosePlanRef(ctx.workspace, args.path);
      const read = await readPlanFile(ref);
      let tasks = filterTasks(read.doc, str(args.query));
      const status = str(args.status);
      if (status) {
        const id = resolveStatus(read.doc.columns, status);
        if (!id) {
          throw new PlanError(
            `status「${status}」无效。可用：${read.doc.columns.map((c) => `${c.id}(${c.title})`).join("、")}`,
          );
        }
        tasks = tasks.filter((t) => t.status === id);
      }
      if (args.includeDone === false) {
        const done = read.doc.columns.find((c) => c.id === "done")?.id;
        if (done) tasks = tasks.filter((t) => t.status !== done);
      }
      const limit = intArg(args.limit, 500, 1, 1000);
      const total = tasks.length;
      const sliced = tasks.slice(0, limit);
      return planPayload(read, sliced, total);
    },
  },

  {
    name: "plan_create",
    description:
      "新建计划档（默认 plan.plan.json，必须以 .plan.json 结尾），默认拒绝覆盖已有文件。可一次带 columns 与 tasks。落盘后可用 open_plugin_panel(plugin:'plan', panel:'plan', path) 让用户立刻看到。",
    inputSchema: {
      type: "object",
      properties: {
        path: pathSchema,
        title: { type: "string", description: "计划标题（默认取文件名）" },
        description: { type: "string", description: "计划目标 / 背景" },
        columns: columnsSchema,
        tasks: {
          type: "array",
          maxItems: 200,
          items: taskInputSchema,
          description: "初始任务（按数组顺序落入对应列）",
        },
        overwrite: { type: "boolean", description: "true 时覆盖已有文件（危险，默认 false）" },
      },
      additionalProperties: false,
    },
    run: async (args, ctx) => {
      if (args.columns !== undefined && !Array.isArray(args.columns)) {
        throw new PlanError("columns 必须是数组（元素为标题或 {id,title,hint}）");
      }
      const tasks =
        args.tasks === undefined ? [] : arrayArg(args.tasks, "tasks", 200);
      const title = optStr(args.title);
      const description = optStr(args.description);
      const read = await createPlan(
        ctx.workspace,
        {
          path: args.path,
          title,
          description,
          columns: args.columns,
          tasks: tasks as PlanTaskInput[],
          overwrite: args.overwrite === true,
        },
        ctx.notify,
      );
      return {
        ...summary(read),
        tasks: read.doc.tasks.length,
        columns: read.doc.columns,
        panelHint:
          "MCP 落盘不会自动开板；需要用户实时看到时调用 open_plugin_panel(plugin:\"plan\", panel:\"plan\", path:\"" +
          read.ref.rel +
          "\")",
      };
    },
  },

  {
    name: "plan_add",
    description:
      "一次添加 1–100 个任务（原子落盘）。title 必填；status 缺省 backlog；支持 priority/tags/assignee/checklist，以及 beforeId/afterId/index 指定列内位置。返回新任务 id。",
    inputSchema: {
      type: "object",
      properties: {
        path: pathSchema,
        tasks: { type: "array", minItems: 1, maxItems: 100, items: taskInputSchema },
      },
      required: ["tasks"],
      additionalProperties: false,
    },
    run: async (args, ctx) => {
      const raw = arrayArg(args.tasks, "tasks", 100);
      const ops = taskAddOps(raw);
      const result = await mutatePlan(ctx.workspace, args.path, ops, ctx.notify);
      return {
        ...summary(result),
        addedIds: result.addedIds,
        added: result.addedIds.map((id, i) => {
          const src = raw[i] as Record<string, unknown>;
          return { id, title: str(src.title) };
        }),
      };
    },
  },

  {
    name: "plan_update",
    description:
      "更新计划标题/描述/列，或按 id 批量更新任务字段。改 status 会落到目标列末尾（要精确位置用 plan_move）。返回受影响的任务 id 与最新进度。",
    inputSchema: {
      type: "object",
      properties: {
        path: pathSchema,
        title: { type: "string", description: "计划标题" },
        description: { type: "string", description: "计划目标 / 背景" },
        columns: columnsSchema,
        updates: {
          type: "array",
          maxItems: 100,
          description: "任务更新：{id, title?, description?, status?, priority?, tags?, assignee?, checklist?, order?}",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              description: { type: "string" },
              status: { type: "string" },
              priority: prioritySchema,
              tags: { type: "array", items: { type: "string" } },
              assignee: { type: ["string", "null"] },
              checklist: checklistSchema,
              order: { type: "number" },
            },
            required: ["id"],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    run: async (args, ctx) => {
      const ops: PlanOp[] = [];
      if (args.title !== undefined || args.description !== undefined || args.columns !== undefined) {
        if (args.title !== undefined && typeof args.title !== "string") {
          throw new PlanError("title 必须是字符串");
        }
        if (args.description !== undefined && typeof args.description !== "string") {
          throw new PlanError("description 必须是字符串");
        }
        if (args.columns !== undefined && !Array.isArray(args.columns)) {
          throw new PlanError("columns 必须是数组");
        }
        ops.push({
          op: "plan.update",
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.description !== undefined ? { description: args.description } : {}),
          ...(args.columns !== undefined ? { columns: args.columns } : {}),
        } as PlanOp);
      }
      if (args.updates !== undefined) {
        const updates = arrayArg(args.updates, "updates", 100);
        for (const item of updates) {
          const { id, patch } = updatePatch(item);
          ops.push({ op: "task.update", id, patch });
        }
      }
      if (ops.length === 0) throw new PlanError("没有要更新的内容：给 title/description/columns 或 updates");
      const result = await mutatePlan(ctx.workspace, args.path, ops, ctx.notify);
      return {
        ...summary(result),
        updatedIds: result.updatedIds,
        updated: result.updatedIds.map((id) => {
          const task = result.doc.tasks.find((t) => t.id === id);
          return task ? taskSummary(task) : { id };
        }),
      };
    },
  },

  {
    name: "plan_move",
    description:
      "把任务移动到目标列，可用 beforeId / afterId / index 精确指定列内位置（拖拽等价操作）。返回最新进度。",
    inputSchema: {
      type: "object",
      properties: {
        path: pathSchema,
        id: { type: "string", description: "任务 id" },
        status: { type: "string", description: "目标列 id 或标题" },
        beforeId: { type: "string", description: "放到该任务之前" },
        afterId: { type: "string", description: "放到该任务之后" },
        index: { type: "number", description: "列内位置（0 起）" },
      },
      required: ["id", "status"],
      additionalProperties: false,
    },
    run: async (args, ctx) => {
      const id = str(args.id);
      if (!id) throw new PlanError("缺少任务 id");
      const status = str(args.status);
      if (!status) throw new PlanError("缺少目标 status");
      const result = await mutatePlan(
        ctx.workspace,
        args.path,
        [
          {
            op: "task.move",
            id,
            status,
            ...(args.beforeId !== undefined ? { beforeId: str(args.beforeId) } : {}),
            ...(args.afterId !== undefined ? { afterId: str(args.afterId) } : {}),
            ...(args.index !== undefined ? { index: Number(args.index) } : {}),
          },
        ],
        ctx.notify,
      );
      return {
        ...summary(result),
        moved: id,
        status,
      };
    },
  },

  {
    name: "plan_delete",
    description: "按 id 删除 1–100 个任务（原子落盘）。返回删除的 id 与最新进度。",
    inputSchema: {
      type: "object",
      properties: {
        path: pathSchema,
        ids: { type: "array", minItems: 1, maxItems: 100, items: { type: "string" } },
      },
      required: ["ids"],
      additionalProperties: false,
    },
    run: async (args, ctx) => {
      const ids = arrayArg(args.ids, "ids", 100).map((id, i) => {
        const value = str(id);
        if (!value) throw new PlanError(`ids[${i}] 不能为空`);
        return value;
      });
      const result = await mutatePlan(
        ctx.workspace,
        args.path,
        ids.map((id) => ({ op: "task.delete" as const, id })),
        ctx.notify,
      );
      return { ...summary(result), deletedIds: result.deletedIds };
    },
  },

  {
    name: "plan_batch",
    description:
      "按序执行任务操作：task.add / task.update / task.move / task.delete / plan.update。任一失败整批拒绝（不会落半成品）。一次性生成整张计划或复杂重排优先用这个。",
    inputSchema: {
      type: "object",
      properties: {
        path: pathSchema,
        ops: {
          type: "array",
          minItems: 1,
          maxItems: 200,
          items: batchOpSchema,
          description: "按顺序执行；后面的操作能看到前面新增/移动后的状态",
        },
      },
      required: ["ops"],
      additionalProperties: false,
    },
    run: async (args, ctx) => {
      const ops = arrayArg(args.ops, "ops", 200) as PlanOp[];
      const result = await mutatePlan(ctx.workspace, args.path, ops, ctx.notify);
      return {
        ...summary(result),
        addedIds: result.addedIds,
        updatedIds: result.updatedIds,
        deletedIds: result.deletedIds,
      };
    },
  },

  {
    name: "plan_watch",
    description:
      "长轮询等待面板侧用户拖动/编辑落盘。传上次 plan_get 的 mtimeMs 作 sinceMtimeMs；超时返回 changed:false + timedOut:true（可再次调用继续等）。返回变更后的完整计划。",
    inputSchema: {
      type: "object",
      properties: {
        path: pathSchema,
        sinceMtimeMs: { type: "number", description: "上次看到的文件 mtimeMs（plan_get 返回）" },
        timeoutMs: { type: "number", description: "最长等待毫秒（默认 25000，上限 60000）" },
        limit: { type: "number", description: "返回任务上限（默认 500）" },
      },
      additionalProperties: false,
    },
    run: async (args, ctx) => {
      const result = await watchPlanFile(ctx.workspace, args.path, {
        sinceMtimeMs:
          typeof args.sinceMtimeMs === "number" && Number.isFinite(args.sinceMtimeMs)
            ? args.sinceMtimeMs
            : undefined,
        timeoutMs:
          typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
            ? args.timeoutMs
            : undefined,
      });
      if (!result.changed) return result;
      if (result.missing || !result.plan) {
        return { ...result, plan: undefined };
      }
      const limit = intArg(args.limit, 500, 1, 1000);
      const total = result.plan.tasks.length;
      return {
        changed: true,
        path: result.path,
        title: result.plan.title,
        columns: result.plan.columns,
        revision: result.revision,
        mtimeMs: result.mtimeMs,
        stats: planStats(result.plan),
        total,
        returned: Math.min(limit, total),
        truncated: total > limit,
        tasks: result.plan.tasks.slice(0, limit),
      };
    },
  },
];
