import { useLayoutEffect, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type BoardNavigationColumn = {
  id: string;
  title: string;
  count: number;
};

type Props = {
  targetId: string;
  columns: BoardNavigationColumn[];
};

type NavigationState = {
  scrollLeft: number;
  clientWidth: number;
  scrollWidth: number;
  activeIndex: number;
};

const EMPTY_STATE: NavigationState = {
  scrollLeft: 0,
  clientWidth: 0,
  scrollWidth: 0,
  activeIndex: 0,
};

function scrollBehavior(): ScrollBehavior {
  return typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? "auto"
    : "smooth";
}

function findBoardColumn(target: HTMLElement, id: string) {
  return (
    Array.from(target.querySelectorAll<HTMLElement>("[data-board-column]")).find(
      (element) => element.dataset.boardColumn === id,
    ) ?? null
  );
}

export function BoardNavigation({ targetId, columns }: Props) {
  const [state, setState] = useState<NavigationState>(EMPTY_STATE);
  const scrollMax = Math.max(0, state.scrollWidth - state.clientWidth);
  const hasOverflow = scrollMax > 1;

  useLayoutEffect(() => {
    const target = document.getElementById(targetId);
    if (!target) {
      setState(EMPTY_STATE);
      return;
    }

    const update = () => {
      const max = Math.max(0, target.scrollWidth - target.clientWidth);
      const targetRect = target.getBoundingClientRect();
      let activeIndex = 0;
      let closestDistance = Number.POSITIVE_INFINITY;

      columns.forEach((column, index) => {
        const element = findBoardColumn(target, column.id);
        if (!element) return;
        const distance = Math.abs(element.getBoundingClientRect().left - targetRect.left);
        if (distance < closestDistance) {
          closestDistance = distance;
          activeIndex = index;
        }
      });

      if (target.scrollLeft <= 1) activeIndex = 0;
      if (max > 1 && target.scrollLeft >= max - 1) activeIndex = Math.max(0, columns.length - 1);

      setState((current) =>
        current.scrollLeft === target.scrollLeft &&
        current.clientWidth === target.clientWidth &&
        current.scrollWidth === target.scrollWidth &&
        current.activeIndex === activeIndex
          ? current
          : {
              scrollLeft: target.scrollLeft,
              clientWidth: target.clientWidth,
              scrollWidth: target.scrollWidth,
              activeIndex,
            },
      );
    };

    update();
    target.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(target);
    columns.forEach((column) => {
      const element = findBoardColumn(target, column.id);
      if (element) observer?.observe(element);
    });

    return () => {
      target.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [columns, targetId]);

  const scrollByViewport = (direction: -1 | 1) => {
    const target = document.getElementById(targetId);
    if (!target) return;
    target.scrollBy({
      left: direction * target.clientWidth * 0.85,
      behavior: scrollBehavior(),
    });
  };

  const scrollToColumn = (index: number) => {
    const target = document.getElementById(targetId);
    if (!target) return;
    const element = findBoardColumn(target, columns[index]?.id ?? "");
    if (!element) return;
    const left =
      target.scrollLeft +
      element.getBoundingClientRect().left -
      target.getBoundingClientRect().left -
      target.clientLeft;
    target.scrollTo({ left, behavior: scrollBehavior() });
  };

  if (!hasOverflow) return null;

  return (
    <nav aria-label="看板列导航" className="flex min-w-0 shrink-0 items-center px-3 pt-1 pb-2">
      <div className="flex min-w-0 items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-7 text-muted-foreground"
          onClick={() => scrollByViewport(-1)}
          disabled={state.scrollLeft <= 1}
          aria-label="向左滚动看板"
        >
          <ChevronLeftIcon className="size-3.5" />
        </Button>

        <div className="flex min-w-0 flex-1 items-center gap-1" role="group" aria-label="看板列缩略图">
          {columns.map((column, index) => {
            const active = index === state.activeIndex;
            return (
              <button
                key={column.id}
                type="button"
                onClick={() => scrollToColumn(index)}
                className="group flex h-6 min-w-0 flex-1 basis-0 items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                aria-label={`跳转到${column.title}列（${column.count}项任务）`}
                aria-current={active ? "true" : undefined}
                title={`${column.title} · ${column.count} 项任务`}
              >
                <span
                  aria-hidden
                  className={cn(
                    "h-2 w-full rounded-full transition-colors",
                    active ? "bg-ink/60" : "bg-foreground/15 group-hover:bg-foreground/30",
                  )}
                />
              </button>
            );
          })}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-7 text-muted-foreground"
          onClick={() => scrollByViewport(1)}
          disabled={state.scrollLeft >= scrollMax - 1}
          aria-label="向右滚动看板"
        >
          <ChevronRightIcon className="size-3.5" />
        </Button>
      </div>

    </nav>
  );
}
