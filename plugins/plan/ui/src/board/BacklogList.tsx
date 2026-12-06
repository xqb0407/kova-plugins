import { useState, type FC, type MouseEvent } from "react";
import { ChevronDownIcon, ChevronRightIcon, PlusIcon, SearchXIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Scrollbar } from "@/components/ui/scrollbar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { doneStatusOf, type PlanColumn, type PlanDoc, type PlanTask } from "../model";
import {
  ChecklistMeter,
  DoneCheck,
  PriorityBadge,
  StatusDot,
  TagChip,
  relativeTime,
} from "./bits";

type Props = {
  plan: PlanDoc;
  tasks: PlanTask[];
  query: string;
  onEdit: (task: PlanTask) => void;
  onMove: (task: PlanTask, status: string, beforeId: string | null) => void;
  onToggleDone: (task: PlanTask) => void;
  onAdd: (status?: string) => void;
  onClearQuery: () => void;
};

export const BacklogList: FC<Props> = ({ plan, tasks, query, onEdit, onMove, onToggleDone, onAdd, onClearQuery }) => {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const doneStatus = doneStatusOf(plan);
  const hasQuery = query.trim().length > 0;

  if (hasQuery && tasks.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="grid size-11 place-items-center rounded-card border border-border bg-card text-muted-foreground">
          <SearchXIcon className="size-4" />
        </div>
        <div>
          <p className="text-[13px] font-medium">没有匹配的任务</p>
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

  const toggleGroup = (id: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div
        id="backlog-scroll"
        className="persistent-scroll min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-4 pr-3"
      >
      {plan.columns.map((column: PlanColumn) => {
        const all = plan.tasks.filter((task) => task.status === column.id);
        const visible = tasks.filter((task) => task.status === column.id);
        if (hasQuery && visible.length === 0) return null;
        const isCollapsed = collapsed.has(column.id);
        return (
          <section key={column.id} className="mb-4 last:mb-0" aria-label={`${column.title} 分组`}>
            <div className="sticky top-0 z-10 flex items-center gap-1.5 bg-background px-1 py-1.5">
              <button
                type="button"
                onClick={() => toggleGroup(column.id)}
                className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-control px-1 text-left hover:bg-accent/60"
                aria-expanded={!isCollapsed}
              >
                {isCollapsed ? (
                  <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <StatusDot status={column.id} label={column.title} />
                <span className="truncate text-[13px] font-medium tracking-[-0.005em]">{column.title}</span>
                <span className="font-mono-ui text-[11px] tabular-nums text-muted-foreground/80">
                  {visible.length}
                  {visible.length !== all.length ? `/${all.length}` : ""}
                </span>
              </button>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-7 text-muted-foreground"
                onClick={() => onAdd(column.id)}
                aria-label={`在${column.title}新建任务`}
              >
                <PlusIcon className="size-3.5" />
              </Button>
            </div>

            {!isCollapsed && (
              <div className="border-t border-border/40">
                {visible.length === 0 && (
                  <div className="px-3 py-2.5 text-[11px] text-muted-foreground/70">
                    {all.length > 0 ? "当前搜索下没有匹配任务" : "这一列还没有任务"}
                  </div>
                )}
                {visible.map((task, index) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    columns={plan.columns}
                    doneStatus={doneStatus}
                    last={index === visible.length - 1}
                    onEdit={onEdit}
                    onMove={onMove}
                    onToggleDone={onToggleDone}
                  />
                ))}
              </div>
            )}
          </section>
        );
      })}
      </div>
      <Scrollbar
        targetId="backlog-scroll"
        orientation="vertical"
        label="任务列表滚动"
        className="absolute inset-y-0 right-0"
      />
    </div>
  );
};

type RowProps = {
  task: PlanTask;
  columns: PlanColumn[];
  doneStatus: string;
  last: boolean;
  onEdit: (task: PlanTask) => void;
  onMove: (task: PlanTask, status: string, beforeId: string | null) => void;
  onToggleDone: (task: PlanTask) => void;
};

const TaskRow: FC<RowProps> = ({ task, columns, doneStatus, last, onEdit, onMove, onToggleDone }) => {
  const done = task.status === doneStatus;
  const stop = (event: MouseEvent) => event.stopPropagation();

  return (
    <div
      onClick={() => onEdit(task)}
      className={cn(
        "group flex cursor-pointer items-start gap-2 px-2 py-2.5 transition-colors hover:bg-accent/60",
        !last && "border-b border-border/40",
      )}
    >
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onToggleDone(task);
        }}
        className="mt-0.5 shrink-0 rounded-full p-0.5 text-muted-foreground/60 hover:text-foreground focus-visible:ring-[2px] focus-visible:ring-ring/30 focus-visible:outline-none"
        aria-label={done ? "移回待办" : "标记完成"}
        title={done ? "移回待办" : "标记完成"}
      >
        <DoneCheck done={done} className="size-[15px]" />
      </button>

      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onEdit(task);
          }}
          className={cn(
            "block w-full truncate text-left text-[13px] font-medium leading-snug tracking-[-0.005em] outline-none",
            done && "text-muted-foreground line-through decoration-muted-foreground/40",
          )}
        >
          {task.title}
        </button>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono-ui text-[11px] text-muted-foreground">
          <PriorityBadge priority={task.priority} />
          {task.tags.slice(0, 3).map((tag) => (
            <TagChip key={tag}>{tag}</TagChip>
          ))}
          {task.tags.length > 3 && <span>+{task.tags.length - 3}</span>}
          {task.checklist.length > 0 && <ChecklistMeter task={task} />}
          {task.assignee && <span>@{task.assignee}</span>}
          <span className="tabular-nums">{relativeTime(task.updatedAt)}</span>
        </div>
      </div>

      <div className="shrink-0 pt-0.5" onClick={stop}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="inline-flex h-7 items-center gap-1.5 rounded-control px-2 font-mono-ui text-[11px] text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
              aria-label={`移动「${task.title}」到其他列`}
            >
              <StatusDot status={task.status} label={columns.find((c) => c.id === task.status)?.title} />
              {columns.find((c) => c.id === task.status)?.title ?? task.status}
              <ChevronDownIcon className="size-2.5 opacity-45" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-40">
            <DropdownMenuLabel>移动到</DropdownMenuLabel>
            {columns.map((column) => (
              <DropdownMenuItem
                key={column.id}
                disabled={column.id === task.status}
                onSelect={() => onMove(task, column.id, null)}
              >
                <StatusDot status={column.id} label={column.title} />
                {column.title}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
};
