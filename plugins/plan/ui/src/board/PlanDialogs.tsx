import { useEffect, useMemo, useState } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import { pathForTitle } from "../bridge";
import { PLAN_SUFFIX } from "../model";

type CreateProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (title: string, path: string, description: string) => void;
};

export function CreatePlanDialog({ open, onOpenChange, onCreate }: CreateProps) {
  const [title, setTitle] = useState("");
  const [path, setPath] = useState("");
  const [pathTouched, setPathTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setPath("");
    setPathTouched(false);
    setDescription("");
    setError(null);
  }, [open]);

  const previewPath = useMemo(() => {
    if (pathTouched && path.trim()) return path.trim();
    return pathForTitle(title || "我的计划");
  }, [path, pathTouched, title]);

  const submit = () => {
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError("给计划起个名字");
      return;
    }
    const cleanPath = (pathTouched ? path.trim() : previewPath).replace(/^\/+/, "");
    if (!cleanPath.toLowerCase().endsWith(PLAN_SUFFIX)) {
      setError(`文件名必须以 ${PLAN_SUFFIX} 结尾`);
      return;
    }
    onOpenChange(false);
    onCreate(cleanTitle, cleanPath, description.trim());
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="grid w-[calc(100%-1.5rem)] max-w-[480px] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden rounded-overlay p-0">
        <DialogHeader className="px-5 pt-5 pr-10 pb-4">
          <DialogTitle className="text-[16px] font-normal tracking-[-0.02em]">新建计划</DialogTitle>
          <DialogDescription className="text-[11px] leading-relaxed">新建一个 {PLAN_SUFFIX} 档并绑定到当前面板。</DialogDescription>
        </DialogHeader>
        <div className="relative min-h-0 overflow-hidden">
          <div
            id="create-plan-scroll"
            className="persistent-scroll h-full min-h-0 space-y-4 overflow-y-auto px-5 py-4 pr-3"
          >
          <div className="space-y-1.5">
            <Label htmlFor="new-plan-title" className="text-[11px]">计划名称</Label>
            <Input
              id="new-plan-title"
              value={title}
              autoFocus
              maxLength={120}
              onChange={(event) => {
                setTitle(event.target.value);
                if (!pathTouched) setPath(pathForTitle(event.target.value || "我的计划"));
                if (error) setError(null);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  submit();
                }
              }}
              placeholder="例如：Q4 增长计划"
              className="h-9"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-plan-path" className="text-[11px]">文件路径</Label>
            <Input
              id="new-plan-path"
              value={pathTouched ? path : previewPath}
              onChange={(event) => {
                setPathTouched(true);
                setPath(event.target.value);
                if (error) setError(null);
              }}
              placeholder={`plan${PLAN_SUFFIX}`}
              className="h-9 font-mono text-[11px]"
            />
            <p className="font-mono-ui text-[11px] leading-relaxed text-muted-foreground">相对工作区；可写子目录如 docs/q4{PLAN_SUFFIX}</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-plan-desc" className="text-[11px]">目标 / 背景（可选）</Label>
            <Textarea
              id="new-plan-desc"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="这张计划要解决什么问题？成功后是什么样？"
              className="min-h-16"
            />
          </div>
          {error && <p className="text-[11px] text-destructive">{error}</p>}
          </div>
          <Scrollbar
            targetId="create-plan-scroll"
            orientation="vertical"
            label="新建计划内容滚动"
            className="absolute inset-y-0 right-0"
          />
        </div>
        <DialogFooter className="flex-wrap border-t border-border/50 px-5 py-3">
          <Button variant="ghost" size="sm" className="h-8" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button size="sm" className="h-9 px-4" onClick={submit}>
            创建计划
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type BindProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onBind: (path: string) => void;
};

export function BindPlanDialog({ open, onOpenChange, onBind }: BindProps) {
  const [path, setPath] = useState("");

  useEffect(() => {
    if (open) setPath("");
  }, [open]);

  const submit = () => {
    if (!path.trim()) return;
    onOpenChange(false);
    onBind(path.trim());
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="grid w-[calc(100%-1.5rem)] max-w-[440px] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden rounded-overlay p-0">
        <DialogHeader className="px-5 pt-5 pr-10 pb-4">
          <DialogTitle className="text-[16px] font-normal tracking-[-0.02em]">打开已有计划</DialogTitle>
          <DialogDescription className="text-[11px] leading-relaxed">输入工作区相对路径（也可以粘贴绝对路径，宿主会校验信任根）。</DialogDescription>
        </DialogHeader>
        <div className="relative min-h-0 overflow-hidden">
          <div
            id="bind-plan-scroll"
            className="persistent-scroll h-full min-h-0 space-y-4 overflow-y-auto px-5 py-4 pr-3"
          >
          <Input
            value={path}
            autoFocus
            onChange={(event) => setPath(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                submit();
              }
            }}
            placeholder={`docs/q4${PLAN_SUFFIX}`}
            className="h-9 font-mono text-[11px]"
          />
          </div>
          <Scrollbar
            targetId="bind-plan-scroll"
            orientation="vertical"
            label="打开计划内容滚动"
            className="absolute inset-y-0 right-0"
          />
        </div>
        <DialogFooter className="flex-wrap border-t border-border/50 px-5 py-3">
          <Button variant="ghost" size="sm" className="h-8" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button size="sm" className="h-9 px-4" disabled={!path.trim()} onClick={submit}>
            打开
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
