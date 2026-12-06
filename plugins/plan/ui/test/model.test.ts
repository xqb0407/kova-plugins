import { describe, expect, test } from "bun:test";
import {
  PlanError,
  applyOps,
  doneStatusOf,
  emptyPlan,
  filterTasks,
  normalizePlan,
  parsePlanJson,
  planStats,
  resolveStatus,
  serializePlan,
  tasksInColumn,
  type PlanDoc,
} from "../src/model";

function seed(): PlanDoc {
  const result = applyOps(emptyPlan("测试计划"), [
    { op: "task.add", title: "任务 A", status: "backlog", priority: "high", tags: ["a"] },
    { op: "task.add", title: "任务 B", status: "backlog" },
    { op: "task.add", title: "任务 C", status: "todo", checklist: ["验收 1", { text: "验收 2", done: true }] },
  ]);
  return result.doc;
}

describe("normalize / parse", () => {
  test("空对象归一化成完整计划档", () => {
    const doc = normalizePlan({}, "来自文件名");
    expect(doc.version).toBe(1);
    expect(doc.title).toBe("来自文件名");
    expect(doc.columns.map((c) => c.id)).toEqual(["backlog", "todo", "in_progress", "review", "done"]);
    expect(doc.tasks).toEqual([]);
    expect(doc.revision).toBe(0);
  });

  test("坏任务丢弃、未知状态落回首列、id 去重", () => {
    const doc = normalizePlan({
      name: "脏档",
      columns: [{ title: "想法" }, { id: "doing", title: "在跑" }],
      tasks: [
        { id: "same", title: "第一条", status: "不存在" },
        { id: "same", title: "第二条", status: "在跑" },
        { title: "" },
        "裸字符串任务",
      ],
      revision: 9,
    });
    expect(doc.title).toBe("脏档");
    expect(doc.columns[0]!.title).toBe("想法");
    expect(doc.tasks).toHaveLength(3);
    expect(doc.tasks.find((t) => t.title === "第一条")!.status).toBe("col_1");
    expect(doc.tasks.find((t) => t.title === "第二条")!.status).toBe("doing");
    expect(new Set(doc.tasks.map((t) => t.id)).size).toBe(3);
    expect(doc.revision).toBe(9);
    expect(doc.tasks.some((t) => t.title === "裸字符串任务")).toBe(true);
  });

  test("状态/优先级别名", () => {
    expect(resolveStatus(emptyPlan().columns, "进行中")).toBe("in_progress");
    expect(resolveStatus(emptyPlan().columns, "待验收")).toBe("review");
    expect(resolveStatus(emptyPlan().columns, "DONE")).toBe("done");
    const doc = applyOps(emptyPlan(), [
      { op: "task.add", title: "P1", priority: "P1" },
      { op: "task.add", title: "紧急", priority: "紧急" },
      { op: "task.add", title: "无", priority: "none" },
    ]).doc;
    expect(doc.tasks.map((t) => t.priority)).toEqual(["high", "urgent", null]);
  });

  test("parsePlanJson 对坏 JSON 给出可读错误", () => {
    expect(() => parsePlanJson("{ nope")).toThrow(/JSON 解析失败/);
    expect(() => parsePlanJson("[]")).toThrow(/顶层必须是 JSON 对象/);
  });

  test("serialize 可往返", () => {
    const doc = seed();
    const round = parsePlanJson(serializePlan(doc));
    expect(round.tasks.map((t) => t.title)).toEqual(doc.tasks.map((t) => t.title));
    expect(round.revision).toBe(doc.revision);
  });
});

describe("applyOps", () => {
  test("add/update/delete 原子执行并推进 revision", () => {
    const doc = seed();
    const before = doc.revision;
    const result = applyOps(doc, [
      { op: "task.add", title: "任务 D", status: "review", priority: "medium" },
      { op: "task.update", id: doc.tasks[0]!.id, patch: { title: "任务 A 改", tags: ["a", "b"] } },
    ]);
    expect(result.doc.revision).toBe(before + 1);
    expect(result.addedIds).toHaveLength(1);
    expect(result.updatedIds).toEqual([doc.tasks[0]!.id]);
    expect(result.doc.tasks.find((t) => t.id === doc.tasks[0]!.id)!.title).toBe("任务 A 改");

    const removed = applyOps(result.doc, [{ op: "task.delete", id: result.addedIds[0]! }]);
    expect(removed.deletedIds).toHaveLength(1);
    expect(removed.doc.tasks.some((t) => t.id === result.addedIds[0])).toBe(false);
  });

  test("批量任一失败整体拒绝，原文档不被修改", () => {
    const doc = seed();
    const snapshot = serializePlan(doc);
    expect(() =>
      applyOps(doc, [
        { op: "task.add", title: "会成功" },
        { op: "task.update", id: "ghost", patch: { title: "不存在" } },
      ]),
    ).toThrow(/不存在/);
    expect(serializePlan(doc)).toBe(snapshot);
  });

  test("改 status 自动补/清 completedAt，并落到目标列末尾", () => {
    const doc = seed();
    const id = doc.tasks.find((t) => t.title === "任务 A")!.id;
    const done = applyOps(doc, [{ op: "task.move", id, status: "done" }]).doc;
    const task = done.tasks.find((t) => t.id === id)!;
    expect(task.status).toBe("done");
    expect(task.completedAt).toBeTruthy();

    const back = applyOps(done, [{ op: "task.move", id, status: "todo" }]).doc;
    const moved = back.tasks.find((t) => t.id === id)!;
    expect(moved.completedAt).toBeNull();
    expect(tasksInColumn(back, "todo").at(-1)!.id).toBe(id);
  });

  test("beforeId / afterId / index 精确排序", () => {
    const doc = seed();
    const [a, b] = tasksInColumn(doc, "backlog");
    const c = applyOps(doc, [{ op: "task.add", title: "任务 C2", status: "backlog", beforeId: b!.id }]).doc;
    expect(tasksInColumn(c, "backlog").map((t) => t.title)).toEqual(["任务 A", "任务 C2", "任务 B"]);
    const d = applyOps(c, [{ op: "task.move", id: a!.id, status: "backlog", index: 2 }]).doc;
    expect(tasksInColumn(d, "backlog").map((t) => t.title)).toEqual(["任务 C2", "任务 B", "任务 A"]);
    const e = applyOps(d, [{ op: "task.move", id: a!.id, status: "backlog", afterId: tasksInColumn(d, "backlog")[0]!.id }]).doc;
    expect(tasksInColumn(e, "backlog").map((t) => t.title)).toEqual(["任务 C2", "任务 A", "任务 B"]);
  });

  test("反复插入同一位置会重排 order，仍保持顺序", () => {
    let doc = seed();
    const anchor = tasksInColumn(doc, "backlog")[0]!;
    for (let i = 0; i < 12; i++) {
      doc = applyOps(doc, [{ op: "task.add", title: `插队 ${i}`, status: "backlog", beforeId: anchor.id }]).doc;
    }
    const list = tasksInColumn(doc, "backlog");
    expect(list[0]!.title).toBe("插队 0");
    expect(list[11]!.title).toBe("插队 11");
    expect(list[12]!.title).toBe("任务 A");
    expect(new Set(list.map((t) => t.order)).size).toBe(list.length);
  });

  test("plan.update 改标题；删除仍被任务引用的列会拒绝", () => {
    const doc = seed();
    const renamed = applyOps(doc, [{ op: "plan.update", title: "新标题", description: "说明" }]).doc;
    expect(renamed.title).toBe("新标题");
    expect(renamed.description).toBe("说明");
    expect(() =>
      applyOps(doc, [
        {
          op: "plan.update",
          columns: [
            { id: "todo", title: "待办" },
            { id: "done", title: "已完成" },
          ],
        },
      ]),
    ).toThrow(/不能删除/);
  });

  test("非法 status / priority / 空 title 给可操作错误", () => {
    const doc = seed();
    expect(() => applyOps(doc, [{ op: "task.add", title: "x", status: "nonsense" }])).toThrow(/不是有效状态/);
    expect(() => applyOps(doc, [{ op: "task.add", title: "x", priority: "p9" }])).toThrow(/不是有效优先级/);
    expect(() => applyOps(doc, [{ op: "task.add", title: "   " }])).toThrow(/title/);
  });
});

describe("stats / filter", () => {
  test("进度与清单统计", () => {
    const doc = seed();
    const doneId = doc.tasks.find((t) => t.title === "任务 A")!.id;
    const withDone = applyOps(doc, [{ op: "task.move", id: doneId, status: doneStatusOf(doc) }]).doc;
    const stats = planStats(withDone);
    expect(stats.total).toBe(3);
    expect(stats.done).toBe(1);
    expect(stats.open).toBe(2);
    expect(stats.pct).toBe(33);
    expect(stats.checklist.total).toBe(2);
    expect(stats.checklist.done).toBe(1);
    expect(stats.byStatus.done!.done).toBe(1);
  });

  test("搜索标题/描述/标签/负责人", () => {
    const doc = applyOps(emptyPlan(), [
      { op: "task.add", title: "修复登录", description: "OAuth 回调", tags: ["auth"], assignee: "agent" },
      { op: "task.add", title: "写文档", tags: ["docs"] },
    ]).doc;
    expect(filterTasks(doc, "oauth").map((t) => t.title)).toEqual(["修复登录"]);
    expect(filterTasks(doc, "docs").map((t) => t.title)).toEqual(["写文档"]);
    expect(filterTasks(doc, "agent auth").map((t) => t.title)).toEqual(["修复登录"]);
    expect(filterTasks(doc, "")).toHaveLength(2);
  });
});

describe("PlanError", () => {
  test("错误带操作序号，便于 agent 定位", () => {
    try {
      applyOps(seed(), [
        { op: "task.add", title: "ok" },
        { op: "task.delete", id: "missing" },
      ]);
      throw new Error("应当抛错");
    } catch (err) {
      expect(err).toBeInstanceOf(PlanError);
      expect((err as Error).message).toContain("第 2 个操作");
    }
  });
});
