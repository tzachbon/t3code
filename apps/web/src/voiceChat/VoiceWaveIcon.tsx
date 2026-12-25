import { useEffect, useRef } from "react";

import { WAVE_BARS } from "./waveBars";

const SIZE = 28;
const GRAINS_PER_BAR = 90;

/** A steady pseudo-random 0..1, so the icon looks the same every time. */
const noise = (seed: number) => {
  const value = Math.sin(seed * 12.9898) * 43758.5453;
  return value - Math.floor(value);
};

/** Grains in the shape of a sound wave. They move only while `moving`. */
export function VoiceWaveIcon({ moving }: { readonly moving: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- draws on a canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const scale = Math.max(2, window.devicePixelRatio || 1);
    canvas.width = canvas.height = SIZE * scale;
    context.scale(scale, scale);
    const draw = (time: number) => {
      context.clearRect(0, 0, SIZE, SIZE);
      context.fillStyle = getComputedStyle(canvas).color;
      WAVE_BARS.forEach((height, bar) => {
        const beat = time === 0 ? 1 : 0.72 + 0.38 * Math.sin(time / 190 + bar * 1.7);
        const half = Math.min(13, height * 12 * beat);
        const count = Math.round(GRAINS_PER_BAR * (0.35 + height * 0.65));
        for (let grain = 0; grain < count; grain++) {
          const seed = bar * 97 + grain;
          const across = noise(seed + 0.3) + noise(seed + 0.6) - 1;
          const along = ((grain + noise(seed)) / count) * 2 - 1;
          const drift = time === 0 ? 0 : Math.sin(time / 260 + seed) * 0.3;
          context.globalAlpha = 0.7 + 0.3 * noise(seed + 0.9);
          context.beginPath();
          context.arc(
            SIZE / 2 + (bar - 2) * 5.2 + across * 1.2 + drift,
            SIZE / 2 + along * half,
            0.45 + 0.3 * noise(seed + 0.2),
            0,
            Math.PI * 2,
          );
          context.fill();
        }
      });
    };
    if (!moving || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      draw(0);
      // A theme change recolors the still icon.
      const theme = new MutationObserver(() => draw(0));
      theme.observe(document.documentElement, { attributeFilter: ["class", "style"] });
      return () => theme.disconnect();
    }
    const first = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      draw(Math.max(1, now - first));
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [moving]);

  return <canvas ref={canvasRef} aria-hidden className="size-5 text-(--control-icon-color)" />;
}
