import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowRun } from "@t3tools/contracts/workflow";
import { describe, expect, it } from "vite-plus/test";

import { flowEdges, flowRows, fromT3Run, parseSwarmRun, swarmFolders } from "./workflowFlow";

const log = (...events: ReadonlyArray<object | string>) =>
  events.map((event) => (typeof event === "string" ? event : JSON.stringify(event))).join("\n");

it("reads a srulik graph run: models, rounds, fan-out, parent steps, skipped and pending", () => {
  const run = parseSwarmRun(
    "run/run.jsonl",
    log(
      {
        t: 1,
        type: "spec",
        name: "task",
        nodes: ["size", "review", "fix", "merge", "recap"],
        inputs: { request: "Fix it\nmore" },
      },
      { t: 2, type: "dispatch", node: "size", index: 0, taskType: "agent" },
      {
        t: 3,
        type: "pick",
        node: "size",
        index: 0,
        provider: "codex",
        model: "gpt-x",
        effort: "high",
      },
      { t: 5, type: "result", node: "size", index: 0, summary: "small", model: "gpt-x" },
      { t: 6, type: "dispatch", node: "review", index: 0, taskType: "agent", round: 1 },
      { t: 6, type: "dispatch", node: "review", index: 1, taskType: "agent", round: 1 },
      { t: 7, type: "result", node: "review", index: 0, round: 1 },
      { t: 8, type: "failed", node: "review", index: 1, round: 1, reason: "timeout", final: true },
      { t: 9, type: "dispatch", node: "fix", index: 0, taskType: "parent", round: 2 },
      { t: 10, type: "skipped", node: "merge", reason: "when false" },
      "not json",
    ),
  );
  expect(run.title).toBe("task: Fix it");
  expect(run.status).toBe("waiting");
  expect(
    run.steps.map((step) => [step.name, step.status, step.instance, step.round, step.model]),
  ).toEqual([
    ["size", "done", undefined, undefined, "gpt-x"],
    ["review", "done", 1, undefined, undefined],
    ["review", "failed", 2, undefined, undefined],
    ["fix", "you", undefined, 2, undefined],
    ["merge", "skipped", undefined, undefined, undefined],
    ["recap", "pending", undefined, undefined, undefined],
  ]);
  expect(run.steps[0]).toMatchObject({
    effort: "high",
    summary: "small",
    startedAt: 2,
    endedAt: 5,
  });
  expect(run.steps[2]?.summary).toBe("timeout");
});

it("marks a srulik run done once it logs its end", () => {
  const run = parseSwarmRun(
    "r",
    log({ t: 1, type: "spec", name: "g", nodes: [] }, { t: 4, type: "end", state: "done" }),
  );
  expect(run).toMatchObject({ status: "done", startedAt: 1, endedAt: 4 });
});

it("ignores malformed activity timestamps on discovered workflow logs", () => {
  const run = parseSwarmRun(
    "bad",
    log({ type: "spec", nodes: ["plan"], t: "bad" }, { type: "dispatch", node: "plan", t: 1e20 }),
  );
  expect(run.updatedAt).toBeNull();
});

it("maps a T3 workflow run and its steps", () => {
  const base = {
    runId: "r1",
    workflow: "release",
    version: 1,
    title: "",
    status: "waiting",
    detail: null,
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    startedAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T10:01:00.000Z",
    endedAt: null,
  } satisfies WorkflowRun;
  const step = {
    attempts: 1,
    detail: null,
    threadId: null,
    environmentId: null,
    result: null,
    said: null,
    startedAt: "2026-12-20T10:00:00.000Z",
    endedAt: null,
  };
  const run = fromT3Run(base, {
    run: base,
    references: [],
    steps: [
      {
        ...step,
        name: "notes",
        kind: "agent",
        status: "completed",
        threadId: "t9",
        said: "3 fixes",
      },
      { ...step, name: "ship", kind: "ask", status: "running" },
    ],
  });
  expect(flowEdges(run)).toEqual([["notes#0", "ship#1"]]);
  expect(run).toMatchObject({ source: "t3", title: "release", status: "waiting" });
  expect(run.steps.map((s) => [s.name, s.status, s.threadId, s.summary])).toEqual([
    ["notes", "done", "t9", "3 fixes"],
    ["ship", "you", undefined, undefined],
  ]);
});

describe("swarmFolders", () => {
  const env = "env" as EnvironmentId;
  const shell = (
    title: string,
    at: number,
    extra: { worktreePath?: string; projectId?: string } = {},
  ) => ({
    environmentId: env,
    projectId: extra.projectId ?? "p1",
    worktreePath: extra.worktreePath ?? null,
    title,
    updatedAt: new Date(at).toISOString(),
  });
  it("lists each thread folder once, newest thread first, skipping threads with no known folder", () => {
    const folders = swarmFolders(
      [
        shell("old", 1, { worktreePath: "C:/wt/a" }),
        shell("newest", 9, { worktreePath: "C:/wt/a" }),
        shell("project", 5),
        shell("other worktree", 3, { worktreePath: "C:/wt/b" }),
        shell("no project", 7, { projectId: "gone" }),
      ],
      new Map([["env:p1", "C:/repo"]]),
    );
    expect(folders.map((folder) => [folder.threadTitle, folder.root])).toEqual([
      ["newest", "C:/wt/a"],
      ["project", "C:/repo"],
      ["other worktree", "C:/wt/b"],
    ]);
    expect(
      swarmFolders(
        [shell("a", 2, { worktreePath: "x" }), shell("b", 1)],
        new Map([["env:p1", "r"]]),
      ),
    ).toHaveLength(2);
  });
});

it("connects admitted items, ordered work and the right review rounds", () => {
  const run = parseSwarmRun(
    "graph",
    log(
      {
        type: "spec",
        nodes: ["review", "fix", "ship"],
        edges: { fix: ["review"], ship: ["fix"] },
        loops: { checks: { nodes: ["review", "fix"], max_rounds: 4 } },
      },
      { type: "admit", node: "review", items: [{ item: "A" }, { item: "B" }] },
      {
        type: "admit",
        node: "fix",
        items: [
          { item: { id: "one", title: "First" }, src: { node: "review", index: 1 } },
          { item: { id: "two", after: ["one"] }, src: { node: "review", index: 0 } },
        ],
      },
      { type: "round", loop: "checks", round: 2 },
      { type: "dispatch", node: "review", round: 2 },
      { type: "admit", node: "fix", round: 2, count: 0, items: [] },
      { type: "loop-exit", loop: "checks", reason: "clean" },
    ),
  );
  expect(run.loops).toEqual([{ name: "checks", max: 4, round: 2, exit: "clean" }]);
  expect(run.steps.find((step) => step.key === "fix#0.r1")).toMatchObject({
    label: "First",
    status: "pending",
  });
  expect(flowRows(run).map(({ group }) => group.map((step) => step.key))).toEqual([
    ["review#0.r1", "review#1.r1"],
    ["fix#0.r1", "fix#1.r1"],
    ["review#0.r2"],
    ["fix#0.r2"],
    ["ship#pending"],
  ]);
  expect(flowEdges(run).toSorted()).toEqual(
    [
      ["review#1.r1", "fix#0.r1"],
      ["review#0.r1", "fix#1.r1"],
      ["fix#0.r1", "fix#1.r1"],
      ["review#0.r2", "fix#0.r2"],
      ["fix#0.r2", "ship#pending"],
    ].toSorted(),
  );
});
