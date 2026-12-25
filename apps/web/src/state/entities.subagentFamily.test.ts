import { EMPTY_SHELL_STATE } from "@t3tools/client-runtime/state/shell";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../test-fixtures";
import { childThreadFamilyAtomFamily } from "./entities";
import { environmentShell } from "./shell";
import { threadFamilies } from "./threads";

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
  const { environmentId } = makeThreadFixture();
  const root = thread("root", null);
  const inShell = [
    root,
    thread("live", "root", "newer title"),
    thread("chat", "root", "side chat", true),
  ];
  const family = [root, thread("live", "root"), thread("done", "root"), thread("nested", "done")];
  const atom = childThreadFamilyAtomFamily(threadKey({ environmentId, threadId: root.id }));
  const read = (removedAt: ReadonlyMap<ThreadId, number>) => {
    const registry = AtomRegistry.make({
      initialValues: [
        Atom.initialValue(
          threadFamilies.familyAtom(environmentId, root.id),
          AsyncResult.success({ snapshotSequence: 5, threads: family }),
        ),
        Atom.initialValue(
          environmentShell.stateAtom(environmentId),
          AsyncResult.success({
            ...EMPTY_SHELL_STATE,
            snapshot: Option.some({
              schemaVersion: 1,
              snapshotSequence: 5,
              projects: [],
              threads: inShell,
              archivedThreads: [],
            }),
            removedAt,
          }),
        ),
      ],
    });
    const rows = registry.get(atom);
    registry.dispose();
    return rows;
  };
  const titles = (rows: ReturnType<typeof read>) => rows.map((shell) => shell.title);

  const before = read(new Map());
  expect(titles(before)).toEqual(["newer title", "side chat", "done", "nested"]);
  expect(read(new Map()), "an unchanged family keeps its array").toBe(before);
  expect(titles(read(new Map([[ThreadId.make("done"), 6]])))).toEqual([
    "newer title",
    "side chat",
    "nested",
  ]);
});
