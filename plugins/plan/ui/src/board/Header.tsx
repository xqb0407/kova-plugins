import { useEffect, useRef, useState, type FC } from "react";
import {
  CopyIcon,
  KanbanSquareIcon,
  MoreHorizontalIcon,
  PaletteIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { bridge } from "../bridge";
import type { PlanDoc, PlanStats } from "../model";
import type { SaveState } from "../usePlanDoc";
import type { LiveStatus } from "../live";
import { clockTime } from "./bits";

export type ViewMode = "board" | "list";

type Props = {
  plan: PlanDoc;
  filePath: string | null;
  workspaceName: string;
  stats: PlanStats;
  saveState: SaveState;
  syncStatus: LiveStatus | "standalone";
  lastSavedAt: number | null;
  view: ViewMode;
  query: string;
  standalone: boolean;
  onViewChange: (view: ViewMode) => void;
  onQueryChange: (query: string) => void;
  onRename: (title: string) => void;
  onNewTask: () => void;
  onNewPlan: () => void;
  onRefresh: () => void;
  onSeed: () => void;
};

function saveLabel(state: SaveState, lastSavedAt: number | null): string {
  switch (state) {
    case "saving":
      return "保存中";
    case "dirty":
      return "未保存";
    case "error":
      return "保存失败";
    default:
      return lastSavedAt ? `已保存 ${clockTime(lastSavedAt)}` : "已保存";
  }
}

const SYNC_COPY: Record<
  LiveStatus | "standalone",
  { hint: string; dot: string }
> = {
  live: {
    hint: "MCP WebSocket 已连接：agent 落盘后即时推送到面板",
    dot: "bg-live live-pulse",
  },
  connecting: {
    hint: "正在发现 MCP 实时通道；期间宿主仍按约 0.6s 检查文件",
    dot: "bg-col-in_progress",
  },
  host: {
    hint: "实时通道未连接（MCP 尚未启动或已空闲回收），宿主按约 0.6s 轮询文件",
    dot: "bg-muted-foreground/60",
  },
  standalone: {
    hint: "浏览器直开：文档保存在本机 localStorage，不连接宿主",
    dot: "bg-muted-foreground/60",
  },
};

export const Header: FC<Props> = ({
  plan,
  filePath,
  stats,
  saveState,
  syncStatus,
  lastSavedAt,
  view,
  query,
  standalone,
  onViewChange,
  onQueryChange,
  onRename,
  onNewTask,
  onNewPlan,
  onRefresh,
  onSeed,
}) => {
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(plan.title);
  const inputRef = useRef<HTMLInputElement>(null);
  const sync = SYNC_COPY[syncStatus];

  useEffect(() => {
    if (!editingTitle) setTitleDraft(plan.title);
  }, [plan.title, editingTitle]);

  useEffect(() => {
    if (editingTitle) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingTitle]);

  const commitTitle = () => {
    const next = titleDraft.trim();
    setEditingTitle(false);
    if (next && next !== plan.title) onRename(next);
    else setTitleDraft(plan.title);
  };

  const copyPath = () => {
    if (!filePath) {
      bridge.notify("独立模式没有工作区路径");
      return;
    }
    const clipboard = navigator.clipboard;
    if (!clipboard) {
      bridge.notify(`路径：${filePath}`);
      return;
    }
    try {
      void clipboard
        .writeText(filePath)
        .then(() => bridge.notify(`已复制路径：${filePath}`))
        .catch(() => bridge.notify(`路径：${filePath}`));
    } catch {
      bridge.notify(`路径：${filePath}`);
    }
  };

  return (
    <header className="header-paper sticky top-0 z-20 shrink-0 border-b border-border/70">
      <div className="flex items-start gap-2.5 px-3 pt-2.5 pb-1.5">
        <div className="relative mt-0.5 grid size-8 shrink-0 place-items-center rounded-card bg-ink text-background">
          <KanbanSquareIcon className="size-4" />
          <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-brand" aria-hidden />
        </div>

        <div className="min-w-0 flex-1">
          {editingTitle ? (
            <input
              ref={inputRef}
              value={titleDraft}
              maxLength={120}
              onChange={(event) => setTitleDraft(event.target.value)}
              onBlur={commitTitle}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitTitle();
                } else if (event.key === "Escape") {
                  setTitleDraft(plan.title);
                  setEditingTitle(false);
                }
              }}
              className="h-7 w-full rounded-control border border-ink bg-card px-1.5 text-[16px] font-semibold tracking-[-0.02em] outline-none"
              aria-label="计划标题"
            />
          ) : (
            <button
              type="button"
              onClick={() => setEditingTitle(true)}
              className="-mx-1 block max-w-full truncate rounded-control px-1 text-left text-[16px] font-semibold tracking-[-0.02em] hover:bg-accent/70"
              title={plan.description ? `${plan.description}\n\n点击重命名计划` : "点击重命名计划"}
            >
              {plan.title}
            </button>
          )}
          <div className="mt-0.5 hidden min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-none text-muted-foreground @min-[240px]:flex">
            <span className="shrink-0 tabular-nums">已完成 {stats.done}/{stats.total}</span>
            <span className="shrink-0 opacity-40" aria-hidden>·</span>
            <span className="shrink-0 tabular-nums">{saveLabel(saveState, lastSavedAt)}</span>
            <Hint label={sync.hint} side="bottom">
              <span
                role="img"
                aria-label={sync.hint}
                className={cn("size-[11px] shrink-0 rounded-full", sync.dot)}
              />
            </Hint>
          </div>
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="更多操作">
              <MoreHorizontalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuLabel className="text-[11px]">
              已完成 {stats.done}/{stats.total} · 清单 {stats.checklist.done}/{stats.checklist.total}
            </DropdownMenuLabel>
            <DropdownMenuItem onSelect={onNewPlan}>
              <PlusIcon />
              新建计划…
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onRefresh}>
              <RefreshCwIcon />
              重新载入
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={copyPath}>
              <CopyIcon />
              复制文件路径
            </DropdownMenuItem>
            {stats.total === 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={onSeed}>
                  <SparklesIcon />
                  填入示例任务
                </DropdownMenuItem>
              </>
            )}
            {standalone && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => {
                    const root = document.documentElement;
                    root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
                  }}
                >
                  <PaletteIcon />
                  切换明暗
                </DropdownMenuItem>
              </>
            )}
            {!standalone && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => {
                    bridge.prefill(
                      `请用「计划看板」把「${plan.title}」拆解成可执行任务：先 plan_get 读现状，再用 plan_batch 批量补齐 backlog，并按依赖关系给每个任务写清验收清单。`,
                    );
                    bridge.notify("已填入对话输入框");
                  }}
                >
                  <SparklesIcon />
                  让 AI 拆解计划
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 pb-2">
        <div className="flex shrink-0 items-center rounded-control bg-secondary p-0.5" role="tablist" aria-label="视图">
          {([
            ["board", "看板"],
            ["list", "清单"],
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={view === value}
              onClick={() => onViewChange(value)}
              className={cn(
                "h-7 rounded-[6px] border px-2 text-[11px] leading-none whitespace-nowrap transition-colors",
                view === value
                  ? "border-border/70 bg-card text-ink"
                  : "border-transparent text-muted-foreground hover:text-ink",
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative order-3 h-8 w-full min-w-0 @min-[240px]:order-none @min-[240px]:w-auto @min-[240px]:flex-1">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3 -translate-y-1/2 text-muted-foreground/70" />
          <Input
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="搜索任务、标签、负责人…"
            className="h-8 min-w-0 rounded-control border-border/80 bg-card pr-7 pl-7 text-[11px]"
            aria-label="搜索任务"
          />
          {query && (
            <button
              type="button"
              onClick={() => onQueryChange("")}
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label="清空搜索"
            >
              <XIcon className="size-3" />
            </button>
          )}
        </div>

        <Hint label="新建任务 · N" side="bottom">
          <Button
            size="icon-sm"
            className="h-8 gap-1 text-[11px] @min-[420px]:w-auto @min-[420px]:px-2.5"
            onClick={onNewTask}
            aria-label="新建任务"
          >
            <PlusIcon className="size-3.5" />
            <span className="hidden @min-[420px]:inline">新建</span>
          </Button>
        </Hint>
      </div>
    </header>
  );
};
