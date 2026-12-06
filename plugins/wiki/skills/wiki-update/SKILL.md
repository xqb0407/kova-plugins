---
name: wiki-update
description: 项目 Wiki 的增量更新：读索引基线、取 git 变更与热点、判定受影响页，只更新这些页并重写索引。由 wiki 技能在已存在索引时调用。
---

# 增量更新

前提：资料库项目知识库里已有 `00-索引.md`（否则走首次生成）。

## 1. 读既有索引与基线

1. `kb_read source=library` 读 `.knowledge-bases.json` 得到知识库 `folder`。
2. `kb_read source=library path="<folder>/00-索引.md"`，提取：
   - `基线 commit: <sha>`；
   - 地图块里的页面清单（`路径 — 标题 — 摘要`）；
   - 「按任务路由」段（判断哪些页覆盖什么主题）。

## 2. 取变更事实

`git_delta`（MCP 工具，参数 `root`=会话工作区绝对路径、`base: <基线 sha>`），得到：

- `baseValid`：false 说明基线失效（强制推送/重写历史）→ 按**首次生成**处理并在
  汇报里说明原因；
- `changedFiles` / `commits`：变更线索，**不是证据**，结论必须回代码核实；
- `hotspots`：最近 60 次提交的热点文件，用于判断文档优先级；
- `dirtyTrackedFiles`：>0 表示工作区有未提交改动，这些文件的**磁盘内容**才是权威。

## 3. 判定受影响页

调用 `affected_pages`（参数 `root`=会话工作区绝对路径、`changed: changedFiles`、
`index: 索引全文`）：

- `affected`：命中的页面（含打分与匹配文件）——本轮要更新的候选；
- `unchanged`：未受影响页——**原样不动，不要重写**；
- 结果只是启发式：结合 `commits` 与代码事实确认，必要时人工加入页面。

## 4. 逐页更新

对每个受影响页加载 `wiki-page`（传 `path/title/purpose/seed` 以及「增量：只改证据
要求改的部分」），按门禁 `check_page` 通过后 `kb_write mode=overwrite` 原路径。

本次代码变更若产生了**新系统/新工作流**，可在页集里新增 1 页（同样走 wiki-page）。

## 5. 重写索引（必做）

无论是否有页面变化，都重写 `00-索引.md`：

- `基线 commit:` 更新为本轮 `git_delta.head`；
- 地图块列出**更新后的全部页面**（含本轮未改的页，原样抄旧行）；
- 「按任务路由」段同步修正新增/改名的页；
- 用 `check_index`（参数 `content`、`pages: 全部页面路径`）校验，报错就修到通过；
- `kb_write mode=overwrite path="<folder>/00-索引.md"`。

## 6. 汇报

3 行收尾：更新了哪些页 / 未动哪些页（数量）/ 新基线 sha。
