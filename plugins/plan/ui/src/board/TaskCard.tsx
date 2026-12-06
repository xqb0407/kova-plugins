import type { DragEvent, FC, MouseEvent } from "react";
import { ArrowRightIcon, CheckIcon, PencilIcon, MoreHorizontalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { PlanColumn, PlanTask } from "../model";
import {
  ChecklistMeter,
  DoneCheck,
  PriorityBadge,
  StatusDot,
  TagChip,
  relativeTime,
} from "./bits";

type Props = {
  task: PlanTask;
  columns: PlanColumn[];
  doneStatus: string;
  dragging: boolean;
  dropBefore: boolean;
  onEdit: (task: PlanTask) => void;
  onMove: (task: PlanTask, status: string) => void;
  onToggleDone: (task: PlanTask) => void;
  onDragStart: (event: DragEvent<HTMLElement>, task: PlanTask) => void;
  onDragEnd: () => void;
  onDragOver: (event: DragEvent<HTMLElement>, task: PlanTask) => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
};

export const TaskCard: FC<Props> = ({
  task,
  columns,
  doneStatus,
  dragging,
  dropBefore,
  onEdit,
  onMove,
  onToggleDone,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}) => {
  const done = task.status === doneStatus;
  const stop = (event: MouseEvent) => event.stopPropagation();

  return (
    <>
      {dropBefore && <div className="mx-0.5 h-0.5 shrink-0 rounded-full bg-ink" aria-hidden />}
      <article
        draggable
        data-task-id={task.id}
        onDragStart={(event) => onDragStart(event, task)}
        onDragEnd={onDragEnd}
        onDragOver={(event) => onDragOver(event, task)}
        onDrop={onDrop}
        onClick={() => onEdit(task)}
        className={cn(
          "group relative cursor-grab rounded-card border border-border bg-card p-3 shadow-[var(--shadow-float)] transition-[border-color,box-shadow,opacity] duration-150 select-none",
          "hover:border-ink/20 hover:shadow-[var(--shadow-float)] active:cursor-grabbing",
          dragging && "opacity-35",
          done && "opacity-70",
        )}
      >
        <div className="absolute top-2 right-2 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100" onClick={stop}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-7 text-muted-foreground"
                aria-label="任务操作"
              >
                <MoreHorizontalIcon className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem onSelect={() => onEdit(task)}>
                <PencilIcon />
                编辑任务
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onToggleDone(task)}>
                <CheckIcon />
                {done ? "移回待办" : "标记完成"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <ArrowRightIcon />
                  移动到
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-44">
                  {columns.map((column) => (
                    <DropdownMenuItem
                      key={column.id}
                      disabled={column.id === task.status}
                      onSelect={() => onMove(task, column.id)}
                    >
                      <StatusDot status={column.id} label={column.title} />
                      {column.title}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onEdit(task);
          }}
          className={cn(
            "block w-full pr-8 text-left text-[13px] leading-[1.45] font-medium tracking-[-0.005em] outline-none",
            done && "text-muted-foreground line-through decoration-muted-foreground/40",
          )}
        >
          {task.title}
        </button>

        {task.description && (
          <p className="mt-1 line-clamp-2 pr-1 text-[11.5px] leading-[1.5] whitespace-pre-wrap text-muted-foreground">
            {task.description}
          </p>
        )}

        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono-ui text-[11px] text-muted-foreground">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onToggleDone(task);
            }}
            className={cn(
              "grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground",
              done && "text-ink",
            )}
            aria-label={done ? "移回待办" : "标记完成"}
            title={done ? "移回待办" : "标记完成"}
          >
            {done ? <DoneCheck done className="size-3.5" /> : <CheckIcon className="size-3.5" />}
          </button>
          <PriorityBadge priority={task.priority} />
          {task.tags.slice(0, 2).map((tag) => (
            <TagChip key={tag}>{tag}</TagChip>
          ))}
          {task.tags.length > 2 && <span>+{task.tags.length - 2}</span>}
          {task.checklist.length > 0 && <ChecklistMeter task={task} />}
          <span className="ml-auto flex items-center gap-1.5">
            {task.assignee && <span>@{task.assignee}</span>}
            <span className="tabular-nums">{relativeTime(task.updatedAt)}</span>
          </span>
        </div>
      </article>
    </>
  );
};
