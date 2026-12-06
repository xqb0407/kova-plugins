/**
 * plan MCP 工具集单测：真实临时工作区 + 真实文件读写（不走 server/WS）。
 * 覆盖建档、批量增删改、排序、长轮询与路径/原子性边界。
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { TOOL_DEFS, type ToolCtx } from "../tools";
import { applyOps, parsePlanJson, serializePlan } from "../../ui/src/model";

let workspace = "";
let ctx: ToolCtx;

async function run(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const tool = TOOL_DEFS.find((item) => item.name === name);
  expect(tool).toBeDefined();
  return tool!.run(args, ctx);
}

async function expectFail(name: string, args: Record<string, unknown> = {}): Promise<void> {
  try {
    await run(name, args);
  } catch {
    return;
  }
  throw new Error(`预期报错但成功：${name} ${JSON.stringify(args)}`);
}

function read(rel: string): ReturnType<typeof parsePlanJson> {
  return parsePlanJson(readFileSync(path.join(workspace, rel), "utf8"));
}

beforeAll(() => {
  workspace = mkdtempSync(path.join(tmpdir(), "plan-mcp-tools-"));
  ctx = { workspace, notify: () => {} };
});

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});

describe("plan_create / plan_list / plan_get", () => {
  test("建档带任务，list/get 能读到", async () => {
    const created = await run("plan_create", {
      path: "roadmap.plan.json",
      title: "路线图",
      description: "Q4",
      tasks: [
        { title: "调研", status: "backlog", priority: "high", tags: ["research"], checklist: ["访谈 3 人"] },
        { title: "实现", status: "todo" },
      ],
    });
    expect(created.path).toBe("roadmap.plan.json");
    expect(created.revision).toBe(1);
    expect(created.stats.total).toBe(2);
    expect(created.columns.map((c: any) => c.title)).toEqual(["Backlog", "待办", "进行中", "待验收", "已完成"]);

    const listed = await run("plan_list");
    expect(listed.count).toBe(1);
    expect(listed.docs[0].title).toBe("路线图");
    expect(listed.docs[0].total).toBe(2);

    const got = await run("plan_get", { path: "roadmap.plan.json" });
    expect(got.title).toBe("路线图");
    expect(got.tasks).toHaveLength(2);
    expect(got.stats.byStatus["done"].total).toBe(0);
    expect(got.mtimeMs).toBeGreaterThan(0);
  });

  test("默认路径 plan.plan.json；重名拒绝；overwrite 才覆盖", async () => {
    const made = await run("plan_create", { title: "默认档" });
    expect(made.path).toBe("plan.plan.json");
    await expectFail("plan_create", { title: "再来一次" });
    const over = await run("plan_create", { title: "覆盖档", overwrite: true });
    expect(over.title).toBe("覆盖档");
  });

  test("多个计划档时 path 省略会列出候选", async () => {
    await expect(run("plan_get", {})).rejects.toThrow(/找到 \d+ 个计划文件/);
    const filtered = await run("plan_get", { path: "roadmap.plan.json", status: "backlog" });
    expect(filtered.tasks).toHaveLength(1);
    expect(filtered.tasks[0].title).toBe("调研");
  });

  test("路径信任根与后缀校验", async () => {
    await expectFail("plan_get", { path: "/etc/passwd.plan.json" });
    await expectFail("plan_get", { path: "../escape.plan.json" });
    await expectFail("plan_create", { path: "bad.json" });
    const appended = await run("plan_create", { path: "sub/without-suffix", title: "补后缀" });
    expect(appended.path).toBe("sub/without-suffix.plan.json");
  });

  test("坏档在 list 里标注，get 给出可读错误且不改文件", async () => {
    writeFileSync(path.join(workspace, "broken.plan.json"), "{ nope", "utf8");
    const listed = await run("plan_list");
    const broken = listed.docs.find((doc: any) => doc.path === "broken.plan.json");
    expect(broken.corrupt).toBe(true);
    await expectFail("plan_get", { path: "broken.plan.json" });
    expect(readFileSync(path.join(workspace, "broken.plan.json"), "utf8")).toBe("{ nope");
  });
});

describe("plan_add / plan_update / plan_move / plan_delete", () => {
  test("批量添加返回 id，支持别名 status/priority 与列内位置", async () => {
    const added = await run("plan_add", {
      path: "roadmap.plan.json",
      tasks: [
        { title: "排期", status: "进行中", priority: "P0", tags: ["plan"] },
        { title: "写文案", status: "todo", priority: "p2" },
      ],
    });
    expect(added.addedIds).toHaveLength(2);
    expect(added.stats.total).toBe(4);
    const doc = read("roadmap.plan.json");
    expect(doc.tasks.find((t) => t.title === "排期")!.priority).toBe("urgent");
    expect(doc.tasks.find((t) => t.title === "排期")!.status).toBe("in_progress");
  });

  test("更新任务字段与计划标题", async () => {
    const doc = read("roadmap.plan.json");
    const target = doc.tasks.find((t) => t.title === "写文案")!;
    const updated = await run("plan_update", {
      path: "roadmap.plan.json",
      title: "路线图 v2",
      updates: [
        {
          id: target.id,
          title: "写文案（中文）",
          priority: "high",
          assignee: "agent",
          checklist: [{ text: "初稿", done: true }, { text: "校对" }],
        },
      ],
    });
    expect(updated.updatedIds).toEqual([target.id]);
    const next = read("roadmap.plan.json");
    expect(next.title).toBe("路线图 v2");
    const task = next.tasks.find((t) => t.id === target.id)!;
    expect(task.title).toBe("写文案（中文）");
    expect(task.assignee).toBe("agent");
    expect(task.checklist).toHaveLength(2);
  });

  test("移动任务支持 beforeId，安全拒绝未知 id", async () => {
    const doc = read("roadmap.plan.json");
    const top = doc.tasks[0]!;
    const second = doc.tasks[1]!;
    const moved = await run("plan_move", {
      path: "roadmap.plan.json",
      id: second.id,
      status: doc.columns[0]!.id,
      beforeId: top.id,
    });
    expect(moved.moved).toBe(second.id);
    const list = read("roadmap.plan.json").tasks.filter((t) => t.status === doc.columns[0]!.id);
    expect(list[0]!.id).toBe(second.id);
    await expectFail("plan_move", { path: "roadmap.plan.json", id: "ghost", status: "todo" });
    await expectFail("plan_move", { path: "roadmap.plan.json", id: top.id, status: "不存在" });
  });

  test("删除任务", async () => {
    const doc = read("roadmap.plan.json");
    const target = doc.tasks[0]!;
    const before = doc.tasks.length;
    const deleted = await run("plan_delete", { path: "roadmap.plan.json", ids: [target.id] });
    expect(deleted.deletedIds).toEqual([target.id]);
    expect(deleted.stats.total).toBe(before - 1);
    await expectFail("plan_delete", { path: "roadmap.plan.json", ids: ["ghost"] });
  });
});

describe("plan_batch / plan_watch", () => {
  test("批量原子：任一失败整批不落盘", async () => {
    const before = readFileSync(path.join(workspace, "roadmap.plan.json"), "utf8");
    await expectFail("plan_batch", {
      path: "roadmap.plan.json",
      ops: [
        { op: "task.add", title: "会成功" },
        { op: "task.update", id: "ghost", patch: { title: "不会成功" } },
      ],
    });
    expect(readFileSync(path.join(workspace, "roadmap.plan.json"), "utf8")).toBe(before);
  });

  test("批量执行 add/update/move/delete/plan.update", async () => {
    const doc = read("roadmap.plan.json");
    const target = doc.tasks[0]!;
    const result = await run("plan_batch", {
      path: "roadmap.plan.json",
      ops: [
        { op: "plan.update", description: "批量更新" },
        { op: "task.add", title: "批量新任务", status: "todo" },
        { op: "task.update", id: target.id, patch: { tags: ["batch"] } },
        { op: "task.delete", id: doc.tasks[1]!.id },
      ],
    });
    expect(result.addedIds).toHaveLength(1);
    expect(result.updatedIds).toEqual([target.id]);
    expect(result.deletedIds).toEqual([doc.tasks[1]!.id]);
    expect(read("roadmap.plan.json").description).toBe("批量更新");
  });

  test("plan_watch 等到面板侧落盘；超时返回 changed:false", async () => {
    const got = await run("plan_get", { path: "roadmap.plan.json" });
    const watching = run("plan_watch", {
      path: "roadmap.plan.json",
      sinceMtimeMs: got.mtimeMs,
      timeoutMs: 5000,
    });
    setTimeout(() => {
      const doc = read("roadmap.plan.json");
      const next = applyOps(doc, [{ op: "task.add", title: "用户从面板新增" }]).doc;
      writeFileSync(path.join(workspace, "roadmap.plan.json"), serializePlan(next), "utf8");
    }, 120);
    const changed = await watching;
    expect(changed.changed).toBe(true);
    expect(changed.tasks.some((t: any) => t.title === "用户从面板新增")).toBe(true);

    const timeout = await run("plan_watch", {
      path: "roadmap.plan.json",
      timeoutMs: 1100,
    });
    expect(timeout.changed).toBe(false);
    expect(timeout.timedOut).toBe(true);
  }, 15_000);
});

describe("原子落盘", () => {
  test("不残留 .tmp 临时文件", async () => {
    await run("plan_add", { path: "roadmap.plan.json", tasks: [{ title: "清理检查" }] });
    const files = readFileSync(path.join(workspace, "roadmap.plan.json"), "utf8");
    expect(files).toContain("清理检查");
    const dir = path.dirname(path.join(workspace, "roadmap.plan.json"));
    const { readdirSync } = await import("node:fs");
    expect(readdirSync(dir).some((name) => name.includes(".tmp-"))).toBe(false);
  });
});
