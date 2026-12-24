import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import {
  startVoice,
  useVoiceEngine,
  useVoiceHost,
  useVoiceIsAway,
  useVoiceIsHere,
} from "./voiceSession";
import { VoiceWaveIcon } from "./VoiceWaveIcon";

/**
 * Starts a call from the message box. During the call the icon is out in the bubble, and its
 * place stays empty so nothing else in the row moves.
 */
export function VoiceButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly title: string;
}) {
  const gt = useGT();
  const host = useVoiceHost();
  const here = useVoiceIsHere(scopedThreadKey(props.threadRef));
  const away = useVoiceIsAway("chat");
  const [moving, setMoving] = useState(false);
  const [engine] = useVoiceEngine();
  if (host === null || (engine === "codex" && host.codexInstanceId === null)) return null;
  return (
    <SharedTooltipTrigger
      label={gt`Talk to this chat`}
      render={
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Talk to this chat`}
          className={cn("shrink-0", (here || away) && "invisible")}
          onPointerDown={(event) => event.preventDefault()}
          onPointerEnter={() => setMoving(true)}
          onPointerLeave={() => setMoving(false)}
          onFocus={() => setMoving(true)}
          onBlur={() => setMoving(false)}
          onClick={(event) => {
            setMoving(false);
            startVoice(props.threadRef, props.title, host, {
              from: event.currentTarget.getBoundingClientRect(),
              byKeyboard: event.detail === 0,
            });
          }}
        />
      }
    >
      <VoiceWaveIcon moving={moving} />
    </SharedTooltipTrigger>
  );
}
