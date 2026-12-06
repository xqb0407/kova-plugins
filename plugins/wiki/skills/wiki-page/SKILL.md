---
name: wiki-page
description: 项目 Wiki 的单页写作：一次只写一页（质量契约 + 页面模板 + check_page 门禁），写完即落资料库。由 wiki / wiki-update 逐页调用。
---

# 单页写作（一次只拥有一页）

输入（由调用方在对话里给）：`path`（文件名）、`title`、`purpose`（页旨）、
`seed`（调研起点，逗号分隔）、必要时的 `相关页` 与用户范围要求。

## 1. 确认落点

`kb_read source=library path=".knowledge-bases.json"`，找 `scope=workspace` 且
`workspaceDir` 等于当前工作区目录名的知识库，取其 `folder`（库根相对前缀）。
没有命中时：第一页创建会懒建知识库——`kb_write mode=create` 不传 `dir`，从返回的
`saved:` 路径反推 `folder`，之后所有页都用显式路径 `<folder>/<path>`。

## 2. 调研（围绕这一页）

从 `seed` 出发，追调用方/被调方、状态属主、集成边界与代表性测试；
不要写别的页的主题，也不要逐文件清点。控制在必要证据范围内。

## 3. 按模板写作

模板在本技能目录的 `templates/` 下（用 `read` 读同目录文件，按 `location` 定位）：

- `architecture.md` — 架构/模块总览
- `workflow.md` — 关键流程（时序/数据流）
- `operations.md` — 开发、运行、部署、运维
- `module.md` — 单一子系统/领域深挖

页面必须以下列 frontmatter 开头（字段名不可改）：

```markdown
---
title: <页面标题>
tags: ["项目文档"]
source_commit: <本轮基线 git sha>
source_paths:
  - <依据的仓库相对路径>
managed_by: kova-docs
---
```

写作规则：

- 写**实质性系统真相**：职责与归属、机制与控制/数据流、上下游关系、状态与生命周期、
  不变量与失败行为、配置/安全/运维后果、扩展缝、代表性测试。
- 物质性检验：这句话若为假，会不会改变读者的理解、运维预期或安全改动计划？
  不会就删。禁止符号清单式页面。
- 每个事实段落内联来源：`来源: src/agent/modes.ts`（路径必须真实存在）。
- 正文用简体中文；代码标识符/路径/命令保持原样。
- 不复述别页内容：确实相关时一句话带过并指向对应页标题。

## 4. 门禁：check_page 必须通过

把完整 Markdown 传给 MCP 工具 `check_page`（参数 `root`=会话工作区绝对路径、
`path`、`content`）。
返回 `ok: true` 之前**不得落库**；按 `errors[].message` 修复后重试，
常见问题：frontmatter 字段缺失、来源路径不存在、正文过短、占位符残留。

## 5. 落库

- 新页：`kb_write mode=create path="<folder>/<path>" content=<完整 Markdown>`
  （已存在则会被拒绝；首次生成本不该撞名）。
- 更新页（增量轮）：`kb_write mode=overwrite path="<folder>/<path>" content=...`，
  只改证据要求改的部分，保留标题与既有结构。
- 写库成功即可收工；不要在回复里重复整页正文。
