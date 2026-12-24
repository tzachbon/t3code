import { describe, expect, it } from "vite-plus/test";

import * as DateTime from "effect/DateTime";

import {
  EMPTY_TOKEN_STATS,
  cacheHitPercent,
  finalStepFor,
  finalStepSeconds,
  latestTurnTotals,
  nextTokenStats,
} from "./tokenStats";

const start = {
  inputTokens: 10_000,
  cachedInputTokens: 9_000,
  outputTokens: 1,
  updatedAt: "2026-12-10T12:00:00.000Z",
};
const end = { ...start, outputTokens: 201, updatedAt: "2026-12-10T12:00:04.000Z" };
const nextCall = {
  ...end,
  inputTokens: 10_500,
  outputTokens: 1,
  updatedAt: "2026-12-10T12:00:09.000Z",
};

// Start and end samples of four real Claude calls, recorded from a live thread.
const recorded = [
  [323985, "13:48:52.405", 6],
  [323985, "13:48:58.068", 578],
  [326068, "13:49:00.396", 34],
  [326068, "13:49:04.535", 407],
  [326693, "13:49:06.369", 34],
  [326693, "13:49:08.623", 286],
  [327147, "13:49:10.480", 31],
  [327147, "13:49:10.836", 78],
] as const;

describe("nextTokenStats", () => {
  it("measures output growth between a call's start and end samples", () => {
    const afterStart = nextTokenStats(EMPTY_TOKEN_STATS, start);
    const afterEnd = nextTokenStats(afterStart, end);
    expect(afterEnd.tokensPerSecond).toBe(50);
    // A new call's first sample keeps the last measured speed.
    expect(nextTokenStats(afterEnd, nextCall).tokensPerSecond).toBe(50);
  });

  it("never invents a speed from one sample per call", () => {
    const first = nextTokenStats(EMPTY_TOKEN_STATS, end);
    expect(nextTokenStats(first, nextCall).tokensPerSecond).toBeNull();
  });

  it("keeps a tiny reply from swinging the speed", () => {
    const stats = recorded.reduce(
      (acc, [cached, time, outputTokens]) =>
        nextTokenStats(acc, {
          inputTokens: cached + 1000,
          cachedInputTokens: cached,
          outputTokens,
          updatedAt: `2026-12-10T${time}Z`,
        }),
      EMPTY_TOKEN_STATS,
    );
    // The last call alone ran at 132 tok/s; all four together ran 1244 tokens in 12.412 s.
    expect(stats.tokensPerSecond).toBeCloseTo(1244 / 12.412, 5);
  });

  it("forgets calls older than the last five", () => {
    let stats = EMPTY_TOKEN_STATS;
    for (let call = 0; call < 6; call += 1) {
      const t0 = Date.parse("2026-12-10T12:00:00Z") + call * 10_000;
      const sample = { inputTokens: 1000 + call, cachedInputTokens: 0 };
      // The first call runs at 10 tok/s, the next five at 100 tok/s.
      const tokens = call === 0 ? 10 : 100;
      stats = nextTokenStats(stats, {
        ...sample,
        outputTokens: 0,
        updatedAt: new Date(t0).toISOString(),
      });
      stats = nextTokenStats(stats, {
        ...sample,
        outputTokens: tokens,
        updatedAt: new Date(t0 + 1000).toISOString(),
      });
    }
    expect(stats.tokensPerSecond).toBe(100);
  });
});

describe("OpenCode final step", () => {
  const at = (time: string) => DateTime.makeUnsafe(`2026-12-10T${time}Z`);
  // A real OpenCode turn: three tools, then a final reply. OpenCode timed that call at 4.94 s.
  const turn = { id: "turn-10", status: "completed", startedAt: at("14:20:06.525") };
  const entries = (
    [
      ["assistant_message", "14:20:12.336"],
      ["reasoning", "14:20:12.335"],
      ["dynamic_tool", "14:20:12.857"],
      ["dynamic_tool", "14:20:48.088"],
      ["dynamic_tool", "14:20:52.906"],
      ["reasoning", "14:20:57.700"],
      ["assistant_message", "14:20:57.823"],
    ] as const
  ).map(([type, time]) => ({
    item: { type: type as string, providerTurnId: "turn-10", completedAt: at(time) },
  }));
  const finalUsage = {
    inputTokens: 281_734,
    cachedInputTokens: 279_412,
    outputTokens: 293,
    reasoningOutputTokens: 136,
    updatedAt: "2026-12-10T14:20:57.968Z",
  };

  it("times the final call from the last tool to the final reply", () => {
    // A checkpoint after the reply and another turn's items are ignored.
    const others = [
      { item: { type: "checkpoint", providerTurnId: null, completedAt: at("14:20:58.026") } },
      { item: { type: "dynamic_tool", providerTurnId: "turn-9", completedAt: at("14:20:55.000") } },
    ];
    expect(finalStepSeconds(turn, [...entries, ...others])).toBeCloseTo(4.917, 3);
    expect(finalStepSeconds({ ...turn, status: "running" }, entries)).toBeNull();
  });

  it("uses the turn start when the turn ran no tools", () => {
    const replyOnly = entries.filter(({ item }) => item.type === "assistant_message").slice(1);
    expect(finalStepSeconds(turn, replyOnly)).toBeCloseTo(51.298, 3);
  });

  it("counts output and reasoning once per sample", () => {
    const step = finalStepFor("opencode", turn, entries);
    const once = nextTokenStats(EMPTY_TOKEN_STATS, finalUsage, step);
    expect(once.tokensPerSecond).toBeCloseTo(429 / 4.917, 3);
    // Seeing the same sample again does not add a second call.
    expect(nextTokenStats(once, finalUsage, step).recent).toHaveLength(1);
  });

  it("does not add Codex reasoning, which its output already includes", () => {
    const step = finalStepFor("codex", turn, entries);
    expect(nextTokenStats(EMPTY_TOKEN_STATS, finalUsage, step).tokensPerSecond).toBeCloseTo(
      293 / 4.917,
      3,
    );
  });

  it("leaves Claude to its own start and end samples", () => {
    expect(finalStepFor("claudeAgent", turn, entries)).toBeNull();
  });
});

describe("cacheHitPercent", () => {
  it("is cached input over total input", () => {
    expect(cacheHitPercent(start)).toBe(90);
    expect(cacheHitPercent({ ...start, inputTokens: 0 })).toBeNull();
    expect(cacheHitPercent(null)).toBeNull();
  });
});

describe("latestTurnTotals", () => {
  const at = (time: string) => DateTime.makeUnsafe(`2026-12-11T${time}Z`);
  // Real Antigravity turn totals: it reports usage per turn, not per model call.
  const turns = [
    {
      providerThreadId: "ag",
      completedAt: at("12:19:32"),
      turnTokenUsage: {
        usageStatus: "complete",
        inputTokens: 2_538_242,
        cachedInputTokens: 2_445_516,
      },
    },
    {
      providerThreadId: "ag",
      completedAt: at("12:40:16"),
      turnTokenUsage: {
        usageStatus: "complete",
        inputTokens: 1_664_015,
        cachedInputTokens: 1_638_002,
      },
    },
    {
      providerThreadId: "ag",
      completedAt: at("12:50:00"),
      turnTokenUsage: { usageStatus: "unavailable" },
    },
    {
      providerThreadId: "other",
      completedAt: at("13:00:00"),
      turnTokenUsage: { usageStatus: "complete", inputTokens: 10, cachedInputTokens: 0 },
    },
  ];

  it("takes the provider thread's latest turn that has totals", () => {
    expect(cacheHitPercent(latestTurnTotals(turns, "ag"))).toBeCloseTo(98.437, 2);
    expect(latestTurnTotals(turns, "missing")).toBeNull();
  });
});
