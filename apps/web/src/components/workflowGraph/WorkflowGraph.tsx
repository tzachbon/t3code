import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  CirclePauseIcon,
  CirclePlayIcon,
  CircleMinusIcon,
  Maximize2Icon,
  XIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";
import { ScrollArea } from "../ui/scroll-area";
import { flowEdges, flowRows, type FlowRun, type FlowStep } from "./workflowFlow";

const tones = {
  pending: "text-muted-foreground",
  running: "text-blue-700 dark:text-blue-300",
  you: "text-violet-700 dark:text-violet-300",
  done: "text-emerald-700 dark:text-emerald-300",
  failed: "text-red-700 dark:text-red-300",
  skipped: "text-amber-700 dark:text-amber-300",
};

export function duration(from: number | undefined | null, to: number | undefined | null) {
  if (from == null) return null;
  const seconds = Math.max(0, Math.round(((to ?? Date.now()) - from) / 1000));
  if (Number.isNaN(seconds)) return null;
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}m ${seconds % 60}s`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const statusIcons = {
  done: CircleCheckIcon,
  failed: CircleXIcon,
  pending: CircleDashedIcon,
  running: CirclePlayIcon,
  you: CirclePauseIcon,
  skipped: CircleMinusIcon,
};

function stepName(step: FlowStep) {
  return step.instance ? `${step.name} #${step.instance}` : step.name;
}

function roundId(loop: string, round: number) {
  return JSON.stringify([loop, round]);
}

export function WorkflowGraph({
  run,
  environmentId,
}: {
  readonly run: FlowRun;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const marker = useId();
  const [key, setKey] = useState<string | null>(null);
  const [large, setLarge] = useState(false);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const board = useRef<HTMLDivElement | null>(null);
  const focusTarget = useRef(false);
  const switching = useRef(false);
  const anchor = useRef<string | null>(null);
  const selected = run.steps.find((s) => s.key === key);
  const stage = run.stages.find((s) => s.name === selected?.stage);
  const loop = run.loops.find((s) => s.name === stage?.loop);
  const threadId = selected?.threadId;
  const rows = flowRows(run);
  const sections = new Map<string, typeof rows>();
  for (const row of rows) {
    const id = row.stage.loop
      ? roundId(row.stage.loop, row.round)
      : JSON.stringify([row.stage.name]);
    const group = sections.get(id);
    if (group) group.push(row);
    else sections.set(id, [row]);
  }
  const byKey = new Map(
    rows.flatMap((row, i) =>
      row.group.map((step) => [step.key, { step, row: i, loop: row.stage.loop }] as const),
    ),
  );
  const edges = flowEdges(run);
  const inputs = edges.filter(([, to]) => to === key).map(([from]) => from);
  const outputs = edges.filter(([from]) => from === key).map(([, to]) => to);
  const distant = new Set<string>();
  const counts = new Map<string, number>();
  for (const [from, to] of edges) {
    counts.set(to, (counts.get(to) ?? 0) + 1);
    if (byKey.get(to)!.row !== byKey.get(from)!.row + 1) distant.add(to);
  }
  const adjacent = new Set([...inputs, ...outputs]);
  const status = {
    pending: gt`Pending`,
    running: gt`Working`,
    you: gt`Needs you`,
    done: gt`Done`,
    failed: gt`Failed`,
    skipped: gt`Skipped`,
  };

  function select(next: string | null) {
    if (next) {
      const target = byKey.get(next)!;
      if (target.loop) {
        const id = roundId(target.loop, target.step.round ?? 1);
        if (collapsed.has(id)) {
          const updated = new Set(collapsed);
          updated.delete(id);
          setCollapsed(updated);
        }
      }
      anchor.current = next;
    }
    setKey(next);
  }
  function changeView(open: boolean) {
    const root = board.current;
    const viewport = root?.closest('[data-slot="scroll-area-viewport"]');
    if (root && viewport) {
      const top = viewport.getBoundingClientRect().top;
      const visible = Array.from(root.querySelectorAll<HTMLElement>("[data-step]")).find(
        (node) => node.getBoundingClientRect().bottom > top,
      );
      anchor.current = selected?.key ?? visible?.dataset.step ?? null;
    }
    switching.current = true;
    setLarge(open);
  }
  function revealAnchor() {
    const root = board.current;
    if (!root) return;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>("[data-step]"));
    const viewport = root.closest('[data-slot="scroll-area-viewport"]');
    const target = nodes.find((node) => node.dataset.step === anchor.current);
    if (target && viewport) {
      const offset = target.getBoundingClientRect().top - root.getBoundingClientRect().top;
      if (
        offset < viewport.scrollTop ||
        offset + target.offsetHeight > viewport.scrollTop + viewport.clientHeight
      )
        viewport.scrollTop = offset - (viewport.clientHeight - target.offsetHeight) / 2;
      if (focusTarget.current) target.focus({ preventScroll: true });
      focusTarget.current = false;
      anchor.current = null;
    }
  }
  function connect(root: HTMLDivElement | null) {
    board.current = root;
    if (!root) return;
    if (!switching.current) revealAnchor();
    if (!large) return;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>("[data-step]"));
    const paths = root.querySelectorAll<SVGPathElement>("path[data-from]");
    const draw = () => {
      const boxes = new Map(
        nodes.map((node) => [
          node.dataset.step,
          {
            x: node.offsetLeft + node.offsetWidth / 2,
            top: node.offsetTop,
            bottom: node.offsetTop + node.offsetHeight,
          },
        ]),
      );
      const center = root.offsetWidth / 2;
      for (const path of paths) {
        const a = boxes.get(path.dataset.from);
        const b = boxes.get(path.dataset.to);
        if (!a || !b) continue;
        const y = a.bottom,
          end = b.top - 3,
          mid = (y + end) / 2;
        if (a.top === b.top) {
          const below = Math.max(a.bottom, b.bottom) + 24;
          path.setAttribute(
            "d",
            `M${a.x} ${y} C${a.x} ${below} ${b.x} ${below} ${b.x} ${b.bottom + 3}`,
          );
        } else if (end > y && end - y < 140) {
          path.setAttribute("d", `M${a.x} ${y} C${a.x} ${mid} ${b.x} ${mid} ${b.x} ${end}`);
        } else {
          const join = y + 32;
          const split = end - 32;
          path.setAttribute(
            "d",
            `M${a.x} ${y} C${a.x} ${y + 16} ${center} ${y + 16} ${center} ${join} V${split} C${center} ${end - 16} ${b.x} ${end - 16} ${b.x} ${end}`,
          );
        }
      }
    };
    draw();
    return observeResize([root, ...nodes], draw);
  }

  function card(step: FlowStep) {
    const pressed = step.key === key;
    const Icon = statusIcons[step.status];
    const elapsed =
      step.status !== "skipped" && duration(step.startedAt, step.endedAt ?? run.endedAt);
    const meta = [step.model ?? step.provider, step.effort].filter(Boolean).join(" · ");
    return (
      <button
        type="button"
        key={step.key}
        data-step={step.key}
        aria-pressed={pressed}
        onClick={() => select(pressed ? null : step.key)}
        className={cn(
          "relative flex min-w-0 flex-col gap-1 rounded-lg border bg-card px-3 py-2.5 text-start text-sm [overflow-wrap:anywhere] hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
          large ? "w-64 max-w-full shadow-xs" : "w-full",
          pressed
            ? "border-primary ring-1 ring-primary"
            : adjacent.has(step.key)
              ? "border-primary/60"
              : "border-border",
        )}
      >
        <span className="flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span className="min-w-0 font-semibold">{stepName(step)}</span>
          <span
            className={cn("inline-flex items-center gap-1 text-xs font-medium", tones[step.status])}
          >
            <Icon aria-hidden className="size-3.5 shrink-0" />
            {step.empty ? gt`No items` : status[step.status]}
          </span>
        </span>
        {large && distant.has(step.key) && (
          <span className="w-full text-xs text-muted-foreground">
            {gt`Needs`} · {counts.get(step.key)}
          </span>
        )}
        {step.label && <span className="w-full text-sm">{step.label}</span>}
        {(elapsed || meta) && (
          <span className="flex w-full flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            {meta && <span className="min-w-0">{meta}</span>}
            {elapsed && <span className="font-medium text-foreground tabular-nums">{elapsed}</span>}
          </span>
        )}
      </button>
    );
  }
  function links(label: string, keys: string[]) {
    return (
      keys.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span>{label}</span>
          {keys.map((id) => {
            const target = byKey.get(id)!;
            return (
              <button
                type="button"
                className="min-h-6 max-w-full [overflow-wrap:anywhere] rounded border border-border px-1.5 text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                key={id}
                onClick={() => {
                  focusTarget.current = true;
                  select(id);
                }}
              >
                {stepName(target.step)}
                {target.loop && ` · r${target.step.round ?? 1}`}
              </button>
            );
          })}
        </div>
      )
    );
  }
  const graph = (
    <>
      <ScrollArea
        observeContent
        chainVerticalScroll={!large}
        aria-label={large ? gt`Workflow graph` : gt`Timeline`}
        className={
          large
            ? "min-h-0 flex-1 [background-image:radial-gradient(var(--border)_1px,transparent_1px)] [background-size:18px_18px]"
            : "h-auto max-h-[min(58vh,620px)]"
        }
      >
        <div
          ref={connect}
          className={cn(
            "relative mx-auto flex w-full flex-col",
            large ? "max-w-6xl gap-10 px-9 py-6" : "gap-3 px-3 py-3",
          )}
        >
          {large && (
            <svg aria-hidden className="pointer-events-none absolute inset-0 size-full" fill="none">
              <defs>
                {Object.entries({ active: "text-primary", normal: "text-muted-foreground" }).map(
                  ([state, tone]) => (
                    <marker
                      key={state}
                      className={tone}
                      id={`${marker}-${state}`}
                      viewBox="0 0 10 10"
                      refX="9"
                      refY="5"
                      markerWidth="5"
                      markerHeight="5"
                      orient="auto"
                    >
                      <path d="M0 0L10 5L0 10Z" fill="currentColor" />
                    </marker>
                  ),
                )}
              </defs>
              {edges.map(([from, to]) => {
                const state = byKey.get(to)!.step.status;
                const active = selected && (from === selected.key || to === selected.key);
                if (!active && byKey.get(to)!.row !== byKey.get(from)!.row + 1) return null;
                return (
                  <path
                    key={JSON.stringify([from, to])}
                    data-from={from}
                    data-to={to}
                    className={active ? "text-primary" : "text-muted-foreground"}
                    stroke="currentColor"
                    strokeWidth={active ? 2.5 : 1.7}
                    opacity={active ? 1 : selected ? 0.3 : 0.72}
                    strokeDasharray={
                      run.source === "t3" || state === "pending" || state === "skipped"
                        ? "4 3"
                        : undefined
                    }
                    markerEnd={`url(#${marker}-${active ? "active" : "normal"})`}
                  />
                );
              })}
            </svg>
          )}

          {Array.from(sections, ([id, items]) => {
            const { stage: first, round } = items[0]!;
            const folded = !large && collapsed.has(id);
            const title = first.loop && gt`Round ${{ round }}`;
            return (
              <div
                key={id}
                className={cn(
                  "flex min-w-0 flex-col",
                  large
                    ? "gap-10"
                    : "relative gap-3 after:absolute after:top-full after:left-1/2 after:h-3 after:w-px after:bg-muted-foreground/60 last:after:hidden",
                )}
              >
                {first.loop &&
                  (large ? (
                    <div className="relative -mb-7 self-center rounded-md border border-border bg-background px-2 py-1 text-xs font-medium [overflow-wrap:anywhere]">
                      {first.loop} · {title}
                    </div>
                  ) : (
                    <button
                      type="button"
                      aria-expanded={!folded}
                      className="flex min-h-7 items-center justify-center gap-2 rounded-md text-left text-sm font-semibold hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                      onClick={() => {
                        const next = new Set(collapsed);
                        if (folded) next.delete(id);
                        else {
                          next.add(id);
                          if (selected && items.some((row) => row.group.includes(selected)))
                            select(null);
                        }
                        setCollapsed(next);
                      }}
                    >
                      <ChevronDownIcon
                        aria-hidden
                        className={cn("size-4 shrink-0", folded && "-rotate-90")}
                      />
                      {title}
                      <span className="min-w-0 text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">
                        {first.loop}
                      </span>
                    </button>
                  ))}
                {!folded &&
                  items.map(({ stage, group }) => {
                    const parallel = group.length > 1 && !group.some((step) => step.after?.length);
                    return (
                      <section
                        key={stage.name}
                        aria-label={group[0]?.name}
                        className={cn(
                          "flex min-w-0 flex-col",
                          large
                            ? "gap-5"
                            : "relative gap-1.5 after:absolute after:top-full after:left-1/2 after:h-3 after:w-px after:bg-muted-foreground/60 last:after:hidden",
                        )}
                      >
                        {group.length > 1 && (
                          <span className="relative w-fit self-center rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-foreground">
                            {parallel ? gt`Parallel` : gt`Ordered`} · {group.length}
                          </span>
                        )}
                        <div
                          className={cn(
                            "flex min-w-0",
                            large ? "flex-wrap justify-center gap-x-4 gap-y-9" : "flex-col gap-1.5",
                          )}
                        >
                          {group.map(card)}
                        </div>
                      </section>
                    );
                  })}
              </div>
            );
          })}
        </div>
      </ScrollArea>
      {selected && (
        <aside
          key={selected.key}
          aria-label={gt`Step details`}
          className="max-h-[min(35vh,20rem)] shrink-0 overflow-auto border-t border-border bg-card px-3 pb-3 text-sm"
        >
          <div className="sticky top-0 flex items-center justify-between gap-2 bg-card py-2">
            <strong className="min-w-0 break-words">
              {selected.name}
              {selected.instance ? ` #${selected.instance}` : ""}
              {selected.round ? ` · r${selected.round}` : ""}
            </strong>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={gt`Close details`}
              onClick={() => {
                board.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
                select(null);
              }}
            >
              <XIcon />
            </Button>
          </div>
          <div className="flex flex-col gap-1.5 break-words text-muted-foreground">
            {selected.label && <p className="text-foreground">{selected.label}</p>}
            <p>
              {[
                selected.provider,
                selected.model,
                selected.effort,
                selected.status !== "skipped" &&
                  duration(selected.startedAt, selected.endedAt ?? run.endedAt),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {loop && (
              <p>
                {loop.name} · {gt`Round ${{ round: selected.round ?? 1 }}`}
                {loop.max ? ` / ${loop.max}` : ""}
                {loop.exit ? ` · ${loop.exit}` : ""}
              </p>
            )}
            {links(run.source === "t3" ? gt`Previous` : gt`Needs`, inputs)}
            {links(run.source === "t3" ? gt`Next` : gt`Feeds`, outputs)}
            {selected.summary && (
              <p className="whitespace-pre-wrap text-foreground">{selected.summary}</p>
            )}
            {threadId && (
              <div>
                <Button
                  variant="outline"
                  size="compact"
                  onClick={() => {
                    setLarge(false);
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: buildThreadRouteParams(
                        scopeThreadRef(
                          selected.environmentId
                            ? EnvironmentId.make(selected.environmentId)
                            : environmentId,
                          ThreadId.make(threadId),
                        ),
                      ),
                    });
                  }}
                >
                  {gt`Open agent thread`} <ArrowUpRightIcon />
                </Button>
              </div>
            )}
          </div>
        </aside>
      )}
    </>
  );
  const label = run.source === "t3" ? gt`Execution order` : gt`Dependencies`;
  return (
    <div className="flex min-h-0 flex-col border-t border-border">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-2 py-1.5 text-xs text-muted-foreground">
        <span className="flex-auto">{run.source === "t3" ? label : gt`Timeline`}</span>
        <Dialog
          open={large}
          onOpenChange={changeView}
          onOpenChangeComplete={() => {
            switching.current = false;
            revealAnchor();
          }}
        >
          <DialogTrigger render={<Button size="sm" variant="ghost-muted" />}>
            <Maximize2Icon />
            {gt`Expand graph`}
          </DialogTrigger>
          <DialogPopup
            initialFocus={() =>
              board.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? true
            }
            className="flex h-[90vh] max-w-[94vw] flex-col"
            bottomStickOnMobile={false}
          >
            <div className="border-b border-border px-4 py-3 pe-12">
              <DialogTitle>
                <span className="block truncate">{run.title}</span>
              </DialogTitle>
              <p className="text-xs text-muted-foreground">{label}</p>
            </div>
            {graph}
          </DialogPopup>
        </Dialog>
      </div>
      {!large && graph}
    </div>
  );
}
