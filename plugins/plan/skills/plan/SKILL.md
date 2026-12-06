---
name: plan
description: 用「计划看板」把目标变成可执行计划：Kanban + Backlog 双视图、拖拽排序、优先级/标签/验收清单与进度，文档是工作区里的 *.plan.json。当用户要做计划、拆任务、排 backlog、跟进进度、规划 TODO、问"计划做到哪了"，或要求把计划做成看板、边执行边更新状态、实时同步时使用。agent 经 plan MCP 建计划/批量加任务/推进状态，落盘后面板实时刷新。
---

# Plan：计划看板

计划档就是工作区里一份普通 JSON：`<名称>.plan.json`。**文件是唯一事实源**——
面板和 MCP 写的是同一份文件，用户在面板里的拖动/编辑会防抖落盘，所以**每次写前先读**
（`plan_get`），不要拿旧快照直接覆盖。

工具全名是 `plan__plan_list`、`plan__plan_get` 等，经宿主的 `mcp` 网关调用：

```text
mcp({ action: "call", tool: "plan__plan_get", args: "{\"path\":\"project.plan.json\"}" })
```

## 工具速查

| 工具 | 用途 |
|---|---|
| `plan_list` | 列工作区所有计划档（标题/进度/revision/修改时间；坏档也列出并标注） |
| `plan_get` | 读计划：列 + 任务 + 进度 + revision/mtimeMs；可按 status/query 过滤。**写前必读** |
| `plan_create` | 新建档（默认 `plan.plan.json`，必须 `.plan.json` 结尾；默认拒绝覆盖） |
| `plan_add` | 一次加 1–100 个任务（原子落盘），返回新任务 id |
| `plan_update` | 批量改任务字段，或改计划标题/描述/列 |
| `plan_move` | 移动任务到目标列，`beforeId` / `afterId` / `index` 精确列内位置 |
| `plan_delete` | 按 id 删除 1–100 个任务 |
| `plan_batch` | 按序执行 `task.add/update/move/delete` + `plan.update`；任一失败整批拒绝 |
| `plan_watch` | 长轮询等用户在面板里的拖动/编辑落盘（传上次 `mtimeMs`） |

## 工作流（按此顺序）

1. **定位计划**：先 `plan_list`；不确定是哪个档就 `plan_get`（`path` 省略时若只有一个档会自动选，
   多个会列出候选）。**绝不猜 path**，多个档时必须明确选择。
2. **没有档就建**：`plan_create` 传 `title`、可选 `description`/`columns`/`tasks`。
   路径建议 `docs/<项目>-plan.plan.json`；面板认领任意层级的 `*.plan.json`。
   建完若需要用户立刻看到，显式调用：
   `open_plugin_panel({ plugin: "plan", panel: "plan", path: "<档路径>" })`。
   （内置 `write`/`edit` 首次写认领文件时宿主会自动开板；**MCP 工具落盘不会**，
   所以 agent 走 MCP 建计划时要主动开板。）
3. **拆任务**：优先 `plan_batch` 一次落一批（5–20 条），让用户边生成边看到任务长出来。
   每个任务：
   - `title` 动词开头、可独立验收；
   - `description` 写清完成标准与边界；
   - `checklist` 放 2–5 个验收项；
   - `priority` 只给真正紧急/阻塞的（`urgent`/`high`），普通任务留空；
   - `tags` 用 1–2 个稳定维度（模块/类型），不要造同义词。
4. **执行时同步推进**（这是看板的价值，不要最后一次性补记）：
   - 开始做 → `plan_move` 到 `in_progress`；
   - 产出待确认 → 移到 `review`；
   - 验收通过 → 移到 `done`（自动写 `completedAt`）；
   - 发现新任务 → `plan_add` 到 `backlog`，不要塞进当前任务描述里。
5. **用户可能改过**：再次 `plan_get` 拿最新 revision/mtimeMs；需要等用户操作时用
   `plan_watch({ path, sinceMtimeMs, timeoutMs })`，超时返回 `changed:false`，可再次调用继续等。
6. **多面板/多进程**：MCP 写操作有跨进程文件锁且每次都重读；面板保存也会落同一文件。
   若发现用户刚改过，以 `plan_get` 的最新内容为准合并，不要整体覆盖。

## 文档 schema

```jsonc
{
  "version": 1,
  "title": "Q4 增长计划",
  "description": "目标与背景",
  "columns": [
    { "id": "backlog", "title": "Backlog", "hint": "待整理" },
    { "id": "todo", "title": "待办", "hint": "已排期" },
    { "id": "in_progress", "title": "进行中", "hint": "正在做" },
    { "id": "review", "title": "待验收", "hint": "等确认" },
    { "id": "done", "title": "已完成", "hint": "归档" }
  ],
  "tasks": [
    {
      "id": "t_ab12cd34",           // 稳定 id，不要手改
      "title": "实现登录回调",
      "description": "完成标准：…",
      "status": "todo",              // 必须是 columns 里的 id
      "priority": "high",            // urgent | high | medium | low | null
      "tags": ["auth"],
      "assignee": "agent",           // 可为 null
      "checklist": [
        { "id": "c_1", "text": "单测覆盖", "done": false }
      ],
      "order": 2048,                 // 列内排序，用 beforeId/move 更直观
      "createdAt": "2026-01-01T00:00:00.000Z",
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "completedAt": null
    }
  ],
  "revision": 3,
  "createdAt": "2026-01-01T00:00:00.000Z",
  "updatedAt": "2026-01-01T00:00:00.000Z"
}
```

- 默认列 id：`backlog` / `todo` / `in_progress` / `review` / `done`。
- `status` 参数接受列 id **或列标题**（内置列也接受 `进行中` / `待验收` / `已完成` 等），
  以及常见别名 `doing` / `review` / `complete`。
- `priority` 接受 `urgent/high/medium/low`，以及 `p0`–`p3`、`none`。
- 列可以自定义（`plan_update.columns` / `plan_create.columns`），但**删除仍有任务的列会被拒绝**，
  先把任务移走再删。
- 不要手写 `revision`、`completedAt`；工具会维护。

## 批量 ops（plan_batch）

```json
{
  "path": "project.plan.json",
  "ops": [
    { "op": "plan.update", "title": "Q4 增长计划" },
    { "op": "task.add", "title": "梳理增长渠道", "status": "backlog", "priority": "high", "tags": ["growth"], "checklist": ["列出 5 个候选渠道"] },
    { "op": "task.add", "title": "验证渠道 A", "status": "todo", "beforeId": "t_existing" },
    { "op": "task.update", "id": "t_existing", "patch": { "description": "最新完成标准", "tags": ["growth", "experiment"] } },
    { "op": "task.move", "id": "t_existing", "status": "in_progress", "index": 0 },
    { "op": "task.delete", "id": "t_abandoned" }
  ]
}
```

`plan_batch` 是**全有或全无**：第 3 条失败时前两条也不会落盘。因此适合：

- 一次性生成整张计划；
- 重排/清理一批任务；
- 需要"要么全成、要么让用户看到错误"的迁移。

单条任务的小改动用 `plan_update` / `plan_move` 更省上下文；新增少量用 `plan_add`。

## 实时同步与降级

- MCP 进程启动时会顺手在 `127.0.0.1` 随机端口起一个**只读** WebSocket，并把
  `{ ws, token }` 写到工作区 `.kova/plan/runtime.json`（0600）。
- 面板通过宿主的 `asset.request` 发现它并订阅当前档；MCP 落盘后立即推送最新 JSON，
  面板无需等宿主的 600ms 轮询。
- WebSocket 只推送、不接收写请求；所有写操作仍走文件锁 + 原子替换，实时通道挂了不会丢数据。
- MCP 未启动 / 空闲回收 / 端口不可达时，面板自动回退宿主文件轮询（约 0.6s），或显示"轮询"状态。
- 不要手改或删除 `.kova/plan/runtime.json`；也不要把它提交到仓库。

## 边界

- **不要拿计划档当记忆/聊天记录**；Kova 自带 `~/.kova/memory/MEMORY.md`。
- 不要一个任务一件事拆到几十个微任务；一个任务控制在半天到两天可完成的粒度。
- 不要为了"看起来完成"把任务直接移到 done；review/done 要基于真实验收。
- 文件名必须以 `.plan.json` 结尾；否则面板不认领。
- 大计划分批落盘（每批 5–20 条），让用户边看边纠正；不要攒到最后一次 `plan_batch`。
