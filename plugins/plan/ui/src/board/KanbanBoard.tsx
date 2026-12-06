import { useMemo, useRef, useState, type DragEvent, type FC } from "react";
import { PlusIcon, SearchXIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Hint } from "@/components/ui/tooltip";
import { Scrollbar } from "@/components/ui/scrollbar";
import { cn } from "@/lib/utils";
import { doneStatusOf, type PlanDoc, type PlanTask } from "../model";
import { StatusDot } from "./bits";
import { BoardNavigation } from "./BoardNavigation";
import { TaskCard } from "./TaskCard";

type Props = {
  plan: PlanDoc;
  tasks: PlanTask[];
  query: string;
  onEdit: (task: PlanTask) => void;
  onMove: (task: PlanTask, status: string, beforeId: string | null) => void;
  onToggleDone: (task: PlanTask) => void;
  onAdd: (status?: string) => void;
  onQuickAdd: (status: string, title: string) => void;
  onSeed: () => void;
  onClearQuery: () => void;
};

type DropTarget = { status: string; beforeId: string | null };

export const KanbanBoard: FC<Props> = ({
  plan,
  tasks,
  query,
  onEdit,
  onMove,
  onToggleDone,
  onAdd,
  onQuickAdd,
  onSeed,
  onClearQuery,
}) => {
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const dropRef = useRef<DropTarget | null>(null);
  const [composerFor, setComposerFor] = useState<string | null>(null);
  const [composerText, setComposerText] = useState("");
  const composerRef = useRef<HTMLInputElement>(null);
  const doneStatus = doneStatusOf(plan);
  const hasQuery = query.trim().length > 0;
  const navigationColumns = useMemo(
    () =>
      plan.columns.map((column) => ({
        id: column.id,
        title: column.title,
        count: plan.tasks.filter((task) => task.status === column.id).length,
      })),
    [plan],
  );

  const setDropTarget = (next: DropTarget | null) => {
    dropRef.current = next;
    setDrop(next);
  };

  const clearDrag = () => {
    setDragId(null);
    setDropTarget(null);
  };

  const startDrag = (event: DragEvent<HTMLElement>, task: PlanTask) => {
    setDragId(task.id);
    event.dataTransfer.effectAllowed = "move";
    try {
      event.dataTransfer.setData("text/plain", task.id);
    } catch {}
  };

  const dragOverCard = (event: DragEvent<HTMLElement>, task: PlanTask) => {
    if (!dragId) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const before = event.clientY < rect.top + rect.height / 2;
    const list = tasks.filter((item) => item.status === task.status);
    const index = list.findIndex((item) => item.id === task.id);
    const beforeId = before ? task.id : (list[index + 1]?.id ?? null);
    const next = { status: task.status, beforeId };
    if (dropRef.current?.status !== next.status || dropRef.current?.beforeId !== next.beforeId) {
      setDropTarget(next);
    }
  };

  const dragOverColumn = (event: DragEvent<HTMLElement>, status: string) => {
    if (!dragId) return;
    const target = event.target as HTMLElement;
    if (target.closest("[data-task-id]")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (dropRef.current?.status !== status || dropRef.current?.beforeId !== null) {
      setDropTarget({ status, beforeId: null });
    }
  };

  const applyDrop = () => {
    const target = dropRef.current;
    if (!dragId || !target) {
      clearDrag();
      return;
    }
    const task = plan.tasks.find((item) => item.id === dragId);
    if (task) onMove(task, target.status, target.beforeId);
    clearDrag();
  };

  const dropOnCard = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    applyDrop();
  };

  const dropOnColumn = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    applyDrop();
  };

  const openComposer = (status: string) => {
    setComposerFor(status);
    setComposerText("");
    requestAnimationFrame(() => composerRef.current?.focus());
  };

  const commitComposer = () => {
    if (!composerFor) return;
    const title = composerText.trim();
    if (!title) {
      setComposerFor(null);
      setComposerText("");
      return;
    }
    onQuickAdd(composerFor, title);
    setComposerText("");
    requestAnimationFrame(() => composerRef.current?.focus());
  };

  if (plan.tasks.length === 0 && !hasQuery) {
    return <BoardEmpty onAdd={() => onAdd()} onSeed={onSeed} />;
  }

  if (tasks.length === 0 && hasQuery) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="grid size-11 place-items-center rounded-card border border-border bg-card text-muted-foreground">
          <SearchXIcon className="size-4" />
        </div>
        <div>
          <p className="text-[15px] font-medium">没有匹配的任务</p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">换个关键词，或回到全部任务。</p>
        </div>
        <button
          type="button"
          onClick={onClearQuery}
          className="group inline-flex items-center gap-1 text-[12px] text-brand hover:underline"
        >
          清空搜索
          <span aria-hidden className="transition-transform duration-150 group-hover:translate-x-0.5">
            →
          </span>
        </button>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        id="board-scroll"
        tabIndex={0}
        aria-label="看板任务"
        className="persistent-scroll flex min-h-0 min-w-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-auto overflow-y-hidden px-3 pt-3 pb-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/30"
      >
        {plan.columns.map((column, index) => {
        const all = plan.tasks.filter((task) => task.status === column.id);
        const visible = tasks.filter((task) => task.status === column.id);
        const isTargetColumn = drop?.status === column.id;
        const showEndDrop = isTargetColumn && drop?.beforeId === null && visible.length > 0;
        const isComposing = composerFor === column.id;

        return (
          <section
            key={column.id}
            id={`board-column-${index}`}
            data-board-column={column.id}
            onDragOver={(event) => dragOverColumn(event, column.id)}
            onDrop={dropOnColumn}
            className="flex h-full min-h-0 w-[calc(100%-1.5rem)] shrink-0 snap-start flex-col @min-[640px]:w-[264px]"
            aria-label={`${column.title} 列`}
          >
            <header className="mb-1 flex shrink-0 items-center gap-1.5 border-b border-border/50 px-2 pt-1.5 pb-2">
              <StatusDot status={column.id} label={column.title} />
              <h2
                className="truncate text-[13px] font-semibold tracking-[-0.005em]"
                title={column.hint || undefined}
              >
                {column.title}
              </h2>
              <span className="font-mono-ui text-[11px] tabular-nums text-muted-foreground/80">
                {hasQuery && visible.length !== all.length ? `${visible.length}/${all.length}` : all.length}
              </span>
              <Hint label={`在「${column.title}」新建任务`} side="bottom">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="ml-auto size-7 text-muted-foreground"
                  onClick={() => onAdd(column.id)}
                  aria-label={`在${column.title}新建任务`}
                >
                  <PlusIcon className="size-3.5" />
                </Button>
              </Hint>
            </header>

            <div className="relative min-h-0 min-w-0 flex-1">
              <div
                id={`board-task-list-${index}`}
                className="persistent-scroll flex h-full min-h-0 flex-col gap-2.5 overflow-y-auto px-2 pb-1 pr-3"
                aria-label={`${column.title} 任务列表`}
              >
                {visible.map((task) => (
                <TaskCard
                  key={task.id}
                  task={task}
                  columns={plan.columns}
                  doneStatus={doneStatus}
                  dragging={dragId === task.id}
                  dropBefore={isTargetColumn && drop?.beforeId === task.id && dragId !== task.id}
                  onEdit={onEdit}
                  onMove={(item, status) => onMove(item, status, null)}
                  onToggleDone={onToggleDone}
                  onDragStart={startDrag}
                  onDragEnd={clearDrag}
                  onDragOver={dragOverCard}
                  onDrop={dropOnCard}
                />
              ))}
              {showEndDrop && <div className="h-0.5 shrink-0 rounded-full bg-ink" aria-hidden />}
              {visible.length === 0 && !isComposing && (
                <button
                  type="button"
                  onClick={() => openComposer(column.id)}
                  className={cn(
                    "grid min-h-24 place-items-center rounded-card border border-dashed border-border/80 px-3 py-3 text-center text-[11.5px] text-muted-foreground/70 transition-colors hover:border-ink/20 hover:text-foreground",
                    isTargetColumn && "border-ink/30 bg-background/40",
                  )}
                >
                  {hasQuery ? "这一列没有匹配任务" : "拖动任务到这里，或点击添加"}
                </button>
              )}

              {isComposing && (
                <div className="rounded-card border border-border bg-card p-2">
                  <Input
                    ref={composerRef}
                    value={composerText}
                    onChange={(event) => setComposerText(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === "Enter") {
                        event.preventDefault();
                        commitComposer();
                      } else if (event.key === "Escape") {
                        setComposerFor(null);
                        setComposerText("");
                      }
                    }}
                    placeholder={`添加到「${column.title}」…`}
                    className="rounded-control border-0 bg-transparent px-1 text-xs shadow-none focus-visible:ring-0"
                    aria-label={`快速添加任务到${column.title}`}
                  />
                  <div className="mt-1 flex items-center justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setComposerFor(null);
                        setComposerText("");
                      }}
                    >
                      取消
                    </Button>
                    <Button size="sm" onClick={commitComposer} disabled={!composerText.trim()}>
                      添加
                    </Button>
                  </div>
                </div>
              )}
              </div>
              <Scrollbar
                targetId={`board-task-list-${index}`}
                orientation="vertical"
                label={`${column.title}任务列表滚动`}
                className="absolute inset-y-0 right-0"
              />
            </div>

            <div className="shrink-0 p-1.5 pt-1">
              <button
                type="button"
                onClick={() => openComposer(column.id)}
                className="flex h-8 w-full items-center gap-1 rounded-control px-2 font-mono-ui text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <PlusIcon className="size-3" />
                添加任务
              </button>
            </div>
          </section>
        );
        })}
      </div>
      <BoardNavigation targetId="board-scroll" columns={navigationColumns} />
    </div>
  );
};

const BoardEmpty: FC<{ onAdd: () => void; onSeed: () => void }> = ({ onAdd, onSeed }) => (
  <div className="flex flex-1 flex-col items-center justify-center gap-3 px-5 py-6 text-center">
    <div className="grid size-11 place-items-center rounded-card border border-border bg-card text-muted-foreground">
      <PlusIcon className="size-5" />
    </div>
    <div className="max-w-[19rem]">
      <h3 className="text-[15px] font-medium tracking-[-0.01em]">让计划落在看板上</h3>
      <p className="mt-1 text-balance text-[12px] leading-relaxed text-muted-foreground">
        把目标拆成可验收的任务，拖动推进状态；agent 会同步更新这张看板。
      </p>
    </div>
    <div className="flex flex-wrap items-center justify-center gap-2">
      <Button size="sm" className="h-8 px-3.5" onClick={onAdd}>
        <PlusIcon />
        添加第一个任务
      </Button>
      <button
        type="button"
        onClick={onSeed}
        className="group inline-flex items-center gap-1 text-[12px] text-brand hover:underline"
      >
        填入示例
        <span aria-hidden className="transition-transform duration-150 group-hover:translate-x-0.5">
          →
        </span>
      </button>
    </div>
  </div>
);
