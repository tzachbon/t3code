import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import {
  MicIcon,
  MicOffIcon,
  PhoneOffIcon,
  RotateCcwIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
} from "react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useComposerDraftStore } from "~/composerDraftStore";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";
import type { VoiceCallState } from "./voiceCall";
import { VoiceCharacter } from "./VoiceCharacter";
import {
  endVoice,
  mountVoiceDock,
  retryVoice,
  takeVoiceLaunch,
  toggleVoiceMute,
  toggleVoiceSilence,
  useVoiceIsAway,
  useVoiceIsHere,
  useVoiceSession,
} from "./voiceSession";

/** Clicking never takes the caret out of the message box. */
const keepFocus = (event: PointerEvent) => event.preventDefault();

const EDGE = 8;
const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** Puts the bubble's top left corner at a window position, inside its chat area. */
function moveBubble(bubble: HTMLElement, left: number, top: number) {
  const area = bubble.closest("[data-voice-dock]")?.parentElement?.getBoundingClientRect();
  if (!area) return;
  const inside = (space: number, size: number) => Math.max(EDGE, Math.min(space, size - EDGE));
  useVoiceSession.setState({
    spot: {
      right: inside(area.right - left - bubble.offsetWidth, area.width - bubble.offsetWidth),
      bottom: inside(area.bottom - top - bubble.offsetHeight, area.height - bubble.offsetHeight),
    },
  });
}

const resetSpot = () => useVoiceSession.setState({ spot: null });

/** Everything but the call's own buttons can be grabbed. */
const isControl = (target: EventTarget) =>
  target instanceof Element && target.closest("button:not([data-voice-move])") !== null;

/** A round button on the call's black surface, which stays black in every theme. */
function CallButton(props: {
  readonly label: string;
  readonly ends?: boolean;
  readonly onClick: () => void;
  readonly children: ReactElement;
}) {
  return (
    <SharedTooltipTrigger
      label={props.label}
      render={
        <button
          type="button"
          aria-label={props.label}
          onPointerDown={keepFocus}
          onClick={props.onClick}
          className={cn(
            "flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-white outline-none transition-colors focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-inset pointer-coarse:size-11 [&_svg]:size-4",
            props.ends ? "bg-destructive hover:bg-destructive/85" : "bg-white/15 hover:bg-white/25",
          )}
        />
      }
    >
      {props.children}
    </SharedTooltipTrigger>
  );
}

function usePhaseLabel(state: VoiceCallState): string {
  const gt = useGT();
  if (state.muted && state.phase !== "error" && state.phase !== "connecting") return gt`Muted`;
  switch (state.phase) {
    case "connecting":
      return gt`Connecting…`;
    case "listening":
      return gt({ context: "voice call status, the microphone is on" })`Listening`;
    case "working":
      return gt({ context: "voice call status, the agent is busy" })`Working`;
    case "speaking":
      return gt({ context: "voice call status, the agent talks" })`Speaking`;
    case "error":
      return state.problem === "microphone"
        ? gt`Your microphone isn’t available`
        : state.problem === "setup"
          ? gt`Voice needs Node.js and Codex on this PC`
          : state.problem === "codex"
            ? gt`Codex couldn’t start the call`
            : state.problem === "local"
              ? gt`The voice on this PC stopped working`
              : gt`The call was cut off`;
  }
}

/** The open call: the character, what is being said, and the call's buttons. */
function VoiceBubble() {
  const gt = useGT();
  const bubbleRef = useRef<HTMLElement>(null);
  const grabRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const state = useVoiceSession((session) => session.state);
  const call = useVoiceSession((session) => session.active?.call);
  const label = usePhaseLabel(state);

  // The bubble flies out of the message box's icon, and takes the focus of a keyboard start with it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- animates and focuses the bubble element once it is laid out
  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    const launch = bubble && takeVoiceLaunch();
    if (!launch) return;
    if (launch.byKeyboard)
      bubble.querySelector<HTMLElement>("button:not([data-voice-move])")?.focus();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const to = bubble.getBoundingClientRect();
    const x = launch.from.x + launch.from.width / 2 - (to.x + to.width / 2);
    const y = launch.from.y + launch.from.height / 2 - (to.y + to.height / 2);
    bubble.animate(
      [
        {
          transform: `translate(${x}px, ${y}px) scale(${launch.from.width / to.width})`,
          opacity: 0,
        },
        { opacity: 1, offset: 0.3 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }, []);

  const grab = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || isControl(event.target)) return;
    keepFocus(event);
    const box = event.currentTarget.getBoundingClientRect();
    grabRef.current = { x: event.clientX - box.x, y: event.clientY - box.y, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const drag = (event: PointerEvent<HTMLElement>) => {
    const from = grabRef.current;
    if (!from) return;
    const bubble = event.currentTarget;
    const box = bubble.getBoundingClientRect();
    // A click with a slightly unsteady hand is not a drag.
    from.moved ||= Math.hypot(event.clientX - box.x - from.x, event.clientY - box.y - from.y) > 4;
    if (from.moved) moveBubble(bubble, event.clientX - from.x, event.clientY - from.y);
  };
  const nudge = (event: KeyboardEvent) => {
    const arrow = ARROWS[event.key];
    const bubble = bubbleRef.current;
    if (!arrow || !bubble) return;
    event.preventDefault();
    const box = bubble.getBoundingClientRect();
    moveBubble(bubble, box.x + arrow[0] * 24, box.y + arrow[1] * 24);
  };

  if (!call) return null;
  const failed = state.phase === "error";
  const words = failed
    ? (state.problem === "codex" || state.problem === "local") && state.detail
    : state.caption?.text;
  return (
    <section
      ref={bubbleRef}
      aria-label={gt`Voice call`}
      onPointerDown={grab}
      onPointerMove={drag}
      onLostPointerCapture={() => (grabRef.current = null)}
      onDoubleClick={(event) => {
        if (!isControl(event.target)) resetSpot();
      }}
      className="pointer-events-auto flex w-52 cursor-grab touch-none select-none active:cursor-grabbing flex-col items-center overflow-hidden rounded-3xl bg-black pb-3 text-white shadow-xl ring-1 ring-white/15"
    >
      <button
        type="button"
        data-voice-move
        aria-label={gt`Move the call with the arrow keys`}
        onKeyDown={nudge}
        className="w-full cursor-[inherit] rounded-t-3xl outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-inset"
      >
        <VoiceCharacter
          state={state}
          levels={call.levels}
          className="h-40 w-full mask-b-from-65%"
        />
      </button>
      {/* One size for every state, so nothing moves while words come and go. */}
      <div className="flex h-20 w-full flex-col gap-1 px-4">
        <p role="status" className="shrink-0 text-center text-xs font-medium text-white/75">
          {label}
        </p>
        {/* Fills from the top, then keeps the newest words in view. Not centered: growing lines would slide. */}
        <div className="flex min-h-0 flex-1 flex-col-reverse overflow-hidden">
          <p dir="auto" className="mb-auto text-start text-sm leading-5 wrap-anywhere">
            {words}
          </p>
        </div>
      </div>
      <div className="mt-3 flex gap-2">
        {failed ? (
          <CallButton label={gt`Try again`} onClick={retryVoice}>
            <RotateCcwIcon />
          </CallButton>
        ) : (
          <>
            <CallButton
              label={state.muted ? gt`Unmute microphone` : gt`Mute microphone`}
              onClick={toggleVoiceMute}
            >
              {state.muted ? <MicOffIcon /> : <MicIcon />}
            </CallButton>
            <CallButton
              label={state.silenced ? gt`Unmute agent’s voice` : gt`Mute agent’s voice`}
              onClick={toggleVoiceSilence}
            >
              {state.silenced ? <VolumeXIcon /> : <Volume2Icon />}
            </CallButton>
          </>
        )}
        {failed ? (
          <CallButton label={gt`Close`} onClick={endVoice}>
            <XIcon />
          </CallButton>
        ) : (
          <CallButton label={gt`End call`} ends onClick={endVoice}>
            <PhoneOffIcon />
          </CallButton>
        )}
      </div>
    </section>
  );
}

/** The call while its chat is off screen: which chat it is in, the way back, and the way out. */
function VoiceAway() {
  const gt = useGT();
  const navigate = useNavigate();
  const active = useVoiceSession((session) => session.active);
  const label = usePhaseLabel(useVoiceSession((session) => session.state));
  if (!active) return null;
  return (
    <section
      aria-label={gt`Voice call`}
      className="pointer-events-auto flex max-w-72 items-center gap-1 rounded-full bg-black p-1 text-white shadow-xl ring-1 ring-white/15"
    >
      <button
        type="button"
        onClick={() =>
          void navigate(
            active.draftId && useComposerDraftStore.getState().getDraftSession(active.draftId)
              ? { to: "/draft/$draftId", params: { draftId: active.draftId } }
              : {
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(active.ref),
                },
          )
        }
        className="min-w-0 cursor-pointer rounded-full px-3 py-1 text-start outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-inset"
      >
        <span role="status" className="block text-xs text-white/75">
          {label}
        </span>
        <span className="block truncate text-sm">
          <T>
            Back to <Var>{active.title}</Var>
          </T>
        </span>
      </button>
      <CallButton label={gt`End call`} ends onClick={endVoice}>
        <PhoneOffIcon />
      </CallButton>
    </section>
  );
}

/**
 * The call over one chat, `bottom` pixels up so it clears the message box. It stands beside the
 * message column where the window has room, and over the column's end where it has not, until the
 * user drags it somewhere else in the chat area.
 */
export function VoiceDock(props: {
  readonly threadRef: ScopedThreadRef;
  readonly bottom: number;
  /** False for a side chat, which shares the screen with the chat it belongs to. */
  readonly main: boolean;
}) {
  const { main } = props;
  const key = scopedThreadKey(props.threadRef);
  const here = useVoiceIsHere(key);
  const away = useVoiceIsAway("chat") && main;
  const spot = useVoiceSession((session) => session.spot);
  const moved = here ? spot : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the app-wide call which chats are on screen
  useEffect(() => mountVoiceDock({ key, main }), [key, main]);

  if (!here && !away) return null;
  return (
    <div
      data-voice-dock
      className={cn(
        "pointer-events-none absolute @container",
        moved ? "inset-0" : "chat-scroll-to-bottom",
        // Above the message box when it can lie over it: dragged there, or in a small new chat.
        moved || props.bottom === 0 ? "z-30" : "z-20",
      )}
      style={moved ? undefined : { bottom: props.bottom }}
    >
      <div className={cn(!moved && "relative mx-auto w-full max-w-(--chat-content-max-width)")}>
        <div
          // Kept inside by the style itself, so a smaller window pushes it back into view.
          style={
            moved
              ? {
                  right: `max(${EDGE}px, min(${moved.right}px, 100% - 13rem - ${EDGE}px))`,
                  bottom: `max(${EDGE}px, min(${moved.bottom}px, 100% - 18.75rem - ${EDGE}px))`,
                }
              : undefined
          }
          className={cn(
            "absolute",
            !moved &&
              "bottom-2 end-[max(calc(-1*var(--beside)),calc((100%-100cqw)/2+0.75rem))] @max-[40rem]:bottom-11",
            !moved && (here ? "[--beside:13.75rem]" : "[--beside:0px]"),
          )}
        >
          {here ? <VoiceBubble /> : <VoiceAway />}
        </div>
      </div>
    </div>
  );
}

/** Keeps a call visible on pages without a chat, such as Settings. */
export function VoiceAwayHost() {
  return useVoiceIsAway("app") ? (
    <div className="fixed end-4 bottom-4 z-50">
      <VoiceAway />
    </div>
  ) : null;
}
