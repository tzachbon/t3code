import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";

/** Text an agent run has generated so far: messages, reasoning, plans and tool inputs. */
export interface RunOutput {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly chars: number;
  /**
   * True when the run was already underway before tracking began (so its first sighting establishes
   * a baseline instead of counting historical text as a burst). False for brand-new runs whose
   * initial chars should count from 0. Defaults to true when omitted.
   */
  readonly preExisting?: boolean;
}

export interface Harness {
  readonly id: string;
  readonly label: string;
}

export interface ThroughputPoint {
  readonly time: number;
  readonly value: number;
}

export type HarnessThroughput<H extends Harness = Harness> = H & {
  readonly points: ReadonlyArray<ThroughputPoint>;
  /** Smoothed tokens/sec now. */
  readonly value: number;
  /** Tokens generated within the active window. */
  readonly windowTokens: number;
};

/** Rough tokenizer-free estimate (~4 chars/token across prose & code), consistent across harnesses. */
export const CHARS_PER_TOKEN = 4;
/** Smoothed rates below this snap to 0, so decayed lines settle flat instead of trailing forever. */
const IDLE_RATE = 0.1;
/** Extra history kept past the left edge so spline interpolation doesn't clip at window start. */
const CHART_EDGE_BUFFER_SECS = 2;
/** Minimum retention for seen runs so brief pauses (e.g. approval waits) don't double-count on resume. */
const MIN_RUN_MEMORY_SECS = 300;
/** Hard cap on remembered run baselines to guarantee bounded memory. */
const MAX_REMEMBERED_RUNS = 512;

interface Sample extends ThroughputPoint {
  readonly tokens: number;
}

interface SeriesState<H extends Harness> {
  harness: H;
  rate: number;
  /** Oldest-first samples; reused directly as `ThroughputPoint` items without per-tick remapping. */
  samples: Sample[];
}

interface RememberedRun {
  chars: number;
  lastSeenSecs: number;
}

/**
 * Turns successive `RunOutput` readings into a tokens/sec series per harness using an exact
 * continuous-time EMA (`alpha = 1 - exp(-dt / smoothingSecs)` with actual elapsed `dt`).
 */
export class ThroughputSampler<H extends Harness = Harness> {
  private readonly lastChars = new Map<string, RememberedRun>();
  private readonly series = new Map<string, SeriesState<H>>();
  private lastSampleSecs: number | null = null;
  private lastResult: ReadonlyArray<HarnessThroughput<H>> = [];

  constructor(
    private readonly options: {
      readonly sampleSecs: number;
      readonly windowSecs: number;
      readonly smoothingSecs: number;
    },
  ) {}

  get hasActiveSeries(): boolean {
    return this.series.size > 0;
  }

  sample(
    outputs: ReadonlyMap<string, RunOutput>,
    resolveHarness: (output: RunOutput) => H,
    nowSecs: number,
  ): ReadonlyArray<HarnessThroughput<H>> {
    const { sampleSecs, windowSecs, smoothingSecs } = this.options;

    // Guard against backward clock jumps or duplicate same-timestamp calls.
    if (this.lastSampleSecs !== null && nowSecs <= this.lastSampleSecs) {
      return this.lastResult;
    }

    // When waking from full idle (no active series), treat this sample as one nominal interval so
    // an idle gap of minutes doesn't dilute a fresh burst.
    const dt =
      this.lastSampleSecs === null || this.series.size === 0
        ? sampleSecs
        : nowSecs - this.lastSampleSecs;
    this.lastSampleSecs = nowSecs;

    const tokensByHarness = new Map<string, number>();
    for (const [key, output] of outputs) {
      const harness = resolveHarness(output);
      const remembered = this.lastChars.get(key);
      let previous: number;
      if (remembered !== undefined) {
        previous = remembered.chars;
        remembered.chars = Math.max(remembered.chars, output.chars);
        remembered.lastSeenSecs = nowSecs;
      } else {
        // Pre-existing runs baseline at their current chars so already-running threads don't spike;
        // brand-new runs baseline at 0 so their first-second burst isn't lost.
        previous = output.preExisting === false ? 0 : output.chars;
        this.lastChars.set(key, { chars: output.chars, lastSeenSecs: nowSecs });
      }
      const deltaChars = Math.max(0, output.chars - previous);
      const tokens = deltaChars / CHARS_PER_TOKEN;
      tokensByHarness.set(harness.id, (tokensByHarness.get(harness.id) ?? 0) + tokens);

      const existing = this.series.get(harness.id);
      if (existing === undefined) {
        // Seed a zero anchor one interval earlier so the chart immediately has >= 2 points and
        // rises cleanly from 0 instead of staying blank for an extra tick.
        this.series.set(harness.id, {
          harness,
          rate: 0,
          samples: [{ time: nowSecs - dt, value: 0, tokens: 0 }],
        });
      } else {
        existing.harness = harness;
      }
    }

    this.pruneRememberedRuns(nowSecs);

    const alpha = smoothingSecs <= 0 ? 1 : 1 - Math.exp(-dt / smoothingSecs);
    const windowCutoff = nowSecs - windowSecs;
    const historyCutoff = windowCutoff - CHART_EDGE_BUFFER_SECS;
    const result: HarnessThroughput<H>[] = [];

    for (const [id, entry] of this.series) {
      const tokens = tokensByHarness.get(id) ?? 0;
      const instantRate = dt > 0 ? tokens / dt : 0;
      const rawRate = entry.rate + (instantRate - entry.rate) * alpha;
      entry.rate = rawRate < IDLE_RATE ? 0 : rawRate;
      entry.samples.push({ time: nowSecs, value: entry.rate, tokens });

      // Drop samples older than the chart's edge buffer in one splice rather than repeated shifts.
      let trimCount = 0;
      while (trimCount < entry.samples.length && entry.samples[trimCount]!.time < historyCutoff) {
        trimCount += 1;
      }
      if (trimCount > 0) entry.samples.splice(0, trimCount);

      let windowTokens = 0;
      let anyVisibleNonZero = false;
      for (const sample of entry.samples) {
        if (sample.time >= windowCutoff && sample.value > 0) anyVisibleNonZero = true;
        if (sample.time > windowCutoff) windowTokens += sample.tokens;
      }

      // A harness leaves the chart once it is inactive and flat for the whole visible window.
      if (!tokensByHarness.has(id) && !anyVisibleNonZero && windowTokens === 0) {
        this.series.delete(id);
        continue;
      }

      result.push({
        ...entry.harness,
        points: entry.samples.slice(),
        value: entry.rate,
        windowTokens,
      });
    }

    result.sort((left, right) => left.label.localeCompare(right.label));
    this.lastResult = result;
    return result;
  }

  private pruneRememberedRuns(nowSecs: number): void {
    const expirySecs = Math.max(this.options.windowSecs * 2, MIN_RUN_MEMORY_SECS);
    const cutoff = nowSecs - expirySecs;
    for (const [key, entry] of this.lastChars) {
      if (entry.lastSeenSecs < cutoff) this.lastChars.delete(key);
    }
    if (this.lastChars.size <= MAX_REMEMBERED_RUNS) return;
    // Map iterates in insertion order; evict oldest entries if above hard cap.
    let overflow = this.lastChars.size - MAX_REMEMBERED_RUNS;
    for (const key of this.lastChars.keys()) {
      this.lastChars.delete(key);
      overflow -= 1;
      if (overflow <= 0) break;
    }
  }
}

/**
 * Linearly interpolated rate at `time` (matching Liveline's crosshair), in O(log n).
 * Returns 0 before the series started or after it ended.
 */
export function rateAt(points: ReadonlyArray<ThroughputPoint>, time: number): number {
  const len = points.length;
  if (len === 0) return 0;
  const first = points[0]!;
  if (time < first.time) return 0;
  const last = points[len - 1]!;
  if (time >= last.time) return time - last.time <= 1.5 ? last.value : 0;

  let lo = 0;
  let hi = len - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.time <= time) lo = mid;
    else hi = mid;
  }
  const p1 = points[lo]!;
  const p2 = points[hi]!;
  const span = p2.time - p1.time;
  if (span <= 0) return p1.value;
  return p1.value + ((p2.value - p1.value) * (time - p1.time)) / span;
}
