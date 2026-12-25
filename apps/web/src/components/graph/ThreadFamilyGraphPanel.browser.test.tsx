import { RegistryContext } from "@effect/atom-react";
import { EMPTY_SHELL_STATE } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";
import { environmentShell } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { makeThreadFixture } from "../../test-fixtures";
import { sidebarProviderEntriesAtom } from "../Sidebar";
import { ThreadFamilyGraphPanel } from "./ThreadFamilyGraphPanel";

const environmentId = EnvironmentId.make("local");
const thread = (
  id: string,
  kind: "fork" | "subagent" | "side" | null,
  extra: Parameters<typeof makeThreadFixture>[0] = {},
) =>
  makeThreadFixture({
    environmentId,
    id: ThreadId.make(id),
    title: id,
    lineage: {
      rootThreadId: ThreadId.make("Main chat"),
      parentThreadId: kind === null ? null : ThreadId.make("Main chat"),
      relationshipToParent: kind === "side" ? "fork" : kind,
      ...(kind === "side" ? { sideChat: true } : {}),
    },
    ...extra,
  });
const root = thread("Main chat", null);
const children = [
  thread("Working agent", "subagent"),
  thread("Finished agent", "subagent", { settledOverride: "settled" }),
  thread("Side question", "side"),
];
const threadRef = { environmentId, threadId: root.id };

it("leads with side chats and keeps settled subagents behind a count", async () => {
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(environmentThreadShells.visibleThreadShellsAtom, [root, children[0]!]),
      // The panel's own reads work from the shell. Its live stream has no server here, so it is
      // never started.
      [
        environmentShell.stateAtom(environmentId),
        AsyncResult.success({
          ...EMPTY_SHELL_STATE,
          snapshot: Option.some({
            schemaVersion: 1,
            snapshotSequence: 1,
            projects: [],
            threads: [root, ...children].map((shell) => shell.source),
            archivedThreads: [],
          }),
        }),
        { skipInitialRun: true },
      ],
      Atom.initialValue(sidebarProviderEntriesAtom, new Map()),
    ],
  });
  await using stack = new AsyncDisposableStack();
  stack.defer(() => registry.dispose());
  const screen = stack.use(
    await render(
      <RegistryContext value={registry}>
        <div className="flex h-96 w-80 flex-col bg-background">
          <ThreadFamilyGraphPanel threadRef={threadRef} />
        </div>
      </RegistryContext>,
    ),
  );
  const titles = () =>
    [...screen.container.querySelectorAll(".line-clamp-2")].map((el) => el.textContent);
  expect(titles()).toEqual(["Main chat", "Side question", "Working agent"]);
  await userEvent.click(page.getByRole("button", { name: "1 settled" }));
  expect(titles()).toEqual(["Main chat", "Side question", "Working agent", "Finished agent"]);
});
