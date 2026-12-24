import { useAtomValue } from "@effect/atom-react";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ScrollArea } from "../ui/scroll-area";
import { UsageLimitsSection } from "./UsageLimits";

const NO_HIDDEN = new Set<never>();
// ponytail: fixed 60 s poll of every connected environment; make it a setting if anyone asks.
const REFRESH_MS = 60_000;

/** Right-panel tab showing the same limits as the Usage page, kept fresh while open. */
export function UsageLimitsPanel() {
  const gt = useGT();
  const [now, setNow] = useState(() => Date.now());
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const tick = useEffectEvent(() => {
    void Promise.allSettled(
      Array.from(presentations, ([environmentId, presentation]) =>
        presentation.connection.phase === "connected" && presentation.serverConfig !== null
          ? refreshUsageLimits(
              environmentId,
              () => refreshProviders({ environmentId, input: { limitsOnly: true, fresh: false } }),
              true,
            )
          : undefined,
      ),
    ).then(() => setNow(Date.now()));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- interval timer refreshing limits while the tab is mounted
  useEffect(() => {
    tick();
    const id = setInterval(tick, REFRESH_MS);
    return () => clearInterval(id);
  }, []);

  return (
    <ScrollArea className="min-h-0 flex-1" observeContent aria-label={gt`Usage limits`}>
      <div className="p-3">
        <UsageLimitsSection selectedEnvironmentIds={null} hiddenProviders={NO_HIDDEN} now={now} />
      </div>
    </ScrollArea>
  );
}
