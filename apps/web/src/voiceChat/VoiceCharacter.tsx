import { useEffect, useEffectEvent, useRef } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { observeResize } from "~/lib/observeResize";
import { createFigure, type FigureEngine, type FigureState } from "./particleFigure";
import type { VoiceCall, VoiceCallState } from "./voiceCall";

const FIGURE: Record<VoiceCallState["phase"], FigureState> = {
  connecting: "idle",
  listening: "listening",
  working: "thinking",
  speaking: "speaking",
  error: "error",
};

/** The character. It listens with the user's voice and speaks with the agent's. */
export function VoiceCharacter(props: {
  readonly state: VoiceCallState;
  readonly levels: VoiceCall["levels"];
  readonly className?: string;
}) {
  const { levels } = props;
  const figure: FigureState =
    props.state.muted && props.state.phase === "listening" ? "asleep" : FIGURE[props.state.phase];
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<FigureEngine | null>(null);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");

  const show = useEffectEvent(() => engineRef.current?.setState(figure));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the WebGL figure on the canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine: FigureEngine | null = createFigure(canvas, {
      reduced,
      pointer: { current: { x: 0, y: 0, on: false } },
      level: () => Math.max(levels.heard, levels.spoken),
    });
    if (!engine) return;
    engineRef.current = engine;
    const place = () => {
      // Not the bounding box, which is tiny while the bubble is still flying out of its icon.
      const { clientWidth: width, clientHeight: height } = canvas;
      // Head and shoulders: the figure is taller than the view, whose mask fades the chest out.
      if (width && height) engine.setFrame(width, height, width / 2, height * 0.64, height * 0.5);
    };
    place();
    show();
    const stop = observeResize(canvas, place);
    return () => {
      stop();
      engine.destroy();
      engineRef.current = null;
    };
  }, [levels, reduced]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- passes the call's phase to the WebGL figure
  useEffect(() => {
    engineRef.current?.setState(figure);
  }, [figure]);

  return <canvas ref={canvasRef} aria-hidden className={props.className} />;
}
