---
description: 增量更新项目 Wiki（对比上次基线，只更新受影响页）
argument-hint: [补充说明，可留空]
icon: bookopen
---

使用 `use_skill` 加载 `wiki-update` 技能：读取资料库中 `00-索引.md` 的基线，
按 git 变更判定受影响页，只更新这些页并重写索引（check_index 必须通过）。

用户补充说明（若无则为空）：$ARGUMENTS
