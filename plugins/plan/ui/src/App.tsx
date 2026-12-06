import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Loader2Icon, RefreshCwIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  doneStatusOf,
  filterTasks,
  planStats,
  resolveStatus,
  type PlanTask,
  type PlanOp,
} from "./model";
import { usePlanDoc } from "./usePlanDoc";
import { Header, type ViewMode } from "./board/Header";
import { KanbanBoard } from "./board/KanbanBoard";
import { BacklogList } from "./board/BacklogList";
import { TaskDialog, type TaskDraftFields } from "./board/TaskDialog";
import { Welcome } from "./board/Welcome";
import { BindPlanDialog, CreatePlanDialog } from "./board/PlanDialogs";

export const App = () => {
  const state = usePlanDoc();
  const { plan, commit } = state;
  const [view, setView] = useState<ViewMode>("board");
  const [query, setQuery] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogTask, setDialogTask] = useState<PlanTask | null>(null);
  const [dialogStatus, setDialogStatus] = useState("backlog");
  const [createOpen, setCreateOpen] = useState(false);
  const [bindOpen, setBindOpen] = useState(false);

  const stats = useMemo(() => (plan ? planStats(plan) : null), [plan]);
  const tasks = useMemo(() => (plan ? filterTasks(plan, query) : []), [plan, query]);
  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of plan?.tasks ?? []) {
      for (const tag of task.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([tag]) => tag);
  }, [plan]);

  const defaultStatus = plan
    ? (resolveStatus(plan.columns, "backlog") ?? plan.columns[0]!.id)
    : "backlog";

  useEffect(() => {
    document.title = plan ? `${plan.title} · 计划看板` : "计划看板";
  }, [plan]);

  // 换绑/新建别的计划档时，清掉上一个档的搜索与编辑弹窗，避免把旧任务 id 写进新档。
  useEffect(() => {
    setQuery("");
    setDialogOpen(false);
  }, [state.filePath]);

  const openNewTask = (status?: string) => {
    if (!plan) return;
    setDialogTask(null);
    setDialogStatus((status && resolveStatus(plan.columns, status)) || defaultStatus);
    setDialogOpen(true);
  };

  const openEdit = (task: PlanTask) => {
    setDialogTask(task);
    setDialogStatus(task.status);
    setDialogOpen(true);
  };

  const moveTask = (task: PlanTask, status: string, beforeId: string | null) => {
    const op: PlanOp = {
      op: "task.move",
      id: task.id,
      status,
      ...(beforeId ? { beforeId } : {}),
    };
    commit([op]);
  };

  const toggleDone = (task: PlanTask) => {
    if (!plan) return;
    const done = doneStatusOf(plan);
    const target =
      task.status === done
        ? (resolveStatus(plan.columns, "todo") ??
          plan.columns.find((column) => column.id !== done)?.id ??
          done)
        : done;
    commit([{ op: "task.move", id: task.id, status: target }]);
  };

  const quickAdd = (status: string, title: string) => {
    commit([
      {
        op: "task.add",
        title,
        status,
        priority: null,
        tags: [],
        assignee: null,
        checklist: [],
      },
    ]);
  };

  const saveDialog = (fields: TaskDraftFields): boolean => {
    if (dialogTask) {
      const result = commit([
        {
          op: "task.update",
          id: dialogTask.id,
          patch: {
            title: fields.title,
            description: fields.description,
            status: fields.status,
            priority: fields.priority,
            tags: fields.tags,
            assignee: fields.assignee || null,
            checklist: fields.checklist,
          },
        },
      ]);
      return result !== null;
    }
    const result = commit([
      {
        op: "task.add",
        title: fields.title,
        description: fields.description,
        status: fields.status,
        priority: fields.priority,
        tags: fields.tags,
        assignee: fields.assignee || null,
        checklist: fields.checklist,
      },
    ]);
    return result !== null;
  };

  const deleteTask = (task: PlanTask) => {
    commit([{ op: "task.delete", id: task.id }]);
  };

  /* ---------------- 键盘快捷键 ---------------- */

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (dialogOpen || createOpen || bindOpen) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable=true]")) return;
      if (event.key === "n" || event.key === "N") {
        if (!plan) return;
        event.preventDefault();
        openNewTask();
      } else if (event.key === "/") {
        const input = document.querySelector<HTMLInputElement>('input[aria-label="搜索任务"]');
        if (!input) return;
        event.preventDefault();
        input.focus();
      } else if (event.key === "1" && plan) {
        setView("board");
      } else if (event.key === "2" && plan) {
        setView("list");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [bindOpen, createOpen, dialogOpen, plan]);

  /* ---------------- 渲染 ---------------- */

  const body = plan && stats ? (
    <>
      <Header
        plan={plan}
        filePath={state.filePath}
        workspaceName={state.workspaceName}
        stats={stats}
        saveState={state.saveState}
        syncStatus={state.syncStatus}
        lastSavedAt={state.lastSavedAt}
        view={view}
        query={query}
        standalone={state.standalone}
        onViewChange={setView}
        onQueryChange={setQuery}
        onRename={(title) => commit([{ op: "plan.update", title }])}
        onNewTask={() => openNewTask()}
        onNewPlan={() => setCreateOpen(true)}
        onRefresh={state.refresh}
        onSeed={state.seedSample}
      />
      {state.error && (
        <Banner
          tone="error"
          text={state.error}
          onClose={state.dismissError}
          action={
            <Button variant="ghost" size="sm" className="h-8 px-2.5 text-[11px]" onClick={state.refresh}>
              <RefreshCwIcon className="size-3" />
              重试
            </Button>
          }
        />
      )}
      {state.conflict && (
        <Banner
          tone="warn"
          text={`检测到${state.conflict.source === "live" ? "实时通道" : "磁盘"}上的新版本，本地与磁盘内容不一致。`}
          action={
            <>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 px-2.5 text-[11px]"
                onClick={() => state.resolveConflict(false)}
              >
                保留我的
              </Button>
              <Button
                size="sm"
                className="h-8 px-2.5 text-[11px]"
                onClick={() => state.resolveConflict(true)}
              >
                载入新版本
              </Button>
            </>
          }
        />
      )}
      <main className="flex min-h-0 flex-1 flex-col">
        {view === "board" ? (
          <KanbanBoard
            plan={plan}
            tasks={tasks}
            query={query}
            onEdit={openEdit}
            onMove={moveTask}
            onToggleDone={toggleDone}
            onAdd={openNewTask}
            onQuickAdd={quickAdd}
            onSeed={state.seedSample}
            onClearQuery={() => setQuery("")}
          />
        ) : (
          <BacklogList
            plan={plan}
            tasks={tasks}
            query={query}
            onEdit={openEdit}
            onMove={moveTask}
            onToggleDone={toggleDone}
            onAdd={openNewTask}
            onClearQuery={() => setQuery("")}
          />
        )}
      </main>
    </>
  ) : !state.connected ? (
    <CenterLoading text="正在连接工作区…" />
  ) : state.waitingDoc ? (
    <CenterLoading text="正在打开计划…" />
  ) : state.error ? (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <div className="grid size-11 place-items-center rounded-card border border-urgent/25 bg-urgent-soft text-urgent">
        <TriangleAlertIcon className="size-5" />
      </div>
      <div className="max-w-sm">
        <p className="text-[15px] font-normal tracking-[-0.01em]">计划档没能打开</p>
        <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{state.error}</p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button variant="outline" size="sm" className="h-8 px-4" onClick={state.dismissError}>
          返回
        </Button>
        <Button size="sm" className="h-8 px-4" onClick={() => setCreateOpen(true)}>
          新建计划
        </Button>
      </div>
    </div>
  ) : (
    <Welcome
      workspaceName={state.workspaceName}
      standalone={state.standalone}
      history={state.history}
      waitingDoc={state.waitingDoc}
      onCreate={() => setCreateOpen(true)}
      onOpenExisting={() => setBindOpen(true)}
      onBind={state.bind}
      onReloadHistory={state.reloadHistory}
    />
  );

  return (
    <TooltipProvider delayDuration={350}>
      <div className="@container flex h-full min-h-0 flex-col bg-background text-foreground">{body}</div>

      <TaskDialog
        open={dialogOpen}
        task={dialogTask}
        defaultStatus={dialogStatus}
        columns={plan?.columns ?? []}
        allTags={allTags}
        onClose={() => setDialogOpen(false)}
        onSave={saveDialog}
        onDelete={deleteTask}
      />
      <CreatePlanDialog open={createOpen} onOpenChange={setCreateOpen} onCreate={state.createPlan} />
      <BindPlanDialog open={bindOpen} onOpenChange={setBindOpen} onBind={state.bind} />
    </TooltipProvider>
  );
};

/* ---------------- 局部小件 ---------------- */

const CenterLoading = ({ text }: { text: string }) => (
  <div className="flex flex-1 items-center justify-center gap-2 text-[11px] tracking-[0.02em] text-muted-foreground">
    <Loader2Icon className="size-3.5 animate-spin" />
    {text}
  </div>
);

const Banner = ({
  tone,
  text,
  action,
  onClose,
}: {
  tone: "error" | "warn";
  text: string;
  action?: ReactNode;
  onClose?: () => void;
}) => (
  <div
    className={
      tone === "error"
        ? "flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-urgent/20 bg-urgent-soft px-3 py-1.5 text-[11px] text-urgent"
        : "flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-muted px-3 py-1.5 text-[11px] text-foreground"
    }
    role="status"
  >
    <span className={tone === "error" ? "mt-1.5 size-1.5 shrink-0 rounded-full bg-urgent" : "mt-1.5 size-1.5 shrink-0 rounded-full bg-col-in_progress"} aria-hidden />
    <span className="min-w-0 flex-1 basis-32 leading-relaxed @min-[420px]:basis-0">
      {text}
    </span>
    {action}
    {onClose && (
      <button
        type="button"
        onClick={onClose}
        className="rounded-full p-0.5 opacity-70 hover:bg-foreground/10 hover:opacity-100"
        aria-label="关闭提示"
      >
        <XIcon className="size-3" />
      </button>
    )}
  </div>
);
