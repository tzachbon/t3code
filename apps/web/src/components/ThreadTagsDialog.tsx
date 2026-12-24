import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, TagIcon } from "lucide-react";
import { useState } from "react";
import { create } from "zustand";

import { useVisibleThreadShells } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { ThreadTagChip } from "./sidebar/ThreadTags";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { toastManager } from "./ui/toast";

type Thread = Pick<EnvironmentThreadShell, "environmentId" | "id">;

const useRequest = create<{ thread: Thread | null }>(() => ({ thread: null }));

export function openThreadTagsDialog(thread: Thread) {
  useRequest.setState({ thread: { environmentId: thread.environmentId, id: thread.id } });
}

function close() {
  useRequest.setState({ thread: null });
}

export function ThreadTagsDialogHost() {
  const thread = useRequest((state) => state.thread);
  return thread ? <ThreadTagsDialog thread={thread} /> : null;
}

/** Adds or removes one tag on one thread, and says so when the server refuses. */
export function useSetThreadTag() {
  const gt = useGT();
  const m = useMessages();
  const setTag = useOrchestrationCommand(threadEnvironment.setTag, { reportFailure: false });
  return async (thread: Thread, tag: string, tagged: boolean) => {
    const result = await setTag({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, tag, tagged },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`The tag could not be saved`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt`Check the connection and try again.`,
      });
    }
  };
}

/** Adds and removes one thread's tags. Each change saves at once, so there is nothing to submit. */
function ThreadTagsDialog({ thread }: { thread: Thread }) {
  const gt = useGT();
  const shells = useVisibleThreadShells();
  const live = shells.find(
    (candidate) => candidate.environmentId === thread.environmentId && candidate.id === thread.id,
  );
  const tags = live?.tags ?? [];
  const known = [...new Set(shells.flatMap((candidate) => candidate.tags ?? []))].toSorted((a, b) =>
    a.localeCompare(b),
  );
  const [name, setName] = useState("");
  const setThreadTag = useSetThreadTag();
  const apply = (tag: string, tagged: boolean) => setThreadTag(thread, tag, tagged);

  const typed = name.trim();
  const query = typed.toLowerCase();
  const listed = known.filter((tag) => tag.toLowerCase().includes(query));
  // Tags match by exact spelling, so typing a known tag in another case still picks that tag.
  const existing = known.find((tag) => tag.toLowerCase() === query);

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (!typed) return;
            const tag = existing ?? typed.slice(0, 64);
            if (!tags.includes(tag)) void apply(tag, true);
            setName("");
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                <TagIcon className="size-4" />
                <T>Tags</T>
              </span>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <Input
              aria-label={gt`Tag name`}
              autoFocus
              placeholder={gt`Add a tag`}
              value={name}
              maxLength={64}
              onChange={(event) => setName(event.target.value)}
            />
            {listed.length > 0 ? (
              <div className="mt-3 flex max-h-72 flex-col overflow-y-auto">
                {listed.map((tag) => {
                  const tagged = tags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      aria-pressed={tagged}
                      onClick={() => void apply(tag, !tagged)}
                      className="flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent"
                    >
                      <span className="flex size-4 shrink-0 items-center justify-center">
                        {tagged ? <CheckIcon className="size-4" /> : null}
                      </span>
                      <ThreadTagChip tag={tag} />
                    </button>
                  );
                })}
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            {typed && !existing ? (
              <Button type="submit" variant="outline">
                <T>Add tag</T>
              </Button>
            ) : null}
            <Button type="button" onClick={close}>
              <T>Done</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
