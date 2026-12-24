import { expect, it } from "vite-plus/test";

import { childThreadTree, openSideChatsUnder } from "./SidebarNestedSubagents";

const child = (
  id: string,
  parentThreadId: string,
  minute: number,
  extra: { settled?: boolean; sideChat?: boolean } = {},
) =>
  ({
    id,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
    settledOverride: extra.settled ? "settled" : null,
    lineage: { parentThreadId, sideChat: extra.sideChat },
  }) as unknown as Parameters<typeof childThreadTree>[1][number];

it("puts side chats first and settles a child only with everything under it", () => {
  const tree = childThreadTree("root", [
    child("chat", "root", 1, { sideChat: true }),
    child("older", "root", 2),
    child("lead", "root", 3, { settled: true }),
    child("done", "root", 4, { settled: true }),
    child("done child", "done", 5, { settled: true }),
    child("working child", "lead", 6),
    child("stray", "elsewhere", 7),
  ]);
  const shape = (nodes: typeof tree): unknown[] =>
    nodes.map((node) => [node.shell.id, node.settled, shape(node.children)]);
  expect(shape(tree)).toEqual([
    ["chat", false, []],
    ["done", true, [["done child", true, []]]],
    ["lead", false, [["working child", false, []]]],
    ["older", false, []],
  ]);
});

it("finds the side chats still open under a thread, at any depth", () => {
  const open = openSideChatsUnder("root", [
    child("chat", "root", 1, { sideChat: true }),
    child("settled chat", "root", 2, { sideChat: true, settled: true }),
    child("agent", "root", 3, { settled: true }),
    child("nested chat", "agent", 4, { sideChat: true }),
    child("other chat", "elsewhere", 5, { sideChat: true }),
  ]);
  expect(open.map((shell) => shell.id)).toEqual(["chat", "nested chat"]);
});
