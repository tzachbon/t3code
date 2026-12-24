import { type PointerEvent, type RefObject, useRef, useState } from "react";

import { cn } from "../../lib/utils";

interface ActivePaneDrag {
  pointerId: number;
  target: HTMLDivElement;
  pane: HTMLDivElement;
  startY: number;
  startHeight: number;
  minHeight: number;
  maxHeight: number;
  lastHeight: number;
  moved: boolean;
  frame: number | null;
  previousInlineHeight: string;
  previousInlineMaxHeight: string;
  onBlur: () => void;
}

export function RealmPaneResizeHandle(props: {
  readonly targetRef: RefObject<HTMLDivElement | null>;
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly direction: "down" | "up";
  readonly minHeight?: number;
  readonly testId: string;
  readonly label: string;
  readonly onCommit: (height: number) => void;
  readonly onReset: () => void;
}) {
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef<ActivePaneDrag | null>(null);

  const finishDrag = (commit: boolean) => {
    const active = dragRef.current;
    if (!active) return;
    if (active.frame !== null) cancelAnimationFrame(active.frame);
    window.removeEventListener("blur", active.onBlur);
    dragRef.current = null;
    try {
      if (active.target.hasPointerCapture(active.pointerId)) {
        active.target.releasePointerCapture(active.pointerId);
      }
    } catch {}
    document.body.style.removeProperty("cursor");
    document.body.style.removeProperty("user-select");
    setIsDragging(false);
    if (commit && active.moved) {
      active.pane.style.removeProperty("max-height");
      props.onCommit(Math.round(active.lastHeight));
    } else {
      active.pane.style.height = active.previousInlineHeight;
      active.pane.style.maxHeight = active.previousInlineMaxHeight;
    }
  };

  // React 19 ref cleanup releases listeners and cursor overrides if unmounted mid-drag.
  const [attachCleanupRef] = useState(
    () => (node: HTMLDivElement | null) =>
      node === null
        ? undefined
        : () => {
            const active = dragRef.current;
            if (!active) return;
            if (active.frame !== null) cancelAnimationFrame(active.frame);
            window.removeEventListener("blur", active.onBlur);
            dragRef.current = null;
            document.body.style.removeProperty("cursor");
            document.body.style.removeProperty("user-select");
          },
  );

  const applyHeight = (clientY: number) => {
    const active = dragRef.current;
    if (!active) return;
    const rawDelta = (clientY - active.startY) * (props.direction === "up" ? -1 : 1);
    if (Math.abs(rawDelta) >= 2) active.moved = true;
    const clamped = Math.max(
      active.minHeight,
      Math.min(active.maxHeight, active.startHeight + rawDelta),
    );
    active.lastHeight = clamped;
    if (active.frame !== null) return;
    active.frame = requestAnimationFrame(() => {
      const live = dragRef.current;
      if (!live) return;
      live.frame = null;
      live.pane.style.height = `${Math.round(live.lastHeight)}px`;
      live.pane.style.maxHeight = "none";
    });
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || dragRef.current !== null) return;
    const pane = props.targetRef.current;
    if (!pane) return;
    const minHeight = props.minHeight ?? 64;
    const containerHeight = props.containerRef.current?.getBoundingClientRect().height ?? 640;
    const maxHeight = Math.max(minHeight + 60, Math.round(containerHeight * 0.65));
    const startHeight = pane.getBoundingClientRect().height;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const onBlur = () => finishDrag(true);
    window.addEventListener("blur", onBlur);
    dragRef.current = {
      pointerId: event.pointerId,
      target: event.currentTarget,
      pane,
      startY: event.clientY,
      startHeight,
      minHeight,
      maxHeight,
      lastHeight: startHeight,
      moved: false,
      frame: null,
      previousInlineHeight: pane.style.height,
      previousInlineMaxHeight: pane.style.maxHeight,
      onBlur,
    };
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
    setIsDragging(true);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    event.preventDefault();
    applyHeight(event.clientY);
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    event.preventDefault();
    applyHeight(event.clientY);
    finishDrag(true);
  };

  const handlePointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    const active = dragRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    finishDrag(false);
  };

  return (
    <div
      ref={attachCleanupRef}
      role="separator"
      aria-orientation="horizontal"
      aria-label={props.label}
      tabIndex={0}
      data-testid={props.testId}
      data-dragging={isDragging ? "true" : undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handlePointerCancel}
      onDoubleClick={() => {
        props.onReset();
      }}
      onKeyDown={(event) => {
        const pane = props.targetRef.current;
        if (!pane) return;
        if (event.key === "Backspace" || event.key === "Enter") {
          event.preventDefault();
          props.onReset();
          return;
        }
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        const step = (event.key === "ArrowDown" ? 24 : -24) * (props.direction === "up" ? -1 : 1);
        const minHeight = props.minHeight ?? 64;
        const containerHeight = props.containerRef.current?.getBoundingClientRect().height ?? 640;
        const maxHeight = Math.max(minHeight + 60, Math.round(containerHeight * 0.65));
        const next = Math.max(
          minHeight,
          Math.min(maxHeight, Math.round(pane.getBoundingClientRect().height + step)),
        );
        props.onCommit(next);
      }}
      className="group/resize relative z-10 flex h-2 w-full shrink-0 cursor-row-resize touch-none items-center select-none outline-none focus-visible:bg-ring/15"
    >
      <div
        className={cn(
          "h-px w-full bg-sidebar-border/70 transition-colors group-hover/resize:h-[2px] group-hover/resize:bg-ring/70",
          isDragging && "h-[2px] bg-ring",
        )}
      />
    </div>
  );
}
