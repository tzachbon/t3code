import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { type Harness, type RunOutput, rateAt, ThroughputSampler } from "./agentThroughput.logic";

const environmentId = EnvironmentId.make("env");
const claude: Harness = { id: "claudeAgent", label: "Claude" };
const codex: Harness = { id: "codex", label: "Codex" };
const harnessOf = (output: RunOutput) => (output.providerInstanceId === "codex" ? codex : claude);

function outputs(
  entries: Record<string, [string, number] | [string, number, boolean]>,
): ReadonlyMap<string, RunOutput> {
  return new Map(
    Object.entries(entries).map(([key, [instanceId, chars, preExisting]]) => [
      key,
      {
        environmentId,
        providerInstanceId: ProviderInstanceId.make(instanceId),
        chars,
        ...(preExisting === undefined ? {} : { preExisting }),
      },
    ]),
  );
}

/** `smoothingSecs: 0` disables smoothing, so rates are exact per-interval values. */
const makeSampler = (smoothingSecs = 0, windowSecs = 3) =>
  new ThroughputSampler({ sampleSecs: 1, windowSecs, smoothingSecs });

describe("ThroughputSampler", () => {
  it("treats a pre-existing run's first reading as a baseline", () => {
    const sampler = makeSampler();
    const [first] = sampler.sample(outputs({ a: ["claudeAgent", 4_000] }), harnessOf, 0);
    expect(first?.value).toBe(0);
    expect(first?.windowTokens).toBe(0);
    // Anchor point + initial point so the chart can draw immediately.
    expect(first?.points).toEqual([
      { time: -1, value: 0, tokens: 0 },
      { time: 0, value: 0, tokens: 0 },
    ]);
  });

  it("counts a brand-new run's initial burst from 0 when preExisting is false", () => {
    const sampler = makeSampler();
    const [first] = sampler.sample(outputs({ a: ["claudeAgent", 400, false] }), harnessOf, 10);
    expect(first?.value).toBe(100);
    expect(first?.windowTokens).toBe(100);
  });

  it("sums runs per harness and converts chars to tokens per second", () => {
    const sampler = makeSampler();
    sampler.sample(
      outputs({ a: ["claudeAgent", 0], b: ["claudeAgent", 0], c: ["codex", 0] }),
      harnessOf,
      0,
    );
    const rates = sampler.sample(
      outputs({ a: ["claudeAgent", 40], b: ["claudeAgent", 80], c: ["codex", 400] }),
      harnessOf,
      1,
    );
    expect(rates.map((harness) => [harness.label, harness.value, harness.windowTokens])).toEqual([
      ["Claude", 30, 30],
      ["Codex", 100, 100],
    ]);
  });

  it("smooths a burst into a decaying hump and conserves total token area", () => {
    const smoothingSecs = 4;
    const sampler = new ThroughputSampler({ sampleSecs: 1, windowSecs: 120, smoothingSecs });
    sampler.sample(outputs({ a: ["codex", 0] }), harnessOf, 0);
    let area = 0;
    const first = sampler.sample(outputs({ a: ["codex", 400] }), harnessOf, 1);
    area += first[0]!.value;
    for (let t = 2; t <= 40; t += 1) {
      const next = sampler.sample(outputs({ a: ["codex", 400] }), harnessOf, t);
      area += next[0]?.value ?? 0;
    }
    // 400 chars = 100 tokens; discrete integral of EMA matches total tokens (minus <0.1 snap tail).
    expect(area).toBeGreaterThan(99);
    expect(area).toBeLessThanOrEqual(100.01);
  });

  it("matches continuous-time EMA across throttled intervals (actual dt)", () => {
    const smoothingSecs = 4;
    const steady = new ThroughputSampler({ sampleSecs: 1, windowSecs: 60, smoothingSecs });
    steady.sample(outputs({ a: ["codex", 0] }), harnessOf, 0);
    steady.sample(outputs({ a: ["codex", 200] }), harnessOf, 1);
    const steadyAt2 = steady.sample(outputs({ a: ["codex", 400] }), harnessOf, 2);

    const throttled = new ThroughputSampler({ sampleSecs: 1, windowSecs: 60, smoothingSecs });
    throttled.sample(outputs({ a: ["codex", 0] }), harnessOf, 0);
    // Timer was throttled for 2 full seconds while streaming at the exact same 50 tok/s.
    const throttledAt2 = throttled.sample(outputs({ a: ["codex", 400] }), harnessOf, 2);

    expect(throttledAt2[0]?.value).toBeCloseTo(steadyAt2[0]!.value, 6);
    expect(throttledAt2[0]?.windowTokens).toBe(100);
  });

  it("does not dilute a fresh burst after a long idle period", () => {
    const sampler = makeSampler(0, 60);
    sampler.sample(new Map(), harnessOf, 0);
    // 10 minutes idle, then a brand-new run emits 400 chars (100 tokens).
    const waking = sampler.sample(outputs({ a: ["codex", 400, false] }), harnessOf, 600);
    expect(waking[0]?.value).toBe(100);
    expect(waking[0]?.windowTokens).toBe(100);
  });

  it("remembers run baselines across brief pauses (e.g. approval waits) without double-counting", () => {
    const sampler = makeSampler(0, 60);
    sampler.sample(outputs({ a: ["claudeAgent", 400, false] }), harnessOf, 1);
    // Run pauses (waiting for user approval), disappears for 2 ticks.
    sampler.sample(new Map(), harnessOf, 2);
    sampler.sample(new Map(), harnessOf, 3);
    // Run resumes with 400 -> 480 chars (only 20 new tokens, not 120).
    const resumed = sampler.sample(outputs({ a: ["claudeAgent", 480, false] }), harnessOf, 4);
    expect(resumed[0]?.value).toBe(20);
    expect(resumed[0]?.windowTokens).toBe(120);
  });

  it("ignores backward clock jumps and duplicate timestamps", () => {
    const sampler = makeSampler(0, 60);
    const at10 = sampler.sample(outputs({ a: ["codex", 400, false] }), harnessOf, 10);
    expect(sampler.sample(outputs({ a: ["codex", 800, false] }), harnessOf, 10)).toBe(at10);
    expect(sampler.sample(outputs({ a: ["codex", 800, false] }), harnessOf, 9)).toBe(at10);
  });

  it("counts exact window tokens strictly within (now - windowSecs, now]", () => {
    const sampler = makeSampler(0, 3);
    sampler.sample(outputs({ a: ["codex", 0] }), harnessOf, 0);
    sampler.sample(outputs({ a: ["codex", 40] }), harnessOf, 1); // +10
    sampler.sample(outputs({ a: ["codex", 80] }), harnessOf, 2); // +10
    sampler.sample(outputs({ a: ["codex", 120] }), harnessOf, 3); // +10 -> window (0, 3] = 30
    const at4 = sampler.sample(outputs({ a: ["codex", 160] }), harnessOf, 4); // +10 -> window (1, 4] = 30
    expect(at4[0]?.windowTokens).toBe(30);
  });

  it("drops a harness once it has been idle for the whole window", () => {
    const sampler = makeSampler(0, 3);
    sampler.sample(outputs({ a: ["codex", 0] }), harnessOf, 0);
    sampler.sample(outputs({ a: ["codex", 40] }), harnessOf, 1);
    expect(sampler.hasActiveSeries).toBe(true);
    expect(sampler.sample(new Map(), harnessOf, 2)).toHaveLength(1);
    expect(sampler.sample(new Map(), harnessOf, 5)).toEqual([]);
    expect(sampler.hasActiveSeries).toBe(false);
  });
});

describe("rateAt", () => {
  it("linearly interpolates between bracketing samples", () => {
    const points = [
      { time: 10, value: 0 },
      { time: 11, value: 10 },
      { time: 12, value: 30 },
    ];
    expect(rateAt(points, 10)).toBe(0);
    expect(rateAt(points, 10.25)).toBeCloseTo(2.5);
    expect(rateAt(points, 11.5)).toBeCloseTo(20);
    expect(rateAt(points, 12)).toBe(30);
  });

  it("returns 0 before the series started or far after it ended", () => {
    const points = [
      { time: 50, value: 40 },
      { time: 51, value: 60 },
    ];
    expect(rateAt(points, 20)).toBe(0);
    expect(rateAt(points, 49.9)).toBe(0);
    expect(rateAt(points, 51.5)).toBe(60);
    expect(rateAt(points, 60)).toBe(0);
    expect(rateAt([], 10)).toBe(0);
  });
});
