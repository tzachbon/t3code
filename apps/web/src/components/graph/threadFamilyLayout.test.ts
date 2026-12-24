import { expect, it } from "vite-plus/test";

import {
  buildThreadFamily,
  familySize,
  type FamilyNode,
  type FamilyThread,
} from "./threadFamilyLayout";

const thread = (
  id: string,
  parent: string | null,
  relationship: "fork" | "subagent" | null = null,
  extra: { sideChat?: boolean; root?: string; at?: number; settled?: boolean } = {},
): FamilyThread => ({
  id,
  title: id,
  updatedAt: new Date(extra.at ?? 0).toISOString(),
  settledOverride: extra.settled ? "settled" : null,
  lineage: {
    parentThreadId: parent,
    relationshipToParent: relationship,
    rootThreadId: extra.root ?? "root",
    sideChat: extra.sideChat,
  },
});

const shape = (node: FamilyNode<FamilyThread>): unknown => [
  `${node.thread.id}:${node.kind}`,
  ...node.children.map(shape),
];

it("builds the whole family from any member, with each child's kind", () => {
  const tree = buildThreadFamily(
    [
      thread("root", null),
      thread("fork", "root", "fork"),
      thread("sub", "root", "subagent"),
      thread("side", "root", null, { sideChat: true }),
      thread("nested", "fork", "subagent"),
      thread("stranger", null, null, { root: "other" }),
    ],
    "nested",
  );
  expect(tree && shape(tree)).toEqual([
    "root:root",
    ["side:side-chat"],
    ["fork:fork", ["nested:subagent"]],
    ["sub:subagent"],
  ]);
  expect(tree && familySize(tree)).toBe(5);
});

it("hangs a thread whose parent is not loaded under the root", () => {
  const tree = buildThreadFamily(
    [thread("root", null), thread("orphan", "gone", "subagent")],
    "root",
  );
  expect(tree && shape(tree)).toEqual(["root:root", ["orphan:subagent"]]);
});

it("returns null for an unknown thread", () => {
  expect(buildThreadFamily([thread("root", null)], "missing")).toBeNull();
});

it("sorts siblings by kind, then by latest activity in their subtree", () => {
  const tree = buildThreadFamily(
    [
      thread("root", null),
      thread("old", "root", "fork", { at: 1 }),
      thread("busy-child", "old", "subagent", { at: 9 }),
      thread("mid", "root", "subagent", { at: 5 }),
      thread("new", "root", "fork", { at: 7 }),
    ],
    "root",
  );
  expect(tree && shape(tree)).toEqual([
    "root:root",
    ["old:fork", ["busy-child:subagent"]],
    ["new:fork"],
    ["mid:subagent"],
  ]);
});

it("settles a child only with everything under it, and never the open thread", () => {
  const threads = [
    thread("root", null),
    thread("done", "root", "subagent", { settled: true }),
    thread("lead", "root", "subagent", { settled: true }),
    thread("working", "lead", "subagent"),
    thread("fork", "root", "fork", { settled: true }),
  ];
  const settledIn = (focus: string) =>
    buildThreadFamily(threads, focus)
      ?.children.filter((node) => node.settled)
      .map((node) => node.thread.id);
  expect(settledIn("root")).toEqual(["done"]);
  expect(settledIn("done")).toEqual([]);
});
