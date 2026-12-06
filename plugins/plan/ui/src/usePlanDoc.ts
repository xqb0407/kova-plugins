/**
 * 计划看板状态机：桥文档 / 本地乐观编辑 / 防抖保存 / WebSocket 推送 / 冲突。
 *
 * 关键语义：
 * - 文档是唯一事实源；本地 ops 先乐观应用，280ms 防抖经宿主桥落盘；
 * - 宿主 600ms 轮询与 MCP 的 WebSocket 都会推同一份内容，按"归一化序列化"
 *   去重，不会因为两路重复推而互相打断；
 * - 面板有未保存改动时，外部推来的新版本进 conflict，不静默覆盖用户输入；
 * - 实时链路只影响"多快看到"，断开时宿主轮询照常工作。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { bridge, type DocListItem } from "./bridge";
import { startLiveLink, type LiveLink, type LiveStatus } from "./live";
import {
  PlanError,
  applyOps as applyPlanOps,
  emptyPlan,
  parsePlanJson,
  serializePlan,
  titleFromPath,
  type ApplyResult,
  type PlanDoc,
  type PlanOp,
} from "./model";

export type SaveState = "saved" | "dirty" | "saving" | "error";

export type Conflict = {
  json: string;
  path: string | null;
  source: "host" | "live";
};

export type PlanDocApi = {
  connected: boolean;
  ready: boolean;
  waitingDoc: boolean;
  standalone: boolean;
  workspaceName: string;
  plan: PlanDoc | null;
  filePath: string | null;
  saveState: SaveState;
  syncStatus: LiveStatus | "standalone";
  lastSavedAt: number | null;
  error: string | null;
  conflict: Conflict | null;
  history: DocListItem[] | null;
  commit: (ops: PlanOp[]) => ApplyResult | null;
  createPlan: (title: string, path: string, description?: string) => void;
  bind: (path: string) => void;
  refresh: () => void;
  resolveConflict: (takeRemote: boolean) => void;
  dismissError: () => void;
  seedSample: () => void;
  reloadHistory: () => void;
};

const SAVE_DEBOUNCE_MS = 280;
const DOC_LOAD_FALLBACK_MS = 2500;

function docKey(doc: PlanDoc): string {
  return serializePlan(doc);
}

/** 面板打开时给空档兜底标题 */
function fallbackTitle(path: string | null): string {
  return path ? titleFromPath(path) : "未命名计划";
}

export function usePlanDoc(): PlanDocApi {
  const [connected, setConnected] = useState(false);
  const [waitingDoc, setWaitingDoc] = useState(false);
  const [workspaceName, setWorkspaceName] = useState("");
  const [plan, setPlan] = useState<PlanDoc | null>(null);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [syncStatus, setSyncStatus] = useState<LiveStatus | "standalone">(
    bridge.standalone ? "standalone" : "host",
  );
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [history, setHistory] = useState<DocListItem[] | null>(null);

  const planRef = useRef<PlanDoc | null>(null);
  const fileRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const lastSyncedRef = useRef("");
  const lastSentRef = useRef("");
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef(false);
  const afterSaveRef = useRef<(() => void) | null>(null);
  const conflictRef = useRef<Conflict | null>(null);
  const liveRef = useRef<LiveLink | null>(null);
  const saveNowRef = useRef<() => void>(() => {});
  const parseRetryRef = useRef(0);
  const parseRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setPlanAndRefs = useCallback((doc: PlanDoc | null) => {
    planRef.current = doc;
    setPlan(doc);
  }, []);

  const setFilePathAndRef = useCallback((path: string | null) => {
    fileRef.current = path;
    setFilePath(path);
  }, []);

  const clearConflict = useCallback(() => {
    conflictRef.current = null;
    setConflict(null);
  }, []);

  const setConflictBoth = useCallback((next: Conflict | null) => {
    conflictRef.current = next;
    setConflict(next);
  }, []);

  /** 把解析后的文档变成"盘上已同步"状态（不触发保存） */
  const adoptDoc = useCallback(
    (doc: PlanDoc, path: string | null) => {
      const key = docKey(doc);
      setPlanAndRefs(doc);
      if (path) setFilePathAndRef(path);
      dirtyRef.current = false;
      lastSyncedRef.current = key;
      lastSentRef.current = key;
      savingRef.current = false;
      setSaveState("saved");
      setError(null);
      clearConflict();
    },
    [clearConflict, setFilePathAndRef, setPlanAndRefs],
  );

  /** 外部内容进入：脏状态转冲突，否则直接采用 */
  const receiveExternal = useCallback(
    (json: string, path: string | null, source: "host" | "live", force = false) => {
      const targetPath = path ?? fileRef.current;
      let doc: PlanDoc;
      try {
        doc = parsePlanJson(json, fallbackTitle(targetPath));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setError(`${targetPath ?? "计划档"} 无法解析：${message}`);
        setWaitingDoc(false);
        // 宿主写盘不是原子 rename，可能读到"截断中"的半截 JSON；
        // 短暂重拉当前文档（最多 2 次），完整内容落盘后自动恢复。
        if (!bridge.standalone && parseRetryRef.current < 2) {
          parseRetryRef.current += 1;
          if (parseRetryTimerRef.current) clearTimeout(parseRetryTimerRef.current);
          parseRetryTimerRef.current = setTimeout(() => {
            parseRetryTimerRef.current = null;
            bridge.requestDoc();
          }, 350);
        }
        return;
      }
      parseRetryRef.current = 0;
      if (parseRetryTimerRef.current) {
        clearTimeout(parseRetryTimerRef.current);
        parseRetryTimerRef.current = null;
      }
      const key = docKey(doc);
      if (planRef.current && key === docKey(planRef.current)) {
        if (path) setFilePathAndRef(path);
        if (!dirtyRef.current) {
          lastSyncedRef.current = key;
          clearConflict();
        }
        return;
      }
      if (dirtyRef.current && !force) {
        // 冲突期间不要继续自动落盘：否则宿主的防抖保存会把外部版本直接覆盖，
        // 冲突提示形同虚设。等用户明确选择后再写。
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        setConflictBoth({ json, path: targetPath, source });
        setWaitingDoc(false);
        return;
      }
      adoptDoc(doc, path);
      setWaitingDoc(false);
      setSyncStatus((current) => (source === "live" ? "live" : current));
    },
    [adoptDoc, clearConflict, setConflictBoth, setFilePathAndRef],
  );

  const receiveExternalRef = useRef(receiveExternal);
  receiveExternalRef.current = receiveExternal;

  /* ---------------- 保存 ---------------- */

  const saveNow = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const doc = planRef.current;
    if (!doc) return;
    if (conflictRef.current) {
      setSaveState("dirty");
      return;
    }
    if (!fileRef.current && !bridge.standalone) {
      setSaveState("dirty");
      return;
    }
    const json = docKey(doc);
    if (json === lastSyncedRef.current) {
      dirtyRef.current = false;
      savingRef.current = false;
      setSaveState("saved");
      const action = afterSaveRef.current;
      afterSaveRef.current = null;
      action?.();
      return;
    }
    lastSentRef.current = json;
    savingRef.current = true;
    setSaveState("saving");
    bridge.change(json);
  }, []);
  saveNowRef.current = saveNow;

  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      saveNowRef.current();
    }, SAVE_DEBOUNCE_MS);
  }, []);

  const commit = useCallback(
    (ops: PlanOp[]): ApplyResult | null => {
      const current = planRef.current;
      if (!current) return null;
      try {
        const result = applyPlanOps(current, ops);
        setPlanAndRefs(result.doc);
        dirtyRef.current = true;
        setSaveState("dirty");
        if (!conflictRef.current) scheduleSave();
        return result;
      } catch (err) {
        const message = err instanceof PlanError ? err.message : err instanceof Error ? err.message : String(err);
        bridge.notify(message, "error");
        return null;
      }
    },
    [scheduleSave, setPlanAndRefs],
  );

  /* ---------------- 宿主桥 ---------------- */

  useEffect(() => {
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    bridge.attach({
      onHandshake: (theme, context) => {
        document.documentElement.dataset.theme = theme;
        setConnected(true);
        setWorkspaceName(context.workspaceName);
        if (context.fileRelPath) {
          setWaitingDoc(true);
          bridge.requestDoc();
          fallbackTimer = setTimeout(() => setWaitingDoc(false), DOC_LOAD_FALLBACK_MS);
        } else {
          setWaitingDoc(false);
        }
        void bridge.listDocs().then((items) => {
          if (items) setHistory(items);
        });
        if (bridge.standalone) setSyncStatus("standalone");
      },
      onDocOpen: (rev, json, external, path) => {
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        if (external) liveRef.current?.poke();
        receiveExternalRef.current(json, path, "host");
        if (path) setFilePathAndRef(path);
        if (!planRef.current) setSaveState("saved");
      },
      onSaved: () => {
        const current = planRef.current;
        if (!current) return;
        const key = docKey(current);
        if (key === lastSentRef.current) {
          lastSyncedRef.current = key;
          dirtyRef.current = false;
          savingRef.current = false;
          setSaveState("saved");
          setLastSavedAt(Date.now());
          const action = afterSaveRef.current;
          afterSaveRef.current = null;
          action?.();
        }
      },
      onDocError: (text) => {
        setError(text);
        setWaitingDoc(false);
        savingRef.current = false;
        afterSaveRef.current = null;
        setSaveState((current) => (current === "saving" ? "error" : current));
        if (/尚未绑定文档/.test(text)) setError(null);
      },
      onTheme: (theme) => {
        document.documentElement.dataset.theme = theme;
      },
    });
    return () => {
      if (fallbackTimer) clearTimeout(fallbackTimer);
    };
  }, [setFilePathAndRef]);

  /* ---------------- WebSocket 实时链路 ---------------- */

  useEffect(() => {
    if (!connected || bridge.standalone || !filePath) {
      setSyncStatus(bridge.standalone ? "standalone" : "host");
      return;
    }
    const link = startLiveLink({
      path: filePath,
      requestAsset: (path) => bridge.requestAsset(path),
      onSnapshot: (json) => receiveExternalRef.current(json, filePath, "live"),
      onStatus: (status) => setSyncStatus(status),
    });
    liveRef.current = link;
    return () => {
      link.stop();
      if (liveRef.current === link) liveRef.current = null;
    };
  }, [connected, filePath]);

  /* ---------------- 卸载/隐藏时 flush ---------------- */

  useEffect(() => {
    const flush = () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (dirtyRef.current) saveNowRef.current();
    };
    const onVisibility = () => {
      if (document.hidden) flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      if (parseRetryTimerRef.current) clearTimeout(parseRetryTimerRef.current);
      flush();
    };
  }, []);

  /* ---------------- 对外动作 ---------------- */

  const createPlan = useCallback((title: string, path: string, description = "") => {
    if (conflictRef.current) {
      setError("请先处理当前冲突（保留我的 / 载入新版本），再新建计划");
      return;
    }
    const cleanTitle = title.trim() || "未命名计划";
    const cleanPath = path.trim().toLowerCase().endsWith(".plan.json")
      ? path.trim()
      : `${path.trim() || "plan.plan.json"}.plan.json`;
    const doc = emptyPlan(cleanTitle);
    doc.description = description;
    const json = docKey(doc);
    if (bridge.standalone) {
      bridge.create(cleanPath, json);
      return;
    }
    setWaitingDoc(true);
    const action = () => bridge.create(cleanPath, json);
    // 宿主 doc.create 不会先 flush 当前未保存内容：先等本轮 doc.change 落盘，
    // 否则旧档内容可能被写到新档（宿主 800ms 防抖 + 切绑的经典竞态）。
    if (dirtyRef.current || savingRef.current) {
      afterSaveRef.current = action;
      saveNowRef.current();
    } else {
      action();
    }
  }, []);

  const bind = useCallback((path: string) => {
    if (conflictRef.current) {
      setError("请先处理当前冲突（保留我的 / 载入新版本），再切换计划档");
      return;
    }
    if (bridge.standalone) {
      bridge.bindDoc(path);
      return;
    }
    setWaitingDoc(true);
    const action = () => bridge.bindDoc(path);
    if (dirtyRef.current || savingRef.current) {
      afterSaveRef.current = action;
      saveNowRef.current();
    } else {
      action();
    }
  }, []);

  const refresh = useCallback(() => {
    bridge.requestDoc();
    liveRef.current?.poke();
  }, []);

  const resolveConflict = useCallback(
    (takeRemote: boolean) => {
      const current = conflictRef.current;
      if (!current) return;
      if (takeRemote) {
        receiveExternalRef.current(current.json, current.path, current.source, true);
        return;
      }
      clearConflict();
      dirtyRef.current = true;
      setSaveState("dirty");
      saveNowRef.current();
    },
    [clearConflict],
  );

  const seedSample = useCallback(() => {
    const sample: PlanOp[] = [
      {
        op: "task.add",
        title: "梳理目标与边界",
        description: "把目标、约束、不做什么写清楚，避免拆出来的任务互相打架。",
        status: "done",
        priority: "medium",
        tags: ["规划"],
        checklist: [
          { text: "目标一句话", done: true },
          { text: "列出不做的事", done: true },
        ],
      },
      {
        op: "task.add",
        title: "拆解可交付的任务",
        description: "每个任务控制在半天到两天，标题动词开头，写清验收标准。",
        status: "in_progress",
        priority: "high",
        assignee: "agent",
        tags: ["规划", "拆解"],
        checklist: [
          { text: "每个任务有验收清单", done: true },
          { text: "确认依赖顺序", done: false },
        ],
      },
      {
        op: "task.add",
        title: "和 agent 对齐执行顺序",
        description: "把看板交给 agent，让它按 backlog → in_progress → review → done 推进。",
        status: "todo",
        priority: "medium",
        tags: ["协作"],
      },
      {
        op: "task.add",
        title: "评审第一批产出",
        description: "在「待验收」列集中检查，确认后再拖到已完成。",
        status: "review",
        priority: "urgent",
        assignee: "我",
        tags: ["验收"],
      },
      {
        op: "task.add",
        title: "准备一个想做但还没排期的想法",
        description: "backlog 不是垃圾桶：写清价值与触发条件，再决定是否进入待办。",
        status: "backlog",
        priority: "low",
        tags: ["想法"],
      },
    ];
    commit(sample);
  }, [commit]);

  const reloadHistory = useCallback(() => {
    void bridge.listDocs().then((items) => {
      if (items) setHistory(items);
    });
  }, []);

  const ready = connected && !waitingDoc;

  return {
    connected,
    ready,
    waitingDoc,
    standalone: bridge.standalone,
    workspaceName,
    plan,
    filePath,
    saveState,
    syncStatus,
    lastSavedAt,
    error,
    conflict,
    history,
    commit,
    createPlan,
    bind,
    refresh,
    resolveConflict,
    dismissError: () => setError(null),
    seedSample,
    reloadHistory,
  };
}
