import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";
import type {
  EnvironmentId,
  MessageId,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import type { RunOutput } from "./agentThroughput.logic";
import { environmentThreadShells, environmentThreadStateAtom } from "./threads";

/** Server-clock age beyond which a first-seen run is treated as already underway (not brand new). */
const PRE_EXISTING_RUN_AGE_MS = 5_000;
/** Server-clock window for draining runs that finished between two 1-second sampling ticks. */
const RECENT_COMPLETION_WINDOW_MS = 5_000;
/** Synthetic workspace setup command is emitted by T3, not written by the agent. */
const WORKSPACE_PREPARATION_INPUT = "Preparing workspace";
/** Bounds for recursive tool-input length estimation so pathological payloads stay O(1)-bounded. */
const JSON_LENGTH_MAX_DEPTH = 16;
const JSON_LENGTH_MAX_NODES = 2_000;
/** Hard cap on undrained settled outputs so memory stays bounded even if nobody reads them. */
const MAX_SETTLED_BUFFER_ENTRIES = 256;

const turnItemLengthCache = new WeakMap<OrchestrationV2TurnItem, number>();
const projectionOutputsCache = new WeakMap<
  OrchestrationV2ThreadProjection,
  ReadonlyArray<CollectedProjectionRun>
>();

interface CollectedProjectionRun {
  readonly runId: RunId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly chars: number;
  readonly preExistingByAge: boolean;
}

export interface ActiveThroughputThreadRef {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/**
 * Counts agent-written content lines in a unified diff (`+` / `-` lines, excluding `+++`/`---`
 * file headers, `@@` hunk headers, and unchanged context lines), without allocating line arrays.
 * Falls back to `diffStr.length` when the text is not a unified diff.
 */
export function unifiedDiffGeneratedLength(diffStr: string): number {
  const len = diffStr.length;
  if (len === 0) return 0;
  const isUnified =
    diffStr.includes("\n@@ ") ||
    diffStr.startsWith("@@ ") ||
    diffStr.startsWith("--- ") ||
    diffStr.startsWith("Index: ") ||
    diffStr.startsWith("diff --git ");
  if (!isUnified) return len;

  let total = 0;
  let lineStart = 0;
  while (lineStart < len) {
    let lineEnd = diffStr.indexOf("\n", lineStart);
    if (lineEnd === -1) lineEnd = len;
    const lineLen = lineEnd - lineStart;
    if (lineLen > 1) {
      const first = diffStr.charCodeAt(lineStart);
      // '+' (43) or '-' (45)
      if (first === 43 || first === 45) {
        const isFileHeader =
          lineLen >= 4 &&
          diffStr.charCodeAt(lineStart + 1) === first &&
          diffStr.charCodeAt(lineStart + 2) === first &&
          (diffStr.charCodeAt(lineStart + 3) === 32 || diffStr.charCodeAt(lineStart + 3) === 9);
        if (!isFileHeader) total += lineLen - 1;
      }
    }
    lineStart = lineEnd + 1;
  }
  return total;
}

/**
 * Allocation-free estimate of the serialized character length of an agent's tool-call arguments.
 * Bounded in depth and visited nodes so huge nested payloads cannot stall the UI thread.
 */
export function jsonInputLength(value: unknown): number {
  let remainingNodes = JSON_LENGTH_MAX_NODES;

  const walk = (node: unknown, depth: number): number => {
    if (
      node === null ||
      node === undefined ||
      depth > JSON_LENGTH_MAX_DEPTH ||
      remainingNodes <= 0
    ) {
      return 0;
    }
    remainingNodes -= 1;
    switch (typeof node) {
      case "string":
        return node.length;
      case "number":
        return String(node).length;
      case "boolean":
        return node ? 4 : 5;
      case "object": {
        if (Array.isArray(node)) {
          let sum = 0;
          for (let i = 0; i < node.length; i += 1) {
            if (remainingNodes <= 0) break;
            sum += walk(node[i], depth + 1);
          }
          return sum;
        }
        let sum = 0;
        for (const key in node as Record<string, unknown>) {
          if (!Object.hasOwn(node, key)) continue;
          if (remainingNodes <= 0) break;
          // Key name + minimal JSON punctuation (`"":`), plus the value length.
          sum += key.length + 3 + walk((node as Record<string, unknown>)[key], depth + 1);
        }
        return sum;
      }
      default:
        return 0;
    }
  };

  return walk(value, 0);
}

/** Chars the agent itself wrote into a turn item: thinking, plans, edits, commands and tool inputs. */
export function turnItemGeneratedLength(item: OrchestrationV2TurnItem): number {
  const cached = turnItemLengthCache.get(item);
  if (cached !== undefined) return cached;

  let length = 0;
  switch (item.type) {
    case "reasoning":
      length = item.text.length;
      break;
    case "proposed_plan":
      length = item.markdown.length;
      break;
    case "command_execution":
      length = item.input === WORKSPACE_PREPARATION_INPUT ? 0 : item.input.length;
      break;
    case "file_change":
      if (item.newStr !== undefined || item.oldStr !== undefined) {
        length = (item.oldStr?.length ?? 0) + (item.newStr?.length ?? 0);
      } else if (item.diffStr !== undefined) {
        length = unifiedDiffGeneratedLength(item.diffStr);
      }
      break;
    case "dynamic_tool":
      length = jsonInputLength(item.input);
      break;
    case "todo_list":
      length = item.explanation?.length ?? 0;
      for (const step of item.steps) length += step.text.length;
      break;
    case "subagent":
      // Only the prompt written by the parent; the subagent's own output is tracked on its thread.
      length = item.promptOmitted === true ? 0 : item.prompt.length;
      break;
    default:
      length = 0;
      break;
  }

  turnItemLengthCache.set(item, length);
  return length;
}

const isActiveRunStatus = (status: OrchestrationV2Run["status"]): boolean =>
  status === "running" || status === "starting";

function isShellActive(
  thread: Pick<OrchestrationV2ThreadShell, "status" | "activityRunStatus" | "deletedAt">,
): boolean {
  if (thread.deletedAt !== null) return false;
  if (thread.activityRunStatus === "running" || thread.activityRunStatus === "starting") {
    return true;
  }
  return thread.status === "running" || thread.status === "starting";
}

function isDetailDone<E>(result: AsyncResult.AsyncResult<EnvironmentThreadState, E>): boolean {
  if (!AsyncResult.isSuccess(result)) return true;
  const { status, data, error } = result.value;
  if (status === "deleted" || Option.isSome(error)) return true;
  return (
    status === "live" &&
    !Option.exists(data, (thread) => thread.runs.some((run) => isActiveRunStatus(run.status)))
  );
}

/**
 * Extracts cumulative agent-generated chars for all currently active runs and recently-completed
 * runs (so bursts right before completion are never dropped between ticks).
 *
 * Results are cached per immutable `OrchestrationV2ThreadProjection` reference via WeakMap, so
 * unchanged threads cost O(1) on subsequent ticks.
 */
export function collectProjectionRunOutputs(
  projection: OrchestrationV2ThreadProjection,
): ReadonlyArray<CollectedProjectionRun> {
  const cached = projectionOutputsCache.get(projection);
  if (cached !== undefined) return cached;

  const updatedAtMs = DateTime.toEpochMillis(projection.updatedAt);
  const trackedRuns: OrchestrationV2Run[] = [];
  for (const run of projection.runs) {
    if (isActiveRunStatus(run.status)) {
      trackedRuns.push(run);
    } else if (
      run.completedAt !== null &&
      updatedAtMs - DateTime.toEpochMillis(run.completedAt) <= RECENT_COMPLETION_WINDOW_MS
    ) {
      trackedRuns.push(run);
    }
  }

  if (trackedRuns.length === 0) {
    projectionOutputsCache.set(projection, EMPTY_COLLECTED_RUNS);
    return EMPTY_COLLECTED_RUNS;
  }

  const charsByRun = new Map<RunId, number>();
  for (const run of trackedRuns) charsByRun.set(run.id, 0);

  let seenMessageIds: Set<MessageId> | undefined;
  for (const message of projection.messages) {
    if (message.role !== "assistant" || message.runId === null) continue;
    const current = charsByRun.get(message.runId);
    if (current === undefined) continue;
    charsByRun.set(message.runId, current + message.text.length);
    seenMessageIds ??= new Set();
    seenMessageIds.add(message.id);
  }

  for (const item of projection.turnItems) {
    if (item.runId === null) continue;
    const current = charsByRun.get(item.runId);
    if (current === undefined) continue;
    if (item.type === "assistant_message") {
      if (
        item.textOmitted !== true &&
        item.text.length > 0 &&
        !seenMessageIds?.has(item.messageId)
      ) {
        charsByRun.set(item.runId, current + item.text.length);
      }
      continue;
    }
    charsByRun.set(item.runId, current + turnItemGeneratedLength(item));
  }

  const collected: CollectedProjectionRun[] = trackedRuns.map((run) => {
    // Compare server-clock timestamps from the same projection (immune to local/remote clock skew).
    const preExistingByAge =
      run.startedAt !== null &&
      updatedAtMs - DateTime.toEpochMillis(run.startedAt) > PRE_EXISTING_RUN_AGE_MS;
    return {
      runId: run.id,
      providerInstanceId: run.providerInstanceId,
      chars: charsByRun.get(run.id) ?? 0,
      preExistingByAge,
    };
  });

  projectionOutputsCache.set(projection, collected);
  return collected;
}

const EMPTY_COLLECTED_RUNS: ReadonlyArray<CollectedProjectionRun> = Object.freeze([]);
const EMPTY_ACTIVE_THREADS: ReadonlyArray<ActiveThroughputThreadRef> = Object.freeze([]);

/**
 * Final char counts captured the moment a running thread settles and unmounts, so tokens streamed
 * in the final fraction of a second before completion are still accounted for on the next tick.
 */
const settledOutputsBuffer = new Map<string, RunOutput>();

function captureSettledState<E>(
  environmentId: EnvironmentId,
  result: AsyncResult.AsyncResult<EnvironmentThreadState, E>,
): void {
  if (!AsyncResult.isSuccess(result) || Option.isNone(result.value.data)) return;
  const collected = collectProjectionRunOutputs(result.value.data.value);
  for (const run of collected) {
    const key = `${environmentId}:${run.runId}`;
    const existing = settledOutputsBuffer.get(key);
    if (existing !== undefined && existing.chars >= run.chars) continue;
    settledOutputsBuffer.set(key, {
      environmentId,
      providerInstanceId: run.providerInstanceId,
      chars: run.chars,
      preExisting: run.preExistingByAge,
    });
  }
  if (settledOutputsBuffer.size > MAX_SETTLED_BUFFER_ENTRIES) {
    let overflow = settledOutputsBuffer.size - MAX_SETTLED_BUFFER_ENTRIES;
    for (const key of settledOutputsBuffer.keys()) {
      settledOutputsBuffer.delete(key);
      overflow -= 1;
      if (overflow <= 0) break;
    }
  }
}

export function hasPendingSettledOutputs(): boolean {
  return settledOutputsBuffer.size > 0;
}

const activeThreadIdsByEnvironmentAtom = Atom.family((environmentId: EnvironmentId) => {
  let previous: ReadonlyArray<ThreadId> = [];
  return Atom.make((get): ReadonlyArray<ThreadId> => {
    const active: ThreadId[] = [];
    for (const thread of get(environmentThreadShells.environmentThreadsAtom(environmentId))) {
      if (isShellActive(thread)) active.push(thread.id);
    }
    if (arrayElementsEqual(previous, active)) return previous;
    previous = active;
    return active;
  }).pipe(Atom.withLabel(`agent-throughput-active-thread-ids:${environmentId}`));
});

interface KeptThroughputState {
  readonly byEnvironment: ReadonlyMap<EnvironmentId, ReadonlySet<ThreadId>>;
  readonly refs: ReadonlyArray<ActiveThroughputThreadRef>;
}

function sameActiveRefs(
  left: ReadonlyArray<ActiveThroughputThreadRef>,
  right: ReadonlyArray<ActiveThroughputThreadRef>,
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (
      left[i]!.environmentId !== right[i]!.environmentId ||
      left[i]!.threadId !== right[i]!.threadId
    ) {
      return false;
    }
  }
  return true;
}

const keptThroughputStateAtom = Atom.make((get): KeptThroughputState => {
  const previous = Option.getOrUndefined(get.self<KeptThroughputState>());
  const byEnvironment = new Map<EnvironmentId, ReadonlySet<ThreadId>>();
  const refs: ActiveThroughputThreadRef[] = [];

  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    const threadIds = new Set(get(activeThreadIdsByEnvironmentAtom(environmentId)));
    for (const threadId of previous?.byEnvironment.get(environmentId) ?? []) {
      if (threadIds.has(threadId)) continue;
      const stateAtom = environmentThreadStateAtom(environmentId, threadId);
      // Read with `get.once` (never `get`), so streaming text deltas never recompute this atom.
      const current = get.once(stateAtom);
      if (isDetailDone(current)) {
        captureSettledState(environmentId, current);
        continue;
      }
      threadIds.add(threadId);
      get.subscribe(stateAtom, (nextState) => {
        if (isDetailDone(nextState)) {
          captureSettledState(environmentId, nextState);
          get.refreshSelf();
        }
      });
    }

    if (threadIds.size > 0) {
      byEnvironment.set(environmentId, threadIds);
      for (const threadId of threadIds) {
        get.mount(environmentThreadStateAtom(environmentId, threadId));
        refs.push({ environmentId, threadId });
      }
    }
  }

  const nextRefs =
    refs.length === 0
      ? EMPTY_ACTIVE_THREADS
      : previous !== undefined && sameActiveRefs(previous.refs, refs)
        ? previous.refs
        : refs;

  return { byEnvironment, refs: nextRefs };
}).pipe(Atom.withLabel("agent-throughput-kept-state"));

/**
 * Active threads whose detail streams are kept mounted for live throughput sampling.
 * Recomputes only when threads start or stop — never on individual streamed token deltas.
 */
export const activeThroughputThreadsAtom = Atom.make(
  (get): ReadonlyArray<ActiveThroughputThreadRef> => get(keptThroughputStateAtom).refs,
).pipe(Atom.withLabel("agent-throughput-active-threads"));

/**
 * Reads current output character counts across all mounted active threads plus any threads that
 * just settled since the previous tick. Intended to be called on the chart's fixed sampling timer.
 */
export function readActiveRunOutputs(
  registry: AtomRegistry.AtomRegistry,
  activeThreads: ReadonlyArray<ActiveThroughputThreadRef>,
  options?: { readonly forcePreExisting?: boolean },
): ReadonlyMap<string, RunOutput> {
  const outputs = new Map<string, RunOutput>();
  const forcePreExisting = options?.forcePreExisting === true;

  if (settledOutputsBuffer.size > 0) {
    for (const [key, entry] of settledOutputsBuffer) {
      outputs.set(key, forcePreExisting ? { ...entry, preExisting: true } : entry);
    }
    settledOutputsBuffer.clear();
  }

  for (const { environmentId, threadId } of activeThreads) {
    const state = AsyncResult.getOrElse(
      registry.get(environmentThreadStateAtom(environmentId, threadId)),
      () => EMPTY_ENVIRONMENT_THREAD_STATE,
    );
    if (Option.isNone(state.data)) continue;
    for (const run of collectProjectionRunOutputs(state.data.value)) {
      const key = `${environmentId}:${run.runId}`;
      const existing = outputs.get(key);
      if (existing !== undefined && existing.chars >= run.chars) continue;
      outputs.set(key, {
        environmentId,
        providerInstanceId: run.providerInstanceId,
        chars: run.chars,
        preExisting: forcePreExisting || run.preExistingByAge,
      });
    }
  }

  return outputs;
}
