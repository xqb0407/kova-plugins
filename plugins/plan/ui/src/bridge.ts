/**
 * 宿主桥客户端（协议 kova-ui-plugin/1，宿主权威定义：
 * apps/desktop/lib/plugins/ui-plugin-bridge.ts）。
 *
 * 面板在三处运行：
 * - 宿主 blob iframe：postMessage 握手/文档读写/资产读取；
 * - vite dev 直开浏览器：本桥合成握手，文档落 localStorage，样式与交互照常调试；
 * - 生产构建后直接双击 HTML：同 standalone。
 *
 * 注意 iframe 是不透明源：localStorage 会抛异常（已 try/catch），不能读相对资源。
 */
import { PLAN_SUFFIX, emptyPlan, serializePlan } from "./model";

const PROTOCOL = "kova-ui-plugin/1";

export type DocListItem = {
  path: string;
  name: string;
  kind: "board" | "deck" | "ui" | "design" | "sheet" | "doc";
  mtime: number;
  frames: number;
  objects: number;
  preview: { x: number; y: number; w: number; h: number; bg: string }[];
  corrupt?: boolean;
};

export type HostContext = {
  workspaceName: string;
  fileRelPath: string | null;
};

type HostHandlers = {
  onHandshake: (theme: "light" | "dark", ctx: HostContext) => void;
  onDocOpen: (rev: number, json: string, external: boolean, path: string | null) => void;
  onSaved: (rev: number) => void;
  onDocError: (text: string) => void;
  onTheme: (theme: "light" | "dark") => void;
};

class Bridge {
  private handlers: HostHandlers | null = null;
  private assetWaiters = new Map<string, (b64: string | null) => void>();
  private listWaiters = new Map<string, (items: DocListItem[] | null) => void>();
  private themeListeners = new Set<(t: "light" | "dark") => void>();
  private theme: "light" | "dark" = "light";
  private localRev = 0;
  readonly standalone = typeof window !== "undefined" && window.parent === window;

  attach(handlers: HostHandlers): void {
    this.handlers = handlers;
    window.addEventListener("message", this.onMessage);
    if (!this.standalone) {
      this.post({ kind: "ui.ready" });
      return;
    }
    this.theme =
      window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    document.documentElement.dataset.theme = this.theme;
    setTimeout(() => {
      handlers.onHandshake(this.theme, { workspaceName: "", fileRelPath: null });
      handlers.onDocOpen(++this.localRev, this.loadLocal(), true, this.localPath());
    }, 0);
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    mq?.addEventListener?.("change", (e) => this.emitTheme(e.matches ? "dark" : "light"));
  }

  /** 宿主握手是否已到（standalone 视为已连接） */
  get connected(): boolean {
    return this.handlers !== null;
  }

  getTheme(): "light" | "dark" {
    return this.theme;
  }

  onTheme(cb: (t: "light" | "dark") => void): () => void {
    this.themeListeners.add(cb);
    return () => this.themeListeners.delete(cb);
  }

  private emitTheme(theme: "light" | "dark"): void {
    this.theme = theme;
    document.documentElement.dataset.theme = theme;
    for (const listener of this.themeListeners) listener(theme);
  }

  private post(msg: Record<string, unknown>): void {
    if (this.standalone) return;
    window.parent.postMessage({ v: PROTOCOL, dir: "ui", ...msg }, "*");
  }

  private onMessage = (ev: MessageEvent): void => {
    const data = ev.data;
    if (!data || typeof data !== "object" || data.v !== PROTOCOL || data.dir !== "host") return;
    const handlers = this.handlers;
    if (!handlers) return;
    switch (data.kind) {
      case "handshake":
        this.theme = data.theme === "dark" ? "dark" : "light";
        document.documentElement.dataset.theme = this.theme;
        handlers.onHandshake(this.theme, {
          workspaceName: String(data.context?.workspaceName ?? ""),
          fileRelPath: typeof data.context?.fileRelPath === "string" ? data.context.fileRelPath : null,
        });
        break;
      case "doc.open":
        handlers.onDocOpen(
          Number(data.rev) || 0,
          String(data.json ?? ""),
          data.external === true,
          typeof data.path === "string" ? data.path : null,
        );
        break;
      case "doc.saved":
        handlers.onSaved(Number(data.rev) || 0);
        break;
      case "doc.error":
        handlers.onDocError(String(data.errorText ?? "未知错误"));
        break;
      case "theme.update":
        this.emitTheme(data.theme === "dark" ? "dark" : "light");
        break;
      case "view.focus":
      case "view.hidden":
        break;
      case "asset.reply": {
        const waiter = this.assetWaiters.get(String(data.reqId));
        if (waiter) {
          this.assetWaiters.delete(String(data.reqId));
          waiter(typeof data.base64 === "string" ? data.base64 : null);
        }
        break;
      }
      case "doc.list.reply": {
        const waiter = this.listWaiters.get(String(data.reqId));
        if (waiter) {
          this.listWaiters.delete(String(data.reqId));
          waiter(Array.isArray(data.items) ? (data.items as DocListItem[]) : []);
        }
        break;
      }
      default:
        break;
    }
  };

  /* ---------------- 文档 ---------------- */

  requestDoc(): void {
    this.post({ kind: "doc.request" });
  }

  change(json: string): void {
    if (!this.standalone) {
      this.post({ kind: "doc.change", json });
      return;
    }
    try {
      const path = this.localPath();
      localStorage.setItem("plan-local-doc", json);
      localStorage.setItem("plan-local-path", path || "plan.plan.json");
      if (path) localStorage.setItem(`plan-local-doc:${path}`, json);
    } catch {}
    this.handlers?.onSaved(++this.localRev);
  }

  create(path: string, json: string): void {
    if (!this.standalone) {
      this.post({ kind: "doc.create", path, json });
      return;
    }
    try {
      localStorage.setItem("plan-local-doc", json);
      localStorage.setItem("plan-local-path", path);
      localStorage.setItem(`plan-local-doc:${path}`, json);
    } catch {}
    this.handlers?.onDocOpen(++this.localRev, json, true, path);
    this.handlers?.onSaved(this.localRev);
  }

  bindDoc(path: string): void {
    if (!this.standalone) {
      this.post({ kind: "doc.bind", path });
      return;
    }
    const json = this.loadLocal(path);
    this.handlers?.onDocOpen(++this.localRev, json, true, path);
  }

  /* ---------------- 资产 / 列表 ---------------- */

  requestAsset(path: string): Promise<string | null> {
    if (this.standalone) return Promise.resolve(null);
    const reqId = `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    return new Promise((resolve) => {
      this.assetWaiters.set(reqId, resolve);
      setTimeout(() => {
        if (this.assetWaiters.delete(reqId)) resolve(null);
      }, 12_000);
      this.post({ kind: "asset.request", reqId, path });
    });
  }

  listDocs(): Promise<DocListItem[] | null> {
    if (this.standalone) return Promise.resolve(null);
    const reqId = `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    return new Promise((resolve) => {
      this.listWaiters.set(reqId, resolve);
      setTimeout(() => {
        if (this.listWaiters.delete(reqId)) resolve(null);
      }, 8_000);
      this.post({ kind: "doc.list", reqId });
    });
  }

  /* ---------------- 会话/提示 ---------------- */

  prefill(text: string): void {
    this.post({ kind: "agent.prefill", text });
  }

  notify(text: string, level: "info" | "error" = "info"): void {
    if (this.standalone) {
      // eslint-disable-next-line no-console
      console.log(`[plan:${level}]`, text);
      return;
    }
    this.post({ kind: "ui.notify", text, level });
  }

  /* ---------------- standalone 本地档 ---------------- */

  private localPath(): string | null {
    try {
      return localStorage.getItem("plan-local-path");
    } catch {
      return null;
    }
  }

  private loadLocal(path = this.localPath()): string {
    try {
      const key = path && path !== "plan.plan.json" ? `plan-local-doc:${path}` : "plan-local-doc";
      const stored = localStorage.getItem(key) ?? localStorage.getItem("plan-local-doc");
      if (stored) return stored;
    } catch {}
    const doc = emptyPlan("我的计划");
    doc.description = "这是独立模式下的本地示例档；接入宿主后会读写工作区的 *.plan.json。";
    return serializePlan(doc);
  }
}

export const bridge = new Bridge();

/** 文件名 → 默认新档路径（保留中文，去掉路径分隔符/Windows 非法字符） */
export function pathForTitle(title: string): string {
  const clean = title
    .trim()
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return `${clean || "plan"}${PLAN_SUFFIX}`;
}
