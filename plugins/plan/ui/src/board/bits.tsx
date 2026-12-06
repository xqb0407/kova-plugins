import type { FC, ReactNode } from "react";
import { CheckIcon, ListChecksIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  PRIORITY_LABEL,
  type PlanPriority,
  type PlanTask,
} from "../model";

/**
 * 状态语义色取自 Cursor 时间线的静音色板：
 * 暖沙 = 进行中，灰蓝 = 待验收，苔绿 = 已完成。其余列走暖灰。
 * 组件只用一个 6px 圆点表达状态，避免自定义图形带来的陌生感。
 */
export const COLUMN_TONES: Record<string, string> = {
  backlog: "bg-col-backlog",
  todo: "bg-col-todo",
  in_progress: "bg-col-in_progress",
  review: "bg-col-review",
  done: "bg-col-done",
};

export function columnTone(id: string): string {
  return COLUMN_TONES[id] ?? "bg-muted-foreground";
}

export const StatusDot: FC<{
  status: string;
  label?: string;
  size?: number;
  className?: string;
}> = ({ status, label, size = 6, className }) => (
  <span
    role="img"
    aria-label={label ? `状态：${label}` : `状态：${status}`}
    title={label ?? status}
    className={cn("inline-block shrink-0 rounded-full", columnTone(status), className)}
    style={{ width: size, height: size }}
  />
);

/** 工程语汇的优先级微标：紧急 / 高 / 中 / 低；只有紧急用朱砂红 */
export const PriorityBadge: FC<{
  priority: PlanPriority | null;
  className?: string;
}> = ({ priority, className }) => {
  if (!priority) return null;
  const tone =
    priority === "urgent"
      ? "bg-urgent-soft text-urgent"
      : "bg-secondary/70 text-muted-foreground";
  return (
    <span
      title={`优先级：${PRIORITY_LABEL[priority]}`}
      className={cn(
        "inline-flex items-center rounded-control px-1.5 py-0.5 font-mono-ui text-[11px] leading-none tracking-[0.02em]",
        tone,
        className,
      )}
    >
      {PRIORITY_LABEL[priority]}
    </span>
  );
};

export const TagChip: FC<{ children: ReactNode; className?: string }> = ({ children, className }) => (
  <span
    className={cn(
      "inline-flex max-w-[7.5rem] items-center truncate rounded-control bg-secondary/60 px-1.5 py-0.5 font-mono-ui text-[11px] leading-none tracking-[0.01em] text-muted-foreground",
      className,
    )}
  >
    <span className="truncate">{children}</span>
  </span>
);

export const ChecklistMeter: FC<{ task: PlanTask; className?: string }> = ({ task, className }) => {
  if (task.checklist.length === 0) return null;
  const done = task.checklist.filter((item) => item.done).length;
  const pct = Math.round((done / task.checklist.length) * 100);
  const complete = done === task.checklist.length;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 font-mono-ui text-[11px] tabular-nums",
        complete ? "text-success" : "text-muted-foreground",
        className,
      )}
      title={`清单 ${done}/${task.checklist.length}`}
    >
      <ListChecksIcon className="size-2.5" />
      {done}/{task.checklist.length}
      <span className="h-px w-6 overflow-hidden bg-border">
        <span
          className={cn("block h-px", complete ? "bg-success" : "bg-ink")}
          style={{ width: `${pct}%` }}
        />
      </span>
    </span>
  );
};

/** 复选框：纸面圆环，选中后实心墨色；彩色只留给状态点 */
export const DoneCheck: FC<{ done: boolean; className?: string }> = ({ done, className }) => (
  <span
    className={cn(
      "grid size-4 shrink-0 place-items-center rounded-full border transition-colors",
      done ? "border-ink bg-ink text-background" : "border-border bg-transparent text-transparent",
      className,
    )}
  >
    <CheckIcon className="size-2.5" strokeWidth={3} />
  </span>
);

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  const delta = Date.now() - time;
  if (delta < 45_000) return "刚刚";
  if (delta < 3_600_000) return `${Math.max(1, Math.round(delta / 60_000))}m`;
  if (delta < 86_400_000) return `${Math.round(delta / 3_600_000)}h`;
  if (delta < 7 * 86_400_000) return `${Math.round(delta / 86_400_000)}d`;
  const date = new Date(time);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

export function clockTime(ms: number | null): string {
  if (!ms) return "";
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
