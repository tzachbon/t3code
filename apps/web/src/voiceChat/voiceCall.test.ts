import { expect, it } from "vite-plus/test";

import { chatNews, type VoiceChatSnapshot } from "./voiceCall";

const chat = (change: Partial<VoiceChatSnapshot>): VoiceChatSnapshot => ({
  title: "Chat",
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
