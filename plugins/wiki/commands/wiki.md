---
description: 生成项目 Wiki（规划→逐页写作→索引，逐页契约校验）
argument-hint: [范围或侧重，如「侧重测试与部署」]
icon: bookopen
---

使用 `use_skill` 加载 `wiki` 技能，为当前仓库生成项目文档（首次生成或增量更新由它判断）。
严格按技能内的步骤执行：规划页集 → 逐页写作（每页必须通过 check_page）→ 最后写索引。

用户附加要求（若无则为空）：$ARGUMENTS
