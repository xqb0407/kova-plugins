import type { FC } from "react";
import { FilePlusIcon, KanbanSquareIcon, PlusIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Scrollbar } from "@/components/ui/scrollbar";
import { bridge, type DocListItem } from "../bridge";
import { PLAN_SUFFIX } from "../model";

type Props = {
  workspaceName: string;
  standalone: boolean;
  history: DocListItem[] | null;
  waitingDoc: boolean;
  onCreate: () => void;
  onOpenExisting: () => void;
  onBind: (path: string) => void;
  onReloadHistory: () => void;
};

function displayName(item: DocListItem): string {
  return item.name.replace(/\.plan\.json$/i, "").replace(/\.plan$/i, "") || item.path;
}

export const Welcome: FC<Props> = ({
  workspaceName,
  standalone,
  history,
  waitingDoc,
  onCreate,
  onOpenExisting,
  onBind,
  onReloadHistory,
}) => (
  <div className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background">
    <div
      id="welcome-scroll"
      className="persistent-scroll flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto pr-3"
    >
      <div className="mx-auto my-auto flex w-full max-w-[27rem] shrink-0 flex-col px-5 py-8">
      <div className="flex animate-fade-up items-center gap-3">
        <div className="grid size-10 shrink-0 place-items-center rounded-card bg-ink text-background">
          <KanbanSquareIcon className="size-5" />
        </div>
        <div className="min-w-0">
          <span className="font-mono-ui text-[11px] tracking-[0.08em] text-muted-foreground uppercase">
            PLAN / {workspaceName || "LOCAL"}
          </span>
          <h1 className="mt-0.5 text-[20px] leading-[1.2] font-medium tracking-[-0.02em]">计划看板</h1>
        </div>
      </div>

      <p className="mt-3 max-w-[22rem] text-[12px] leading-relaxed text-muted-foreground">
        通过看板、Backlog 和验收清单管理任务；agent 可经 MCP 同步更新。
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button className="h-8 px-4" onClick={onCreate} disabled={waitingDoc}>
          <PlusIcon />
          {waitingDoc ? "正在打开…" : "新建计划"}
        </Button>
        <Button
          variant="outline"
          className="h-8 px-4"
          onClick={onOpenExisting}
          disabled={standalone || waitingDoc}
        >
          打开计划
        </Button>
        {!standalone && (
          <button
            type="button"
            onClick={() =>
              bridge.prefill(
                "请用「计划看板」帮我拆解这个目标：先 plan_create 建一张计划（路径用 <项目名>.plan.json），再按依赖顺序 plan_batch 拆成可验收的任务，并按 backlog / todo / in_progress / review / done 排好；然后调用 open_plugin_panel 打开面板。目标：",
              )
            }
            className="group inline-flex items-center gap-1 text-[12px] text-brand hover:underline"
          >
            让 AI 拆解
            <span aria-hidden className="transition-transform duration-150 group-hover:translate-x-0.5">
              →
            </span>
          </button>
        )}
      </div>

      {history && history.length > 0 && (
        <div className="mt-6">
          <div className="flex items-center justify-between border-b border-border/70 pb-1.5">
            <h2 className="font-mono-ui text-[11px] tracking-[0.08em] text-muted-foreground uppercase">
              最近计划
            </h2>
            <button
              type="button"
              onClick={onReloadHistory}
              className="text-[11px] text-muted-foreground hover:text-ink"
            >
              刷新
            </button>
          </div>
          <div className="relative max-h-56">
            <div
              id="recent-plans-scroll"
              className="persistent-scroll max-h-56 overflow-y-auto pr-3"
            >
            {history.slice(0, 20).map((item) => (
              <button
                key={item.path}
                type="button"
                onClick={() => onBind(item.path)}
                className="group flex w-full items-center gap-2 border-b border-border/50 py-2 text-left transition-colors hover:bg-accent/40"
              >
                <FilePlusIcon className="size-3.5 shrink-0 text-muted-foreground/60" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[12px]">{displayName(item)}</span>
                    {item.corrupt && (
                      <span className="inline-flex items-center gap-0.5 font-mono-ui text-[11px] tracking-[0.06em] text-urgent uppercase">
                        <TriangleAlertIcon className="size-2.5" />
                        损坏
                      </span>
                    )}
                  </span>
                  <span className="block truncate font-mono-ui text-[11px] text-muted-foreground">
                    {item.path}
                  </span>
                </span>
                <span
                  aria-hidden
                  className="text-muted-foreground/40 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-ink"
                >
                  →
                </span>
              </button>
            ))}
            </div>
            <Scrollbar
              targetId="recent-plans-scroll"
              orientation="vertical"
              label="最近计划滚动"
              className="absolute inset-y-0 right-0"
            />
          </div>
        </div>
      )}

      {history && history.length === 0 && !standalone && (
        <p className="mt-6 text-[11px] leading-relaxed text-muted-foreground/70">
          还没有 {PLAN_SUFFIX} 计划档。让 agent 用 plan MCP 建一张，或现在开始。
        </p>
      )}

      {standalone && (
        <p className="mt-6 font-mono-ui text-[11px] leading-relaxed text-muted-foreground/70">
          本地模式 · 文档保存在浏览器 localStorage；装进 Kova 后读写工作区 {PLAN_SUFFIX}。
        </p>
      )}
      </div>
    </div>
    <Scrollbar
      targetId="welcome-scroll"
      orientation="vertical"
      label="欢迎页滚动"
      className="absolute inset-y-0 right-0"
    />
  </div>
);
