import { useEffect, useRef, useState, type FC, type KeyboardEvent } from "react";
import { CalendarClockIcon, CheckIcon, ListChecksIcon, PlusIcon, TagIcon, Trash2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Scrollbar } from "@/components/ui/scrollbar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  PRIORITIES,
  MAX_TAGS,
  type ChecklistInput,
  type PlanColumn,
  type PlanPriority,
  type PlanTask,
} from "../model";
import { DoneCheck, PriorityBadge, StatusDot } from "./bits";

export type TaskDraftFields = {
  title: string;
  description: string;
  status: string;
  priority: PlanPriority | null;
  tags: string[];
  assignee: string;
  checklist: ChecklistInput[];
};

type DraftChecklist = { id?: string; text: string; done: boolean };

type Draft = {
  title: string;
  description: string;
  status: string;
  priority: PlanPriority | null;
  tags: string[];
  assignee: string;
  checklist: DraftChecklist[];
};

type Props = {
  open: boolean;
  task: PlanTask | null;
  defaultStatus: string;
  columns: PlanColumn[];
  allTags: string[];
  onClose: () => void;
  onSave: (fields: TaskDraftFields) => boolean;
  onDelete: (task: PlanTask) => void;
};

function initialDraft(task: PlanTask | null, defaultStatus: string): Draft {
  return {
    title: task?.title ?? "",
    description: task?.description ?? "",
    status: task?.status ?? defaultStatus,
    priority: task?.priority ?? null,
    tags: task ? [...task.tags] : [],
    assignee: task?.assignee ?? "",
    checklist: task ? task.checklist.map((item) => ({ ...item })) : [],
  };
}

export const TaskDialog: FC<Props> = ({
  open,
  task,
  defaultStatus,
  columns,
  allTags,
  onClose,
  onSave,
  onDelete,
}) => {
  const [draft, setDraft] = useState<Draft>(() => initialDraft(task, defaultStatus));
  const [tagInput, setTagInput] = useState("");
  const [checklistInput, setChecklistInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(initialDraft(task, defaultStatus));
    setTagInput("");
    setChecklistInput("");
    setError(null);
    setDeleteArmed(false);
    const timer = requestAnimationFrame(() => titleRef.current?.focus());
    return () => cancelAnimationFrame(timer);
  }, [open, task, defaultStatus]);

  const patch = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const addTag = (raw: string) => {
    const tag = raw.trim().replace(/^#+/, "").slice(0, 32);
    if (!tag) return;
    setDraft((current) => {
      if (current.tags.some((item) => item.toLowerCase() === tag.toLowerCase())) return current;
      if (current.tags.length >= MAX_TAGS) return current;
      return { ...current, tags: [...current.tags, tag] };
    });
    setTagInput("");
  };

  const removeTag = (tag: string) =>
    setDraft((current) => ({ ...current, tags: current.tags.filter((item) => item !== tag) }));

  const addChecklistItem = (raw: string) => {
    const text = raw.trim();
    if (!text) return;
    setDraft((current) => ({
      ...current,
      checklist: [...current.checklist, { text: text.slice(0, 400), done: false }],
    }));
    setChecklistInput("");
  };

  const submit = () => {
    const title = draft.title.trim();
    if (!title) {
      setError("请填写任务标题");
      titleRef.current?.focus();
      return;
    }
    const fields: TaskDraftFields = {
      title,
      description: draft.description.trim(),
      status: draft.status,
      priority: draft.priority,
      tags: draft.tags,
      assignee: draft.assignee.trim(),
      checklist: draft.checklist
        .filter((item) => item.text.trim())
        .map((item) => ({ id: item.id, text: item.text.trim(), done: item.done })),
    };
    if (onSave(fields)) onClose();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      submit();
    }
  };

  const suggestions = allTags
    .filter((tag) => !draft.tags.some((item) => item.toLowerCase() === tag.toLowerCase()))
    .slice(0, 6);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="@container w-[calc(100%-1.5rem)] max-w-[560px] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden rounded-overlay p-0"
        onKeyDown={onKeyDown}
      >
        <DialogHeader className="border-b border-border/50 px-4 pt-4 pr-10 pb-3">
          <DialogTitle className="text-[16px] font-normal tracking-[-0.02em]">{task ? "编辑任务" : "新建任务"}</DialogTitle>
          <DialogDescription className="text-[11px] leading-relaxed">
            {task ? `任务 ${task.id}` : "标题动词开头，描述里写清完成标准；Ctrl/⌘ + Enter 保存。"}
          </DialogDescription>
        </DialogHeader>

        <div className="relative min-h-0 flex-1 overflow-hidden">
          <div
            id="task-dialog-scroll"
            className="persistent-scroll h-full min-h-0 space-y-4 overflow-y-auto px-4 py-4 pr-3"
          >
          <div className="space-y-1.5">
            <Label htmlFor="plan-task-title" className="text-[11px]">标题</Label>
            <Input
              id="plan-task-title"
              ref={titleRef}
              value={draft.title}
              maxLength={200}
              onChange={(event) => {
                patch("title", event.target.value);
                if (error) setError(null);
              }}
              placeholder="例如：实现 plan MCP 的批量操作"
              className="h-9 text-[13px] font-medium"
              aria-invalid={!!error}
            />
            {error && <p className="text-[11px] text-destructive">{error}</p>}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="plan-task-desc" className="text-[11px]">描述 / 验收标准</Label>
            <Textarea
              id="plan-task-desc"
              value={draft.description}
              maxLength={20_000}
              onChange={(event) => patch("description", event.target.value)}
              placeholder="写清背景、完成标准、需要注意的边界…"
              className="min-h-20 bg-card"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 @min-[340px]:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-[11px]">状态</Label>
              <Select value={draft.status} onValueChange={(value) => patch("status", value)}>
                <SelectTrigger className="h-9 w-full bg-card">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {columns.map((column) => (
                    <SelectItem key={column.id} value={column.id}>
                      <span className="inline-flex items-center gap-1.5">
                        <StatusDot status={column.id} label={column.title} />
                        {column.title}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-[11px]">优先级</Label>
              <Select
                value={draft.priority ?? "none"}
                onValueChange={(value) => patch("priority", value === "none" ? null : (value as PlanPriority))}
              >
                <SelectTrigger className="h-9 w-full bg-card">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">
                    <span className="text-muted-foreground">不设</span>
                  </SelectItem>
                  {PRIORITIES.map((priority) => (
                    <SelectItem key={priority} value={priority}>
                      <span className="inline-flex items-center gap-1.5">
                        <PriorityBadge priority={priority} />
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="plan-task-assignee" className="text-[11px]">负责人</Label>
            <Input
              id="plan-task-assignee"
              value={draft.assignee}
              maxLength={80}
              onChange={(event) => patch("assignee", event.target.value)}
              placeholder="留空表示未分配；可填 agent / 我 / 姓名"
              className="h-9 bg-card"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="plan-task-tag" className="text-[11px]">标签</Label>
            <div className="flex min-h-10 flex-wrap items-center gap-1 rounded-control border border-input bg-card p-2">
              <TagIcon className="ml-0.5 size-3 shrink-0 text-muted-foreground/70" />
              {draft.tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-0.5 rounded-control bg-secondary/60 px-1.5 py-0.5 font-mono-ui text-[11px] text-muted-foreground"
                >
                  {tag}
                  <button
                    type="button"
                    onClick={() => removeTag(tag)}
                    className="rounded-full p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                    aria-label={`移除标签 ${tag}`}
                  >
                    <XIcon className="size-2.5" />
                  </button>
                </span>
              ))}
              <input
                id="plan-task-tag"
                value={tagInput}
                onChange={(event) => setTagInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter" || event.key === ",") {
                    event.preventDefault();
                    addTag(tagInput);
                  } else if (event.key === "Backspace" && !tagInput && draft.tags.length > 0) {
                    removeTag(draft.tags[draft.tags.length - 1]!);
                  }
                }}
                placeholder={draft.tags.length ? "" : "输入后回车添加"}
                className="h-6 min-w-20 flex-1 bg-transparent px-1 text-xs outline-none placeholder:text-muted-foreground/60"
              />
            </div>
            {suggestions.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="font-mono-ui text-[11px] text-muted-foreground/70">常用：</span>
                {suggestions.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => addTag(tag)}
                    className="rounded-control border border-border px-1.5 py-0.5 font-mono-ui text-[11px] text-muted-foreground hover:border-ink/25 hover:text-foreground"
                  >
                    + {tag}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="inline-flex items-center gap-1 text-[11px]">
                <ListChecksIcon className="size-3" />
                验收清单
              </Label>
              <span className="font-mono-ui text-[11px] text-muted-foreground">
                {draft.checklist.filter((item) => item.done).length}/{draft.checklist.length}
              </span>
            </div>
            <div className="space-y-1">
              {draft.checklist.map((item, index) => (
                <div key={item.id ?? `new-${index}`} className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((current) => {
                        const next = [...current.checklist];
                        next[index] = { ...next[index]!, done: !next[index]!.done };
                        return { ...current, checklist: next };
                      })
                    }
                    className="shrink-0 rounded-full p-0.5 hover:opacity-80"
                    aria-label={item.done ? "标记未完成" : "标记完成"}
                  >
                    <DoneCheck done={item.done} className="size-3.5" />
                  </button>
                  <Input
                    value={item.text}
                    onChange={(event) =>
                      setDraft((current) => {
                        const next = [...current.checklist];
                        next[index] = { ...next[index]!, text: event.target.value };
                        return { ...current, checklist: next };
                      })
                    }
                    className={cn(
                      "h-8 flex-1 border-transparent bg-transparent px-1.5 text-xs shadow-none focus-visible:border-ink",
                      item.done && "text-muted-foreground line-through",
                    )}
                    aria-label={`清单项 ${index + 1}`}
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((current) => ({
                        ...current,
                        checklist: current.checklist.filter((_, i) => i !== index),
                      }))
                    }
                    className="rounded-full p-1 text-muted-foreground/60 hover:bg-accent hover:text-destructive"
                    aria-label="删除清单项"
                  >
                    <XIcon className="size-3" />
                  </button>
                </div>
              ))}
              <div className="flex items-center gap-1.5 pt-0.5">
                <span className="grid size-4 place-items-center text-muted-foreground/60">
                  <PlusIcon className="size-3" />
                </span>
                <Input
                  value={checklistInput}
                  onChange={(event) => setChecklistInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Enter") {
                      event.preventDefault();
                      addChecklistItem(checklistInput);
                    }
                  }}
                  placeholder="添加验收项，回车确认"
                  className="h-8 flex-1 bg-card px-1.5 text-xs"
                  aria-label="添加验收项"
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="size-7"
                  onClick={() => addChecklistItem(checklistInput)}
                  disabled={!checklistInput.trim()}
                  aria-label="添加验收项"
                >
                  <CheckIcon className="size-3.5" />
                </Button>
              </div>
            </div>
          </div>

          {task && (
            <p className="flex items-center gap-1 font-mono-ui text-[11px] text-muted-foreground/70">
              <CalendarClockIcon className="size-3" />
              创建于 {new Date(task.createdAt).toLocaleString("zh-CN", { hour12: false })} · 更新于{" "}
              {new Date(task.updatedAt).toLocaleString("zh-CN", { hour12: false })}
            </p>
          )}
          </div>
          <Scrollbar
            targetId="task-dialog-scroll"
            orientation="vertical"
            label="任务详情滚动"
            className="absolute inset-y-0 right-0"
          />
        </div>

        <DialogFooter className="flex-wrap justify-end gap-2 border-t border-border/50 px-4 py-3">
          {task && (
            <div className="basis-full @min-[440px]:mr-auto @min-[440px]:basis-auto">
              {deleteArmed ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-destructive">确定删除？</span>
                  <Button
                    variant="destructive"
                    size="sm"
                    className="h-8"
                    onClick={() => {
                      onDelete(task);
                      onClose();
                    }}
                  >
                    删除
                  </Button>
                  <Button variant="ghost" size="sm" className="h-8" onClick={() => setDeleteArmed(false)}>
                    取消
                  </Button>
                </div>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 text-muted-foreground hover:text-destructive"
                  onClick={() => setDeleteArmed(true)}
                >
                  <Trash2Icon />
                  删除任务
                </Button>
              )}
            </div>
          )}
          <Button variant="ghost" size="sm" className="h-8" onClick={onClose}>
            取消
          </Button>
          <Button size="lg" className="h-9 px-4" onClick={submit}>
            {task ? "保存修改" : "创建任务"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
