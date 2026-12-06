/**
 * wiki-mcp 工具实现：仓库侧确定性分析 + 页面契约校验。
 *
 * 全部只读：不写仓库、不发网络请求。LIBRARY 目录不在本进程职责内——
 * 资料库读写仍由宿主 kb_* 工具完成（MCP 进程只认识工作区）。
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";

export type ToolCtx = { workspace: string };

type Json = Record<string, unknown>;

/** 占位符未展开（如工作区未就绪时的字面量 "${WORKSPACE}"）视为没有值 */
function saneWorkspace(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return text && !text.includes("${") ? text : "";
}

/** 每次调用解析仓库根：args.root（会话工作区）优先，其次启动时 env。
 *  两者都没有就明确报错——绝不能悄悄用插件目录/进程 cwd 当成仓库。 */
function resolveRoot(ctx: ToolCtx, args: Json): string {
  const root = saneWorkspace(args.root) || saneWorkspace(ctx.workspace);
  if (!root) {
    throw new Error(
      "缺少工作区路径：调用时请传 root=<当前会话工作区绝对路径>（见系统提示词 cwd）",
    );
  }
  return root;
}

const SKIP_DIRS = new Set([
  ".git", "node_modules", "dist", "build", ".next", "out", "target",
  "vendor", ".venv", "venv", "__pycache__", ".cache", "coverage", ".turbo",
]);
const CODE_EXTS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".rs", ".java",
  ".kt", ".swift", ".c", ".cc", ".cpp", ".h", ".hpp", ".cs", ".rb", ".php",
]);
const MAX_SCAN_FILES = 20_000;

function git(cwd: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolvePromise) => {
    execFile(
      "git",
      args,
      { cwd, timeout: 20_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_PAGER: "cat" } },
      (err, stdout) => {
        resolvePromise({
          code: err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : 1) : 0,
          out: String(stdout ?? ""),
        });
      },
    );
  });
}

async function gitTop(cwd: string): Promise<string> {
  const r = await git(cwd, ["rev-parse", "--show-toplevel"]);
  return r.code === 0 ? r.out.trim() || cwd : cwd;
}

function rel(root: string, abs: string): string {
  return relative(root, abs).split(sep).join("/");
}


/* ------------------------------- repo_map ------------------------------- */

type DirRow = { path: string; files: number; codeFiles: number; mdFiles: number; bytes: number };

function walkSummary(root: string, depth: number): {
  dirs: DirRow[];
  codeFiles: number;
  mdFiles: number;
  totalFiles: number;
  topExt: Array<{ ext: string; count: number }>;
} {
  const dirs: DirRow[] = [];
  const extCount = new Map<string, number>();
  let scanned = 0;
  let codeFiles = 0;
  let mdFiles = 0;

  // 统计始终全量递归（到 MAX_SCAN_FILES 封顶）；目录行只在 depth 内记录，
  // 否则 monorepo 里顶层目录没有文件、规模统计会假小
  const visit = (absDir: string, relDir: string, level: number, row: DirRow | null): void => {
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (scanned >= MAX_SCAN_FILES) return;
      if (entry.name.startsWith(".") && entry.name !== ".github") continue;
      if (SKIP_DIRS.has(entry.name)) continue;
      const abs = join(absDir, entry.name);
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const child: DirRow | null =
          level < depth
            ? { path: relPath, files: 0, codeFiles: 0, mdFiles: 0, bytes: 0 }
            : null;
        if (child) dirs.push(child);
        visit(abs, relPath, level + 1, child);
        continue;
      }
      if (!entry.isFile()) continue;
      scanned += 1;
      if (row) row.files += 1;
      let size = 0;
      try {
        size = statSync(abs).size;
      } catch {
        size = 0;
      }
      if (row) row.bytes += size;
      const dot = entry.name.lastIndexOf(".");
      const ext = dot > 0 ? entry.name.slice(dot).toLowerCase() : "(none)";
      extCount.set(ext, (extCount.get(ext) ?? 0) + 1);
      if (CODE_EXTS.has(ext)) {
        if (row) row.codeFiles += 1;
        codeFiles += 1;
      }
      if (ext === ".md" || ext === ".mdx") {
        if (row) row.mdFiles += 1;
        mdFiles += 1;
      }
    }
  };

  const top: DirRow = { path: "", files: 0, codeFiles: 0, mdFiles: 0, bytes: 0 };
  visit(root, "", 0, top);
  // 顶层目录行补上自己的文件数（root 自身文件已计入 top）
  const topExt = [...extCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([ext, count]) => ({ ext, count }));
  return { dirs: dirs.filter((d) => d.files + d.codeFiles + d.mdFiles > 0 || d.path.split("/").length === 1), codeFiles, mdFiles, totalFiles: scanned, topExt };
}

function readPackageSummary(root: string): Json | null {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Json;
    const deps = (pkg.dependencies ?? {}) as Json;
    const devDeps = (pkg.devDependencies ?? {}) as Json;
    const scripts = (pkg.scripts ?? {}) as Json;
    return {
      name: pkg.name ?? null,
      private: pkg.private === true,
      scripts: Object.keys(scripts).slice(0, 20),
      dependencies: Object.keys(deps).length,
      devDependencies: Object.keys(devDeps).length,
      main: pkg.main ?? null,
      bin: pkg.bin ?? null,
      workspaces: pkg.workspaces ?? null,
    };
  } catch {
    return null;
  }
}

function findManifests(root: string): string[] {
  const names = [
    "package.json", "pnpm-workspace.yaml", "Cargo.toml", "go.mod", "pyproject.toml",
    "requirements.txt", "Gemfile", "pom.xml", "build.gradle", "build.gradle.kts",
    "deno.json", "bunfig.toml", "tsconfig.json", "vite.config.ts", "next.config.mjs",
  ];
  return names.filter((name) => existsSync(join(root, name)));
}

function findEntrypoints(root: string): string[] {
  const candidates = [
    "src/index.ts", "src/index.tsx", "src/main.ts", "src/main.tsx", "src/app/layout.tsx",
    "src/App.tsx", "main.go", "cmd", "app.py", "manage.py", "index.js", "src/index.js",
    "apps/desktop/app/page.tsx", "apps/electron/main/index.ts",
  ];
  return candidates.filter((c) => existsSync(join(root, c)));
}

async function toolRepoMap(ctx: ToolCtx, args: Json): Promise<Json> {
  const depth = Math.min(Math.max(Number(args.depth ?? 2) || 2, 1), 3);
  const root = await gitTop(resolveRoot(ctx, args));
  const head = await git(root, ["rev-parse", "HEAD"]);
  const branch = await git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const log = await git(root, ["log", "--oneline", "-10"]);
  const summary = walkSummary(root, depth);
  return {
    root,
    git: {
      available: head.code === 0,
      head: head.code === 0 ? head.out.trim() : "",
      branch: branch.code === 0 ? branch.out.trim() : "",
      recentCommits: log.code === 0 ? log.out.trim().split("\n").filter(Boolean) : [],
    },
    manifests: findManifests(root),
    packageJson: readPackageSummary(root),
    entrypointCandidates: findEntrypoints(root),
    topLevelDirs: summary.dirs
      .filter((d) => !d.path.includes("/"))
      .map((d) => ({ path: d.path, files: d.files, codeFiles: d.codeFiles, mdFiles: d.mdFiles, bytes: d.bytes })),
    nestedDirs: summary.dirs
      .filter((d) => d.path.includes("/"))
      .slice(0, 60)
      .map((d) => ({ path: d.path, files: d.files, codeFiles: d.codeFiles, mdFiles: d.mdFiles })),
    stats: {
      scannedFiles: summary.totalFiles,
      codeFiles: summary.codeFiles,
      markdownFiles: summary.mdFiles,
      topExtensions: summary.topExt,
    },
  };
}

/* ------------------------------- git_delta ------------------------------- */

async function toolGitDelta(ctx: ToolCtx, args: Json): Promise<Json> {
  const root = await gitTop(resolveRoot(ctx, args));
  const head = await git(root, ["rev-parse", "HEAD"]);
  const headSha = head.code === 0 ? head.out.trim() : "";
  const base = String(args.base ?? "").trim();
  let baselineValid = false;
  if (base) {
    const v = await git(root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
    baselineValid = v.code === 0;
  }
  const changed: string[] = [];
  let truncated = false;
  const commits: string[] = [];
  if (baselineValid) {
    const d = await git(root, ["diff", "--name-status", `${base}..HEAD`]);
    const lines = d.out.split("\n").map((l) => l.trim()).filter(Boolean);
    changed.push(...lines.slice(0, 300));
    truncated = lines.length > 300;
    const lg = await git(root, ["log", "--oneline", `${base}..HEAD`]);
    commits.push(...lg.out.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 50));
  } else {
    const lg = await git(root, ["log", "--oneline", "-20"]);
    commits.push(...lg.out.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 20));
  }
  // 热点：最近 60 次提交里被改动最多的文件（规划优先级参考）
  const hot = await git(root, ["log", "--name-only", "--pretty=format:", "-60"]);
  const count = new Map<string, number>();
  for (const line of hot.out.split("\n")) {
    const p = line.trim();
    if (!p || p.startsWith(".kova/")) continue;
    count.set(p, (count.get(p) ?? 0) + 1);
  }
  const hotspots = [...count.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([path, changes]) => ({ path, changes }));
  const status = await git(root, ["status", "--porcelain", "--untracked-files=no"]);
  return {
    head: headSha,
    baseValid: baselineValid,
    changedFiles: changed,
    changedFilesTruncated: truncated,
    commits,
    hotspots,
    dirtyTrackedFiles: status.code === 0 ? status.out.split("\n").filter(Boolean).length : 0,
  };
}

/* ------------------------------ check_page ------------------------------ */

const PLACEHOLDER_RE = /(?:\bTODO\b|\bTBD\b|待补充|待完善|xxx+|\?\?\?)/iu;
const SOURCE_LINE_RE = /来源[:：]\s*`?([A-Za-z0-9_@./-]+\.[A-Za-z0-9]+)`?/gu;

function splitFrontmatter(content: string): { front: string; body: string } | null {
  const text = content.replace(/\r\n?/g, "\n");
  if (!text.startsWith("---\n")) return null;
  const end = text.indexOf("\n---\n", 4);
  if (end === -1) return null;
  return { front: text.slice(4, end), body: text.slice(end + 5) };
}

async function toolCheckPage(ctx: ToolCtx, args: Json): Promise<Json> {
  const root = await gitTop(resolveRoot(ctx, args));
  const path = String(args.path ?? "").trim();
  const content = String(args.content ?? "");
  const errors: Array<{ code: string; message: string }> = [];
  const push = (code: string, message: string) => errors.push({ code, message });

  if (!/\.mdx?$/iu.test(path)) push("path-not-markdown", "path 必须以 .md 结尾");
  const fm = splitFrontmatter(content);
  if (!fm) push("frontmatter-missing", "缺少 YAML frontmatter（文件须以 --- 开头并以 --- 结束）");
  const front = fm?.front ?? "";
  const body = (fm?.body ?? content).trim();
  const line = (key: string): string => {
    const m = new RegExp(`^${key}:\\s*(.+)$`, "mu").exec(front);
    return m?.[1]?.trim() ?? "";
  };
  const title = line("title").replace(/^["']|["']$/g, "");
  if (!title) push("title-missing", "frontmatter 缺少 title");
  if (!line("tags").includes("项目文档")) push("tag-missing", 'tags 必须包含 "项目文档"');
  if (!/managed_by:\s*kova-docs/u.test(front)) push("managed-missing", "缺少 managed_by: kova-docs");
  const commit = line("source_commit").replace(/^["']|["']$/g, "");
  if (!/^[0-9a-f]{40}$/u.test(commit)) push("commit-invalid", "source_commit 必须是 40 位 git sha");

  const sourcePaths = [...front.matchAll(/^\s*-\s*(\S+)\s*$/gmu)].map((m) => String(m[1]).replace(/^["']|["']$/g, ""));
  if (sourcePaths.length === 0) push("source-paths-missing", "source_paths 至少列出 1 个仓库相对路径");
  for (const sp of sourcePaths.slice(0, 30)) {
    if (!existsSync(resolve(root, ...sp.split("/")))) {
      push("source-path-missing", `source_paths 指向的文件不存在：${sp}`);
    }
  }
  let cited = 0;
  for (const m of body.matchAll(SOURCE_LINE_RE)) {
    cited += 1;
    const p = String(m[1]);
    if (!existsSync(resolve(root, ...p.split("/")))) {
      push("citation-missing", `正文「来源:」指向的文件不存在：${p}`);
    }
  }
  if (cited === 0) push("citation-none", "正文没有任何 `来源: <path>` 内联来源标注");
  if (body.length < 400) push("body-too-short", `正文过短（${body.length} 字符，建议至少 400）`);
  if (body.split("\n").filter((l) => l.trim()).length < 12) push("body-too-thin", "正文有效行少于 12 行，疑似清单式占位");
  if (PLACEHOLDER_RE.test(content)) push("placeholder", "包含 TODO/TBD/待补充 等占位内容");

  return { ok: errors.length === 0, path, errors, stats: { bodyChars: body.length, citedSources: cited, sourcePaths: sourcePaths.length } };
}

/* ------------------------------ check_index ------------------------------ */

async function toolCheckIndex(_ctx: ToolCtx, args: Json): Promise<Json> {
  const content = String(args.content ?? "");
  const expected = Array.isArray(args.pages)
    ? args.pages.map((p) => String(p)).filter(Boolean)
    : [];
  const errors: Array<{ code: string; message: string }> = [];
  const warnings: string[] = [];
  const push = (code: string, message: string) => errors.push({ code, message });

  const base = /基线 commit[:：]\s*([0-9a-f]{7,64})/iu.exec(content)?.[1] ?? "";
  if (!/^[0-9a-f]{40}$/u.test(base)) push("baseline-invalid", "缺少 `基线 commit: <40 位 sha>` 行");
  const begin = content.indexOf("```kova-docs-map");
  if (begin === -1) {
    push("map-missing", "缺少 ```kova-docs-map 围栏地图块");
  }
  const rows: Array<{ path: string; title: string; summary: string }> = [];
  if (begin !== -1) {
    const end = content.indexOf("```", begin + "```kova-docs-map".length);
    const block = end === -1 ? "" : content.slice(begin + "```kova-docs-map".length, end);
    for (const raw of block.split("\n")) {
      const t = raw.trim();
      if (!t.startsWith("- ")) continue;
      const parts = t.slice(2).split(" — ");
      if (parts.length < 3) {
        push("map-row-invalid", `地图行格式应为「- 路径 — 标题 — 摘要」：${t}`);
        continue;
      }
      rows.push({ path: parts[0].trim(), title: parts[1].trim(), summary: parts.slice(2).join(" — ").trim() });
    }
    if (rows.length === 0) push("map-empty", "地图块里没有任何页面行");
    for (const row of rows) {
      if (!/\.md$/u.test(row.path)) push("map-row-path", `页面路径须以 .md 结尾：${row.path}`);
    }
  }
  if (!/按任务路由/u.test(content)) push("routing-missing", "缺少「按任务路由」段");
  else {
    const tail = content.slice(content.indexOf("按任务路由"));
    if (!tail.includes("→")) push("routing-empty", "路由段没有任何「→ 读 …」行");
  }
  if (expected.length > 0) {
    const listed = new Set(rows.map((r) => basename(r.path)));
    for (const p of expected) {
      if (!listed.has(basename(p))) warnings.push(`计划页未出现在地图块：${p}`);
    }
  }
  return { ok: errors.length === 0, errors, warnings, pages: rows.map((r) => r.path) };
}

/* ---------------------------- affected_pages ---------------------------- */

function tokensOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const part of text.toLowerCase().split(/[^a-z0-9\u3400-\u9fff]+/u)) {
    if (part.length >= 2) out.add(part);
  }
  return out;
}

async function toolAffectedPages(_ctx: ToolCtx, args: Json): Promise<Json> {
  const changed = Array.isArray(args.changed)
    ? args.changed.map((c) => String(c).replace(/^[A-Z?]+\s+/u, "").trim()).filter(Boolean)
    : [];
  const indexContent = String(args.index ?? "");
  const begin = indexContent.indexOf("```kova-docs-map");
  const rows: Array<{ path: string; title: string; summary: string }> = [];
  if (begin !== -1) {
    const end = indexContent.indexOf("```", begin + "```kova-docs-map".length);
    const block = end === -1 ? "" : indexContent.slice(begin + "```kova-docs-map".length, end);
    for (const raw of block.split("\n")) {
      const t = raw.trim();
      if (!t.startsWith("- ")) continue;
      const parts = t.slice(2).split(" — ");
      if (parts.length >= 2) {
        rows.push({ path: parts[0].trim(), title: parts[1].trim(), summary: parts.slice(2).join(" — ") });
      }
    }
  }
  const scored = rows.map((row) => {
    const hay = tokensOf(`${row.path} ${row.title} ${row.summary}`);
    let score = 0;
    const hits: string[] = [];
    for (const file of changed) {
      const needle = tokensOf(file);
      let overlap = 0;
      for (const token of needle) if (hay.has(token)) overlap += 1;
      if (overlap > 0) {
        score += overlap;
        hits.push(file);
      }
    }
    return { ...row, score, matchedChangedFiles: hits.slice(0, 10) };
  });
  return {
    totalChanged: changed.length,
    affected: scored.filter((r) => r.score > 0).sort((a, b) => b.score - a.score),
    unchanged: scored.filter((r) => r.score === 0).map((r) => r.path),
    note: "启发式结果：命中文件按路径/标题/摘要关键词重叠打分；仍需按代码事实确认，索引页永远重写",
  };
}

/* -------------------------------- 定义表 -------------------------------- */

export const TOOL_DEFS = [
  {
    name: "repo_map",
    description:
      "仓库骨架（git 根/分支/HEAD/最近提交、清单文件、package.json 摘要、入口候选、目录规模与语言构成）。规划页集前先调用，替代逐文件闲逛。",
    inputSchema: {
      type: "object",
      properties: {
        root: { type: "string", description: "会话工作区绝对路径（见系统提示词 cwd）；省略则用启动时的工作区" },
        depth: { type: "number", description: "目录展开深度 1-3（默认 2）" },
      },
    },
  },
  {
    name: "git_delta",
    description:
      "增量事实：基线 sha 校验、base..HEAD 的变更文件与提交、最近 60 次提交的热点文件（规划优先级参考）、已跟踪脏文件数。没有基线时给最近提交。",
    inputSchema: {
      type: "object",
      properties: {
        root: { type: "string", description: "会话工作区绝对路径（见系统提示词 cwd）；省略则用启动时的工作区" },
        base: { type: "string", description: "上一轮索引里的基线 git sha（可省略）" },
      },
    },
  },
  {
    name: "check_page",
    description:
      "校验一页生成的 Markdown 是否满足契约：frontmatter（title/项目文档标签/managed_by/source_commit/source_paths 存在性）、正文「来源:」路径存在、长度与占位内容。返回 ok/errors，写作轮应循环到 ok 再写库。",
    inputSchema: {
      type: "object",
      properties: {
        root: { type: "string", description: "会话工作区绝对路径（见系统提示词 cwd）；省略则用启动时的工作区" },
        path: { type: "string", description: "页面文件名，如 01-架构总览.md" },
        content: { type: "string", description: "完整页面 Markdown（含 frontmatter）" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "check_index",
    description:
      "校验索引页：基线 commit 行、```kova-docs-map 围栏地图块的行格式、按任务路由段；可传 pages 检查计划页是否漏列。",
    inputSchema: {
      type: "object",
      properties: {
        root: { type: "string", description: "会话工作区绝对路径（见系统提示词 cwd）；省略则用启动时的工作区" },
        content: { type: "string", description: "完整索引页 Markdown" },
        pages: { type: "array", items: { type: "string" }, description: "计划页文件名（可选）" },
      },
      required: ["content"],
    },
  },
  {
    name: "affected_pages",
    description:
      "增量更新用：给定变更文件与既有索引内容，按路径/标题/摘要关键词重叠打分，返回受影响页与未受影响页（启发式，需按代码确认）。",
    inputSchema: {
      type: "object",
      properties: {
        root: { type: "string", description: "会话工作区绝对路径（见系统提示词 cwd）；省略则用启动时的工作区" },
        changed: { type: "array", items: { type: "string" }, description: "变更文件列表（可含 git 状态前缀）" },
        index: { type: "string", description: "既有 00-索引.md 的完整内容" },
      },
      required: ["changed", "index"],
    },
  },
] as const;

export async function callTool(ctx: ToolCtx, name: string, args: Json): Promise<Json> {
  switch (name) {
    case "repo_map":
      return toolRepoMap(ctx, args);
    case "git_delta":
      return toolGitDelta(ctx, args);
    case "check_page":
      return toolCheckPage(ctx, args);
    case "check_index":
      return toolCheckIndex(ctx, args);
    case "affected_pages":
      return toolAffectedPages(ctx, args);
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}
