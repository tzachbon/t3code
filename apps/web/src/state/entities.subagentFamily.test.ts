import { threadKey } from "@t3tools/client-runtime/state/entities";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { makeThreadFixture } from "../test-fixtures";
import { childThreadFamilyAtomFamily } from "./entities";

const state = vi.hoisted(
  () => ({ threads: null, family: null, shell: null }) as Record<string, any>,
);
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- these modules open connections on import
vi.mock(import("./threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    threadFamilies: { ...actual.threadFamilies, familyAtom: () => state.family },
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      environmentThreadsAtom: () => state.threads,
      quietThreadShellAtom: () => Atom.make(null),
    },
  };
});
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- these modules open connections on import
vi.mock(import("./shell"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentShell: { ...actual.environmentShell, stateAtom: () => state.shell },
  };
});

const thread = (id: string, parent: string | null, title = id, sideChat = false) =>
  makeThreadFixture({
    id: ThreadId.make(id),
    title,
    lineage: {
      rootThreadId: ThreadId.make("root"),
      parentThreadId: parent === null ? null : ThreadId.make(parent),
      relationshipToParent: parent === null ? null : sideChat ? "fork" : "subagent",
      ...(sideChat ? { sideChat } : {}),
    },
  }).source;

it("lists side chats and the finished subagents the shell leaves out, until they are removed", () => {
  const root = thread("root", null);
  state.threads = Atom.make<ReadonlyArray<OrchestrationV2ThreadShell>>([
    root,
    thread("live", "root", "newer title"),
    thread("chat", "root", "side chat", true),
  ]);
  state.family = Atom.make(
    AsyncResult.success({
      snapshotSequence: 5,
      threads: [root, thread("live", "root"), thread("done", "root"), thread("nested", "done")],
    }),
  );
  state.shell = Atom.make(AsyncResult.success({ removedAt: new Map<ThreadId, number>() }));
  const registry = AtomRegistry.make();
  const { environmentId } = makeThreadFixture();
  const atom = childThreadFamilyAtomFamily(threadKey({ environmentId, threadId: root.id }));
  const release = registry.mount(atom);
  const titles = () => registry.get(atom).map((shell) => shell.title);
  expect(titles()).toEqual(["newer title", "side chat", "done", "nested"]);

  const before = registry.get(atom);
  registry.set(state.shell, AsyncResult.success({ removedAt: new Map() }));
  expect(registry.get(atom), "an unchanged family keeps its array").toBe(before);

  registry.set(
    state.shell,
    AsyncResult.success({ removedAt: new Map([[ThreadId.make("done"), 6]]) }),
  );
  expect(titles()).toEqual(["newer title", "side chat", "nested"]);
  release();
});
