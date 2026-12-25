import { expect, it } from "vite-plus/test";

import { chatNews, describeChat, voicePrompt, type VoiceChatSnapshot } from "./voiceCall";
import { describeActivity } from "./voiceSession";

const chat = (change: Partial<VoiceChatSnapshot>): VoiceChatSnapshot => ({
  title: "Chat",
  agent: "Claude, model Opus 5.6",
  project: "shop",
  branch: null,
  activity: [],
  busy: false,
  waitingFor: null,
  ended: null,
  messages: [{ id: "old", role: "assistant", text: "Old reply" }],
  ...change,
});
const replied = [
  { id: "old", role: "assistant" as const, text: "Old reply" },
  { id: "new", role: "assistant" as const, text: "Tests pass" },
];

it("reports a finished reply once, even when its text landed before the run ended", () => {
  const working = chat({ busy: true, messages: replied });
  const done = chat({ messages: replied });
  expect(chatNews(chat({ busy: true }), working, "old")).toBeNull();
  expect(chatNews(working, done, "old")).toContain("Tests pass");
  expect(chatNews(working, done, "new")).toBeNull();
});

it("reports a needed approval and an error, but not a stop the user asked for", () => {
  const working = chat({ busy: true });
  expect(chatNews(working, chat({ busy: true, waitingFor: "approval" }), "old")).toContain(
    "approve",
  );
  expect(chatNews(working, chat({ ended: "failed" }), "old")).toContain("error");
  expect(chatNews(working, chat({ ended: "stopped", messages: replied }), "old")).toBeNull();
});

it("tells the voice whose voice it is and what the chat is doing", () => {
  const now = chat({ busy: true, activity: ["Edited cart.ts"] });
  expect(voicePrompt(now)).toContain("Claude, model Opus 5.6");
  expect(describeChat(now)).toMatch(
    /^State: Working now\.[^]*shop[^]*Edited cart\.ts[^]*Old reply/,
  );
  expect(describeChat(chat({ messages: [] }))).toContain("no messages yet");
});

it("sums up only the newest run, and never a command line", () => {
  const item = (runId: string, fields: object) => ({ runId, status: "completed", ...fields });
  const activity = describeActivity({
    runs: [{ id: "one" }, { id: "two" }],
    runtimeRequests: [{ id: "ask", status: "pending" }],
    plans: [
      { kind: "todo_list", runId: "two", steps: [{ status: "running", text: "Fix the cart" }] },
    ],
    subagents: [{ status: "running", title: "Reviewer", prompt: "Review it" }],
    turnItems: [
      item("one", { type: "file_change", fileName: "old.ts" }),
      item("two", { type: "file_change", fileName: "cart.ts" }),
      item("two", { type: "command_execution", input: "curl -H token=secret", status: "failed" }),
      item("two", {
        type: "user_input_request",
        requestId: "ask",
        questions: [{ question: "Which shop?" }],
      }),
    ],
  } as unknown as Parameters<typeof describeActivity>[0]);
  expect(activity).toEqual([
    "Question on screen: Which shop?",
    "Plan, running: Fix the cart",
    "Helper at work: Reviewer",
    "Edited cart.ts",
    "Ran a command (curl), which failed",
  ]);
});
