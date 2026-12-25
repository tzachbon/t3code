import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowRun, WorkflowRunDetail } from "@t3tools/contracts/workflow";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";

/** One step of a run, whichever engine ran it. */
export interface FlowStep {
  readonly key: string;
  /** The stage (graph node) it belongs to. */
  readonly stage: string;
  readonly name: string;
  /** What a fanned-out instance works on, such as a finding's title. */
  readonly label?: string;
  /** The instance it fanned out from, when it came from exactly one. */
  readonly src?: { readonly node: string; readonly index: number };
  readonly empty?: boolean;
  readonly itemId?: string;
  readonly after?: readonly string[];
  readonly status: "pending" | "running" | "you" | "done" | "failed" | "skipped";
  /** Loop round, from 2 up; absent for a first round or a node outside loops. */
  readonly round?: number;
  /** Fan-out instance, from 1 up; absent for a single instance. */
  readonly instance?: number;
  readonly provider?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly summary?: string;
  /** The T3 thread an agent step ran in. */
  readonly threadId?: string;
  readonly environmentId?: string;
  readonly startedAt?: number;
  readonly endedAt?: number;
}

export interface FlowRun {
  readonly source: "srulik" | "t3";
  readonly id: string;
  readonly title: string;
  readonly status: "running" | "waiting" | "done" | "failed" | "stopped";
  readonly updatedAt: number | null;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly steps: ReadonlyArray<FlowStep>;
  /** Graph nodes in order, each with the stages it waits for and the loop it repeats in. */
  readonly stages: ReadonlyArray<FlowStage>;
  readonly loops: ReadonlyArray<FlowLoop>;
}

export interface FlowStage {
  readonly name: string;
  readonly needs: ReadonlyArray<string>;
  readonly loop?: string;
}

export interface FlowLoop {
  readonly name: string;
  readonly round: number;
  readonly max?: number;
  readonly exit?: string;
}

type SwarmEvent = { readonly type: string; readonly t: number } & Record<string, unknown>;

const str = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
const num = (value: unknown) => (typeof value === "number" ? value : undefined);

/**
 * An agent-swarm (srulik-toolkit graph mode) run from its `run.jsonl`. Unparseable lines are
 * skipped, so a log cut short by a size limit still shows what it holds.
 */
export function parseSwarmRun(id: string, jsonl: string): FlowRun {
  const events: SwarmEvent[] = [];
  for (const line of jsonl.split("\n")) {
    try {
      const event = JSON.parse(line) as SwarmEvent;
      // NaN marks a time the log got wrong, so its step shows no duration instead of a live one.
      const t = Number.isFinite(new Date(num(event?.t) ?? Number.NaN).getTime()) ? event.t : NaN;
      if (typeof event?.type === "string") events.push({ ...event, t });
    } catch {
      // A partial last line or a blank one.
    }
  }
  const steps = new Map<string, FlowStep>();
  const counts = new Map<string, Set<number>>();
  const keyOf = (event: SwarmEvent) => {
    const node = String(event.node);
    const index = num(event.index) ?? 0;
    counts.set(node, (counts.get(node) ?? new Set()).add(index));
    return `${node}#${index}.r${num(event.round) ?? 1}`;
  };
  const update = (event: SwarmEvent, patch: Partial<FlowStep>) => {
    const key = keyOf(event);
    const round = num(event.round);
    const base = steps.get(key) ?? {
      key,
      stage: String(event.node),
      name: String(event.node),
      status: "pending" as const,
      ...(round !== undefined && round > 1 ? { round } : {}),
      instance: (num(event.index) ?? 0) + 1,
    };
    steps.set(key, { ...base, ...patch });
  };
  let spec: SwarmEvent | undefined;
  let end: SwarmEvent | undefined;
  const loops = new Map<string, FlowLoop>();
  const loopOf = new Map<string, string>();
  function itemDetails(event: SwarmEvent): Partial<FlowStep> {
    const item = record(event.item);
    const label = itemLabel(event.item);
    const src = record(event.src);
    const field = str(record(spec?.after)[String(event.node)]) ?? "id";
    const itemId = str(item[field]);
    return {
      ...(label ? { label } : {}),
      ...(itemId ? { itemId } : {}),
      ...(Array.isArray(item.after) ? { after: item.after.map(String) } : {}),
      ...(typeof src.node === "string"
        ? { src: { node: src.node, index: num(src.index) ?? 0 } }
        : {}),
    };
  }
  for (const event of events) {
    switch (event.type) {
      case "spec":
        spec = event;
        for (const [name, loop] of Object.entries(record(event.loops))) {
          const max = num(record(loop).max_rounds);
          const members = record(loop).nodes;
          if (Array.isArray(members)) for (const node of members) loopOf.set(String(node), name);
          loops.set(name, { name, round: 1, ...(max !== undefined ? { max } : {}) });
        }
        break;
      case "admit":
        if (Array.isArray(event.items)) {
          event.items.forEach((item, index) => {
            const instance = { ...event, index, item: record(item).item, src: record(item).src };
            update(instance, itemDetails(instance));
          });
        }
        if (event.count === 0) {
          update(event, { status: "done", empty: true, endedAt: event.t });
        }
        break;
      case "dispatch":
        update(event, {
          ...itemDetails(event),
          status: event.taskType === "parent" ? "you" : "running",
          startedAt: event.t,
        });
        break;
      case "round": {
        const loop = loops.get(String(event.loop));
        if (loop) loops.set(loop.name, { ...loop, round: num(event.round) ?? loop.round });
        break;
      }
      case "loop-exit": {
        const loop = loops.get(String(event.loop));
        const exit = str(event.reason);
        if (loop && exit) loops.set(loop.name, { ...loop, exit });
        break;
      }
      case "pick": {
        const provider = str(event.provider);
        const model = str(event.model);
        const effort = str(event.effort);
        update(event, {
          ...(provider ? { provider } : {}),
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
        });
        break;
      }
      case "result": {
        const summary = str(event.summary) ?? str(event.output);
        const model = str(event.model);
        update(event, {
          status: event.dropped ? "failed" : "done",
          endedAt: event.t,
          ...(summary ? { summary } : {}),
          ...(model ? { model } : {}),
        });
        break;
      }
      case "failed":
        if (event.final === true) {
          const reason = str(event.reason);
          update(event, {
            status: "failed",
            endedAt: event.t,
            ...(reason ? { summary: reason } : {}),
          });
        }
        break;
      case "gate-dropped":
      case "blocked":
      case "skipped": {
        const round =
          num(event.round) ?? loops.get(loopOf.get(String(event.node)) ?? "")?.round ?? 1;
        const reason = str(event.reason) ?? str(event.cause);
        update(
          { ...event, round },
          {
            status: event.type === "skipped" ? "skipped" : "failed",
            startedAt: event.t,
            endedAt: event.t,
            ...(reason ? { summary: reason } : {}),
          },
        );
        break;
      }
      case "end":
        end = event;
        break;
    }
  }
  const seen = new Set([...steps.values()].map((step) => step.name));
  const nodes = (Array.isArray(spec?.nodes) ? (spec.nodes as unknown[]) : []).map(String);
  const edges = record(spec?.edges);
  const known = new Set(nodes);
  for (const name of seen) if (!known.has(name)) nodes.push(name);
  const stages = nodes.map((name): FlowStage => {
    const needs = edges[name];
    const loop = loopOf.get(name);
    return {
      name,
      needs: Array.isArray(needs) ? needs.map(String) : [],
      ...(loop ? { loop } : {}),
    };
  });
  const pending = nodes
    .filter((node) => !seen.has(node))
    .map((node): FlowStep => ({
      key: `${node}#pending`,
      stage: node,
      name: node,
      status: "pending",
    }));
  const ordered = [...steps.values()]
    .map((step) => {
      // Number instances only for nodes that fanned out.
      if ((counts.get(step.name)?.size ?? 0) > 1) return step;
      const { instance: _, ...rest } = step;
      return rest;
    })
    .toSorted(
      // `||` also skips a malformed time.
      (a, b) => (a.startedAt || a.endedAt || Infinity) - (b.startedAt || b.endedAt || Infinity),
    );
  const state = str(end?.state);
  const request = str((spec?.inputs as Record<string, unknown> | undefined)?.request);
  const name = str(spec?.name) ?? "graph";
  const live = ordered.some((step) => step.status === "you") ? "waiting" : "running";
  return {
    source: "srulik",
    id,
    title: request ? `${name}: ${request.split("\n")[0]!.slice(0, 120)}` : name,
    status:
      state === undefined
        ? live
        : state === "done"
          ? "done"
          : state === "stopped"
            ? "stopped"
            : "failed",
    updatedAt: events.findLast((event) => Number.isFinite(event.t))?.t ?? null,
    startedAt: events[0]?.t ?? null,
    endedAt: end?.t ?? null,
    steps: [...ordered, ...pending],
    stages,
    loops: [...loops.values()],
  };
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** A fanned-out item is often a finding object; its title or name reads better than its JSON. */
function itemLabel(item: unknown): string | undefined {
  if (item === null || item === undefined) return undefined;
  const { title, name } = record(item);
  const text =
    typeof item === "string"
      ? item
      : typeof title === "string"
        ? title
        : typeof name === "string"
          ? name
          : JSON.stringify(item);
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
}

function stepsByStage(steps: readonly FlowStep[]) {
  const groups = new Map<string, FlowStep[]>();
  for (const step of steps) {
    const group = groups.get(step.stage);
    if (group) group.push(step);
    else groups.set(step.stage, [step]);
  }
  return groups;
}

/** Keep each review round together so its arrows don't cross every other round. */
export function flowRows(run: FlowRun) {
  const byStage = stepsByStage(run.steps);
  const loopStart = new Map<string, number>();
  return run.stages
    .flatMap((stage, index) => {
      const start = stage.loop ? (loopStart.get(stage.loop) ?? index) : index;
      if (stage.loop) loopStart.set(stage.loop, start);
      const rounds = new Map<number, FlowStep[]>();
      for (const step of byStage.get(stage.name) ?? []) {
        const round = step.round ?? 1;
        const group = rounds.get(round);
        if (group) group.push(step);
        else rounds.set(round, [step]);
      }
      return Array.from(rounds, ([round, group]) => ({
        start,
        round,
        index,
        stage,
        group: group.toSorted((a, b) => (a.instance ?? 1) - (b.instance ?? 1)),
      }));
    })
    .toSorted((a, b) => a.start - b.start || a.round - b.round || a.index - b.index);
}

/**
 * Edges `[from, to]` between step keys, drawn the way the srulik live view draws them: a step
 * fanned out from one source gets one edge from it, any other from every step of each stage it
 * needs. Inside a loop a step draws from its own round; across a loop, from the latest round.
 */
export function flowEdges(run: FlowRun): ReadonlyArray<readonly [string, string]> {
  const byStage = stepsByStage(run.steps);
  const loopOf = new Map(run.stages.map((stage) => [stage.name, stage.loop]));
  const keys = new Set(run.steps.map((step) => step.key));
  const roundOf = (step: FlowStep) => step.round ?? 1;
  const latest = (stage: string) => Math.max(1, ...(byStage.get(stage) ?? []).map(roundOf));
  const sourceRound = (from: string, to: FlowStep) =>
    loopOf.get(from) !== undefined && loopOf.get(from) === loopOf.get(to.stage)
      ? roundOf(to)
      : latest(from);
  const edges: Array<readonly [string, string]> = [];
  for (const stage of run.stages) {
    for (const to of byStage.get(stage.name) ?? []) {
      for (const id of to.after ?? []) {
        const before = byStage
          .get(stage.name)
          ?.find((step) => step.itemId === id && roundOf(step) === roundOf(to));
        if (before) edges.push([before.key, to.key]);
      }
      const src = to.src && `${to.src.node}#${to.src.index}.r${sourceRound(to.src.node, to)}`;
      if (src && keys.has(src)) {
        edges.push([src, to.key]);
        continue;
      }
      for (const need of stage.needs) {
        const round = sourceRound(need, to);
        for (const from of byStage.get(need) ?? []) {
          if (roundOf(from) === round) edges.push([from.key, to.key]);
        }
      }
    }
  }
  return edges;
}

const time = (iso: string | null | undefined) => {
  const parsed = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
};

function t3Status(run: WorkflowRun): FlowRun["status"] {
  switch (run.status) {
    case "running":
      return "running";
    case "waiting":
    case "paused":
      return "waiting";
    case "completed":
    case "skipped":
      return "done";
    case "stopped":
    case "cancelled":
      return "stopped";
  }
}

/** A T3 workflow run; its steps only when `detail` was read. */
export function fromT3Run(run: WorkflowRun, detail: WorkflowRunDetail | null): FlowRun {
  return {
    source: "t3",
    id: run.runId,
    title: run.title || run.workflow,
    status: t3Status(run),
    updatedAt: time(run.updatedAt) ?? time(run.endedAt) ?? time(run.startedAt) ?? null,
    startedAt: time(run.startedAt) ?? null,
    endedAt: time(run.endedAt) ?? null,
    // T3 records no dependencies, so steps chain in the order they ran.
    stages: (detail?.steps ?? []).map((step, index, all) => ({
      name: `${step.name}#${index}`,
      needs: index > 0 ? [`${all[index - 1]!.name}#${index - 1}`] : [],
    })),
    loops: [],
    steps: (detail?.steps ?? []).map((step, index): FlowStep => {
      const startedAt = time(step.startedAt);
      const endedAt = time(step.endedAt);
      const summary =
        step.said ??
        step.detail ??
        (step.result == null
          ? undefined
          : typeof step.result === "string"
            ? step.result
            : JSON.stringify(step.result, null, 2));
      return {
        key: `${step.name}#${index}`,
        stage: `${step.name}#${index}`,
        name: step.name,
        status:
          step.status === "completed"
            ? "done"
            : step.status === "failed"
              ? "failed"
              : step.kind === "ask"
                ? "you"
                : "running",
        ...(step.environmentId ? { environmentId: step.environmentId } : {}),
        ...(step.threadId ? { threadId: step.threadId } : {}),
        ...(summary ? { summary } : {}),
        ...(startedAt !== undefined ? { startedAt } : {}),
        ...(endedAt !== undefined ? { endedAt } : {}),
      };
    }),
  };
}

export interface SwarmFolder {
  readonly environmentId: EnvironmentId;
  readonly root: string;
  readonly threadTitle: string;
}

/** Distinct thread folders, most recently active thread first. */
export function swarmFolders(
  shells: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: string;
    readonly worktreePath: string | null;
    readonly title: string;
    readonly updatedAt: string;
  }>,
  projectRoots: ReadonlyMap<string, string>,
): ReadonlyArray<SwarmFolder> {
  const seen = new Set<string>();
  const folders: SwarmFolder[] = [];
  for (const shell of shells.toSorted(
    (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
  )) {
    const root =
      shell.worktreePath ?? projectRoots.get(`${shell.environmentId}:${shell.projectId}`);
    if (!root) continue;
    const key = `${shell.environmentId}:${normalizeProjectPathForComparison(root)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    folders.push({ environmentId: shell.environmentId, root, threadTitle: shell.title });
  }
  return folders;
}
