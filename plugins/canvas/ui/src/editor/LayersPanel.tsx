/**
 * 图层树内容（右侧单轨卡的「图层」标签页，外壳见 App 的 rail）：按 z 序倒序列出
 * 全部元素（顶层在前）。单击选中（⌘/Ctrl 追加多选）、双击飞到视口（fitBox）、
 * 行内 ↑↓ 调 z 序、顶部搜索过滤。
 *
 * 布局克制：行高固定 32px，操作按钮绝对定位悬浮（不参与布局）——hover 不改变行高
 * 或文字宽度，杜绝上下抖动/横向 reflow。滚动与滚轮守卫由外壳卡的 sc-ui-panel 承担。
 */
import { useMemo, useState, type FC } from "react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChartColumnIcon,
  CircleIcon,
  CodeXmlIcon,
  DiamondIcon,
  GlobeIcon,
  HexagonIcon,
  ImagePlusIcon,
  LockIcon,
  PenIcon,
  PentagonIcon,
  SearchIcon,
  SquareIcon,
  StarIcon,
  TableIcon,
  TriangleIcon,
  WorkflowIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CANVAS_ROOT, type El } from "../doc";
import { boxOf } from "../geometry";
import type { CanvasStore } from "../state";
import type { ZoomApi } from "../CanvasStage";

/** 形状名 → 中文（右键菜单同族文案） */
const SHAPE_LABEL: Record<string, string> = {
  rect: "矩形",
  ellipse: "椭圆",
  diamond: "菱形",
  triangle: "三角",
  trapezoid: "梯形",
  pentagon: "五边形",
  hexagon: "六边形",
  star: "星形",
  line: "直线",
  arrow: "箭头",
  "double-arrow": "双箭头",
};

function iconOf(el: El) {
  switch (el.kind) {
    case "text":
      return null; // 文本用首字预览当图标位
    case "shape": {
      const map: Record<string, typeof SquareIcon> = {
        rect: SquareIcon,
        ellipse: CircleIcon,
        diamond: DiamondIcon,
        triangle: TriangleIcon,
        trapezoid: PentagonIcon,
        pentagon: PentagonIcon,
        hexagon: HexagonIcon,
        star: StarIcon,
        line: SquareIcon,
        arrow: SquareIcon,
        "double-arrow": SquareIcon,
      };
      return map[el.shape] ?? SquareIcon;
    }
    case "image":
      return ImagePlusIcon;
    case "mermaid":
      return WorkflowIcon;
    case "draw":
      return PenIcon;
    case "embed":
      return GlobeIcon;
    case "svg":
      return CodeXmlIcon;
    case "table":
      return TableIcon;
    case "chart":
      return ChartColumnIcon;
    default:
      return SquareIcon;
  }
}

/** 行标签：类型名 + 内容摘要 */
function labelOf(el: El): string {
  switch (el.kind) {
    case "text":
      return el.runs.map((r) => (typeof r === "string" ? r : r.text)).join("") || "文本";
    case "shape":
      return el.label ? `连线 · ${el.label}` : (SHAPE_LABEL[el.shape] ?? "形状");
    case "image":
      return `图片 · ${el.src.split("/").pop() ?? ""}`;
    case "mermaid":
      return "Mermaid 图";
    case "draw":
      return `钢笔笔迹 · ${el.points.length} 点`;
    case "embed":
      return `网页 · ${(() => {
        try {
          return new URL(el.url).hostname;
        } catch {
          return el.url;
        }
      })()}`;
    case "svg":
      return "SVG 矢量";
    case "table":
      return `表格 ${el.rows.length}×${el.rows[0]?.length ?? 0}`;
    case "chart":
      return `图表 · ${el.chart}`;
    default:
      return "元素";
  }
}

export const LayersTree: FC<{
  store: CanvasStore;
  zoomApi: { current: ZoomApi | null };
}> = ({ store, zoomApi }) => {
  const { doc, sel, setSel } = store;
  const [query, setQuery] = useState("");

  // 组徽标：groupId → 首元素 id（一次扫表，避免每行 find 的 O(n²)）
  const groupFirstIds = useMemo(() => {
    const map = new Map<string, string>();
    for (const o of doc.objects) if (o.groupId && !map.has(o.groupId)) map.set(o.groupId, o.id);
    return map;
  }, [doc.objects]);

  // z 顶层在前 = 数组倒序；搜索按行标签过滤
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = doc.objects.map((el) => ({ el, label: labelOf(el) }));
    const filtered = q ? list.filter((r) => r.label.toLowerCase().includes(q)) : list;
    return filtered.reverse();
  }, [doc.objects, query]);

  const onRowClick = (el: El, additive: boolean) => {
    if (!additive) {
      setSel({ containerId: CANVAS_ROOT, elIds: [el.id] });
      return;
    }
    const base = sel?.containerId === CANVAS_ROOT ? (sel?.elIds ?? []) : [];
    const next = base.includes(el.id) ? base.filter((id) => id !== el.id) : [...base, el.id];
    setSel(next.length > 0 ? { containerId: CANVAS_ROOT, elIds: next } : null);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 搜索 */}
      <div className="relative shrink-0 px-2.5 pt-1 pb-2">
        <SearchIcon className="text-muted-foreground/70 pointer-events-none absolute left-4.5 top-1/2 size-3.5 -translate-y-1/2" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索元素…"
          className="h-7 rounded-lg border-transparent bg-secondary/70 pl-7 text-xs shadow-none focus-visible:border-foreground/20"
        />
      </div>

      {/* 行列表：固定行高，操作按钮绝对定位（hover 零布局位移） */}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {rows.length === 0 ? (
          <p className="text-muted-foreground/70 px-3 py-8 text-center text-[11px] leading-relaxed">
            {doc.objects.length === 0 ? "画布还是空的" : "没有匹配的元素"}
          </p>
        ) : (
          rows.map(({ el, label }) => {
            const Icon = iconOf(el);
            const selected = sel?.containerId === CANVAS_ROOT && sel.elIds.includes(el.id);
            return (
              <div
                key={el.id}
                className={[
                  "group relative flex h-8 cursor-default items-center gap-2 rounded-lg px-2 pr-12",
                  selected ? "bg-secondary" : "hover:bg-accent",
                ].join(" ")}
                title="双击定位到视口"
                onClick={(e) => onRowClick(el, e.metaKey || e.ctrlKey)}
                onDoubleClick={() => zoomApi.current?.fitBox(boxOf(el), { maxScale: 1 })}
              >
                {Icon ? (
                  <Icon className="text-muted-foreground size-3.5 shrink-0" />
                ) : (
                  <span className="text-muted-foreground flex size-3.5 shrink-0 items-center justify-center text-[10px] font-semibold">
                    {label.slice(0, 1)}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate">{label}</span>
                {el.groupId && groupFirstIds.get(el.groupId) === el.id && (
                  <span className="text-muted-foreground/60 shrink-0 text-[9px]">组</span>
                )}
                {el.locked && <LockIcon className="text-muted-foreground/60 size-3 shrink-0" />}
                {/* z 序步进：绝对定位悬浮，不参与布局（避免 hover 抖动） */}
                <span className="pointer-events-none absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 rounded-md bg-secondary p-0.5 opacity-0 shadow-sm transition-opacity group-hover:pointer-events-auto group-hover:opacity-100">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="size-5"
                    aria-label="上移一层"
                    onClick={(e) => {
                      e.stopPropagation();
                      store.reorderZ(el.id, "up");
                    }}
                  >
                    <ArrowUpIcon className="size-3" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="size-5"
                    aria-label="下移一层"
                    onClick={(e) => {
                      e.stopPropagation();
                      store.reorderZ(el.id, "down");
                    }}
                  >
                    <ArrowDownIcon className="size-3" />
                  </Button>
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
