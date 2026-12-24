import {
  MessageId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  ProviderInstanceId,
  RunId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  collectProjectionRunOutputs,
  jsonInputLength,
  turnItemGeneratedLength,
  unifiedDiffGeneratedLength,
} from "./agentThroughput";

const at = (iso: string) => DateTime.makeUnsafe(iso);

describe("unifiedDiffGeneratedLength", () => {
  it("counts only added and removed content lines in unified diffs", () => {
    const diff = [
      "--- a/src/foo.ts",
      "+++ b/src/foo.ts",
      "@@ -1,4 +1,4 @@",
      " const unchanged = 1;",
      "-const oldVal = 2;",
      "+const newVal = 3;",
      " export default 1;",
    ].join("\n");
    expect(unifiedDiffGeneratedLength(diff)).toBe(
      "const oldVal = 2;".length + "const newVal = 3;".length,
    );
  });

  it("falls back to raw length for non-diff text", () => {
    expect(unifiedDiffGeneratedLength("hello world")).toBe(11);
    expect(unifiedDiffGeneratedLength("")).toBe(0);
  });
});

describe("jsonInputLength", () => {
  it("measures nested tool call inputs without JSON.stringify", () => {
    const input = {
      path: "/a/b.ts",
      content: "export const x = 1;",
      overwrite: true,
      lines: [1, 2],
    };
    const expected =
      "path".length +
      3 +
      "/a/b.ts".length +
      "content".length +
      3 +
      "export const x = 1;".length +
      "overwrite".length +
      3 +
      4 +
      "lines".length +
      3 +
      1 +
      1;
    expect(jsonInputLength(input)).toBe(expected);
  });

  it("stays bounded on deeply nested or circular-like structures", () => {
    let deep: Record<string, unknown> = { leaf: "x" };
    for (let i = 0; i < 40; i += 1) deep = { nested: deep };
    expect(jsonInputLength(deep)).toBeGreaterThan(0);
  });
});

describe("turnItemGeneratedLength", () => {
  const base = {
    id: "item-1",
    threadId: "thread-1",
    runId: RunId.make("run-1"),
    nodeId: "node-1",
    providerTurnId: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: at("2026-12-09T10:00:00.000Z"),
    completedAt: at("2026-12-09T10:00:01.000Z"),
    updatedAt: at("2026-12-09T10:00:01.000Z"),
  };

  it("counts reasoning, plans, commands, edits, dynamic tools, todo lists, and subagent prompts", () => {
    expect(
      turnItemGeneratedLength({
        ...base,
        type: "reasoning",
        text: "thinking...",
        streaming: false,
      } as unknown as OrchestrationV2TurnItem),
    ).toBe(11);

    expect(
      turnItemGeneratedLength({
        ...base,
        type: "command_execution",
        input: "Preparing workspace",
      } as unknown as OrchestrationV2TurnItem),
    ).toBe(0);

    expect(
      turnItemGeneratedLength({
        ...base,
        type: "command_execution",
        input: "pnpm test",
        output: "a huge test output that should NOT be counted",
      } as unknown as OrchestrationV2TurnItem),
    ).toBe(9);

    expect(
      turnItemGeneratedLength({
        ...base,
        type: "file_change",
        fileName: "a.ts",
        oldStr: "foo",
        newStr: "barbaz",
      } as unknown as OrchestrationV2TurnItem),
    ).toBe(9);

    expect(
      turnItemGeneratedLength({
        ...base,
        type: "dynamic_tool",
        toolName: "write_file",
        input: { path: "a.ts", text: "hello" },
        output: "tool result ignored",
      } as unknown as OrchestrationV2TurnItem),
    ).toBe("path".length + 3 + "a.ts".length + "text".length + 3 + "hello".length);

    expect(
      turnItemGeneratedLength({
        ...base,
        type: "subagent",
        prompt: "investigate bug",
        promptOmitted: undefined,
      } as unknown as OrchestrationV2TurnItem),
    ).toBe(15);

    expect(
      turnItemGeneratedLength({
        ...base,
        type: "subagent",
        prompt: "omitted",
        promptOmitted: true,
      } as unknown as OrchestrationV2TurnItem),
    ).toBe(0);
  });
});

describe("collectProjectionRunOutputs", () => {
  it("captures running and recently-completed runs, deduplicates assistant messages, and flags age", () => {
    const freshRunId = RunId.make("run-fresh");
    const oldRunId = RunId.make("run-old");
    const recentCompletedRunId = RunId.make("run-recent-done");
    const ancientCompletedRunId = RunId.make("run-ancient-done");
    const msgId = MessageId.make("msg-1");

    const projection = {
      updatedAt: at("2026-12-09T10:00:20.000Z"),
      runs: [
        {
          id: freshRunId,
          providerInstanceId: ProviderInstanceId.make("claude"),
          status: "running",
          startedAt: at("2026-12-09T10:00:18.000Z"), // 2s old -> fresh
          completedAt: null,
        },
        {
          id: oldRunId,
          providerInstanceId: ProviderInstanceId.make("codex"),
          status: "running",
          startedAt: at("2026-12-09T10:00:05.000Z"), // 15s old -> pre-existing
          completedAt: null,
        },
        {
          id: recentCompletedRunId,
          providerInstanceId: ProviderInstanceId.make("claude"),
          status: "completed",
          startedAt: at("2026-12-09T10:00:19.000Z"),
          completedAt: at("2026-12-09T10:00:19.500Z"), // completed 0.5s ago -> drain it!
        },
        {
          id: ancientCompletedRunId,
          providerInstanceId: ProviderInstanceId.make("claude"),
          status: "completed",
          startedAt: at("2026-12-09T09:50:00.000Z"),
          completedAt: at("2026-12-09T09:51:00.000Z"), // old -> ignored
        },
      ],
      messages: [
        { id: msgId, runId: freshRunId, role: "assistant", text: "Hello world" }, // 11 chars
        { id: MessageId.make("msg-user"), runId: freshRunId, role: "user", text: "ignored user" },
        {
          id: MessageId.make("msg-done"),
          runId: recentCompletedRunId,
          role: "assistant",
          text: "Done!",
        }, // 5 chars
      ],
      turnItems: [
        // Mirror of msg-1 -> must NOT be double-counted.
        { type: "assistant_message", runId: freshRunId, messageId: msgId, text: "Hello world" },
        // Unmirrored assistant_message -> counted.
        {
          type: "assistant_message",
          runId: oldRunId,
          messageId: MessageId.make("msg-unmirrored"),
          text: "stream",
        }, // 6 chars
        { type: "reasoning", runId: freshRunId, text: "plan" }, // 4 chars
      ],
    } as unknown as OrchestrationV2ThreadProjection;

    const first = collectProjectionRunOutputs(projection);
    expect(first).toEqual([
      {
        runId: freshRunId,
        providerInstanceId: ProviderInstanceId.make("claude"),
        chars: 15,
        preExistingByAge: false,
      },
      {
        runId: oldRunId,
        providerInstanceId: ProviderInstanceId.make("codex"),
        chars: 6,
        preExistingByAge: true,
      },
      {
        runId: recentCompletedRunId,
        providerInstanceId: ProviderInstanceId.make("claude"),
        chars: 5,
        preExistingByAge: false,
      },
    ]);

    // WeakMap cache returns the exact same reference on unchanged projections.
    expect(collectProjectionRunOutputs(projection)).toBe(first);
  });
});
