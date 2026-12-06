import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { cn } from "@/lib/utils";

export type ScrollbarProps = {
  targetId: string;
  orientation: "horizontal" | "vertical";
  className?: string;
  label?: string;
};

type Metrics = {
  position: number;
  clientSize: number;
  scrollSize: number;
  trackSize: number;
};

type DragState = {
  pointerId: number;
  startPointer: number;
  startScroll: number;
};

const EMPTY_METRICS: Metrics = {
  position: 0,
  clientSize: 0,
  scrollSize: 0,
  trackSize: 0,
};

const MIN_THUMB_SIZE = 28;

export function Scrollbar({ targetId, orientation, className, label }: ScrollbarProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [metrics, setMetrics] = useState<Metrics>(EMPTY_METRICS);
  const [dragging, setDragging] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  const horizontal = orientation === "horizontal";
  const scrollMax = Math.max(0, metrics.scrollSize - metrics.clientSize);
  const hasOverflow = scrollMax > 1;
  const trackSize = Math.max(0, metrics.trackSize);
  const thumbSize = Math.max(
    MIN_THUMB_SIZE,
    trackSize * (metrics.clientSize / Math.max(1, metrics.scrollSize)),
  );
  const thumbTravel = Math.max(1, trackSize - thumbSize);
  const thumbOffset =
    thumbTravel * (Math.min(Math.max(0, metrics.position), scrollMax) / Math.max(1, scrollMax));

  useLayoutEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useLayoutEffect(() => {
    const target = document.getElementById(targetId);
    if (!target) {
      setMetrics(EMPTY_METRICS);
      return;
    }

    const update = () => {
      const track = trackRef.current;
      const next: Metrics = {
        position: horizontal ? target.scrollLeft : target.scrollTop,
        clientSize: horizontal ? target.clientWidth : target.clientHeight,
        scrollSize: horizontal ? target.scrollWidth : target.scrollHeight,
        trackSize: track
          ? horizontal
            ? track.clientWidth
            : track.clientHeight
          : horizontal
            ? target.clientWidth
            : target.clientHeight,
      };
      setMetrics((current) =>
        current.position === next.position &&
        current.clientSize === next.clientSize &&
        current.scrollSize === next.scrollSize &&
        current.trackSize === next.trackSize
          ? current
          : next,
      );
    };

    update();
    target.addEventListener("scroll", update, { passive: true });

    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    resizeObserver?.observe(target);
    if (trackRef.current) resizeObserver?.observe(trackRef.current);
    for (const child of target.children) resizeObserver?.observe(child);

    const mutationObserver =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            update();
            for (const child of target.children) resizeObserver?.observe(child);
          });
    mutationObserver?.observe(target, { childList: true, subtree: true, characterData: true });

    return () => {
      target.removeEventListener("scroll", update);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [hasOverflow, horizontal, targetId]);

  const scrollTarget = (position: number, smooth = true) => {
    const target = document.getElementById(targetId);
    if (!target) return;
    const max = horizontal ? target.scrollWidth - target.clientWidth : target.scrollHeight - target.clientHeight;
    const next = Math.min(Math.max(0, position), Math.max(0, max));
    target.scrollTo({
      left: horizontal ? next : target.scrollLeft,
      top: horizontal ? target.scrollTop : next,
      behavior: smooth && !reducedMotion ? "smooth" : "auto",
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const decrement = horizontal ? "ArrowLeft" : "ArrowUp";
    const increment = horizontal ? "ArrowRight" : "ArrowDown";
    let next: number | null = null;

    const step = horizontal ? metrics.clientSize * 0.85 : 24;
    if (event.key === decrement) next = metrics.position - step;
    if (event.key === increment) next = metrics.position + step;
    if (event.key === "PageUp") next = metrics.position - metrics.clientSize * 0.9;
    if (event.key === "PageDown") next = metrics.position + metrics.clientSize * 0.9;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = scrollMax;

    if (next !== null) {
      event.preventDefault();
      scrollTarget(next);
    }
  };

  const pointerPosition = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return horizontal ? event.clientX - rect.left : event.clientY - rect.top;
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || trackSize <= 0) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });

    const pointer = pointerPosition(event);
    const insideThumb = pointer >= thumbOffset && pointer <= thumbOffset + thumbSize;
    const startScroll = insideThumb
      ? metrics.position
      : Math.min(scrollMax, Math.max(0, ((pointer - thumbSize / 2) / thumbTravel) * scrollMax));

    if (!insideThumb) scrollTarget(startScroll, false);
    dragRef.current = { pointerId: event.pointerId, startPointer: pointer, startScroll };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    const delta = pointerPosition(event) - drag.startPointer;
    scrollTarget(drag.startScroll + (delta / thumbTravel) * scrollMax, false);
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
  };

  if (!hasOverflow) return null;

  return (
    <div
      className={cn(
        "relative z-10 touch-none select-none",
        horizontal
          ? "flex h-4 min-w-0 items-center justify-center"
          : "flex min-h-0 w-4 flex-col justify-center",
        className,
      )}
    >
      <div
        ref={trackRef}
        role="scrollbar"
        tabIndex={0}
        aria-controls={targetId}
        aria-orientation={orientation}
        aria-valuemin={0}
        aria-valuemax={Math.round(scrollMax)}
        aria-valuenow={Math.round(Math.min(Math.max(0, metrics.position), scrollMax))}
        aria-label={label ?? (horizontal ? "横向滚动" : "纵向滚动")}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        className={cn(
          "relative cursor-pointer rounded-full bg-foreground/10 outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          horizontal ? "h-2 w-full" : "h-full w-2",
        )}
      >
        <div
          aria-hidden
          className={cn(
            "absolute top-0 left-0 rounded-full bg-foreground/35 hover:bg-foreground/55",
            horizontal ? "h-full cursor-grab active:cursor-grabbing" : "w-full cursor-grab active:cursor-grabbing",
            dragging && "cursor-grabbing",
          )}
          style={horizontal ? { width: `${thumbSize}px`, transform: `translateX(${thumbOffset}px)` } : { height: `${thumbSize}px` }}
        />
      </div>
    </div>
  );
}
