import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { Liveline, type HoverPoint, type SeriesEndpoint } from "liveline";
import { memo, useContext, useEffect, useEffectEvent, useRef, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useTheme } from "../../hooks/useTheme";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import {
  activeThroughputThreadsAtom,
  hasPendingSettledOutputs,
  readActiveRunOutputs,
} from "../../state/agentThroughput";
import {
  type Harness,
  type HarnessThroughput,
  type RunOutput,
  rateAt,
  ThroughputSampler,
} from "../../state/agentThroughput.logic";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SidebarGroup } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { SidebarProviderEntry } from "./SidebarThreadRow";

const SAMPLE_SECS = 1;
const WINDOW_SECS = 60;
/** Time constant of the exponential smoothing; a burst fades over roughly 3x this. */
const SMOOTHING_SECS = 4;

const EXPANDED_KEY = "t3code:sidebar:agent-output-expanded";

const EMPTY_DATA: never[] = [];
const EMPTY_THROUGHPUT: ReadonlyArray<HarnessThroughput<ChartHarness>> = [];
const CHART_PADDING = { top: 8, right: 32, bottom: 8, left: 4 } as const;

const compactFormatterCache = new Map<string, Intl.NumberFormat>();
function compactFormatterFor(locale: string | undefined): Intl.NumberFormat {
  const key = locale ?? "";
  let formatter = compactFormatterCache.get(key);
  if (formatter === undefined) {
    formatter = new Intl.NumberFormat(locale, {
      notation: "compact",
      maximumFractionDigits: 1,
    });
    compactFormatterCache.set(key, formatter);
  }
  return formatter;
}

const HARNESS_COLORS: Readonly<Record<string, string>> = {
  claudeAgent: "#d97757",
  cursor: "#a855f7",
  opencode: "#eab308",
};
const FALLBACK_COLORS = ["#14b8a6", "#ec4899", "#84cc16", "#f97316", "#06b6d4", "#8b5cf6"];

function fallbackColor(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return FALLBACK_COLORS[Math.abs(hash) % FALLBACK_COLORS.length]!;
}

/** The provider entry carries what `ProviderInstanceIcon` needs to draw the harness logo. */
type ChartHarness = Harness & { readonly provider: SidebarProviderEntry | undefined };

interface MarkerSlot {
  readonly el: HTMLElement;
  x: number;
  y: number;
  alpha: number;
}

/** Positions line-end logo badges imperatively every animation frame while skipping unchanged DOM writes. */
class EndpointMarkerController {
  private readonly slots = new Map<string, MarkerSlot>();

  register(id: string, el: HTMLElement): () => void {
    this.slots.set(id, { el, x: Number.NaN, y: Number.NaN, alpha: 0 });
    return () => {
      this.slots.delete(id);
    };
  }

  place = (endpoints: ReadonlyArray<SeriesEndpoint>): void => {
    for (const [id, slot] of this.slots) {
      let endpoint: SeriesEndpoint | undefined;
      for (let i = 0; i < endpoints.length; i += 1) {
        if (endpoints[i]!.id === id) {
          endpoint = endpoints[i];
          break;
        }
      }
      const nextAlpha = endpoint === undefined ? 0 : Math.round(endpoint.alpha * 100) / 100;
      if (slot.alpha !== nextAlpha) {
        slot.alpha = nextAlpha;
        slot.el.style.opacity = String(nextAlpha);
      }
      if (endpoint !== undefined) {
        const nextX = Math.round(endpoint.x * 4) / 4;
        const nextY = Math.round(endpoint.y * 4) / 4;
        if (slot.x !== nextX || slot.y !== nextY) {
          slot.x = nextX;
          slot.y = nextY;
          slot.el.style.transform = `translate3d(${nextX}px, ${nextY}px, 0) translate(-50%, -50%)`;
        }
      }
    }
  };
}

/** One harness per driver; each ACP registry agent is its own harness. */
function resolveHarness(
  output: RunOutput,
  providerEntries: ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>,
): ChartHarness {
  const entry = providerEntries.get(output.environmentId)?.get(output.providerInstanceId);
  if (entry === undefined) {
    return {
      id: output.providerInstanceId,
      label: output.providerInstanceId,
      provider: undefined,
    };
  }
  const id = entry.acpRegistryAgentId ?? entry.driverKind;
  return {
    id,
    provider: entry,
    label:
      entry.acpRegistryAgentId === undefined
        ? (PROVIDER_DISPLAY_NAMES[entry.driverKind] ?? entry.displayName)
        : entry.displayName,
  };
}

function harnessColor(harness: ChartHarness, theme: "light" | "dark"): string {
  if (harness.provider?.accentColor !== undefined) return harness.provider.accentColor;
  // Codex is monochrome like its logo; black flips to white so it stays visible on a dark sidebar.
  if (harness.id === "codex") return theme === "dark" ? "#ffffff" : "#000000";
  return HARNESS_COLORS[harness.id] ?? fallbackColor(harness.id);
}

function HarnessLogo(props: { harness: ChartHarness }) {
  const { provider, label } = props.harness;
  if (provider === undefined) return <span className="text-muted-foreground">{label}</span>;
  return (
    <ProviderInstanceIcon
      driverKind={provider.driverKind}
      displayName={provider.displayName}
      acpRegistryAgentId={provider.acpRegistryAgentId}
      acpRegistryIconUrl={provider.acpRegistryIconUrl}
      iconClassName="size-3.5"
    />
  );
}

function HarnessEndMarker(props: {
  harness: ChartHarness;
  color: string;
  controller: EndpointMarkerController;
}) {
  const { controller } = props;
  const harnessId = props.harness.id;
  const attachRef = (el: HTMLSpanElement | null) =>
    el === null ? undefined : controller.register(harnessId, el);

  return (
    <span
      ref={attachRef}
      className="pointer-events-none absolute top-0 left-0 flex rounded-full border bg-sidebar p-0.5 opacity-0 will-change-transform"
      style={{ borderColor: props.color }}
    >
      <HarnessLogo harness={props.harness} />
    </span>
  );
}

function useHarnessThroughput(
  providerEntries: ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>,
): ReadonlyArray<HarnessThroughput<ChartHarness>> {
  const activeThreads = useAtomValue(activeThroughputThreadsAtom);
  const registry = useContext(RegistryContext);
  const [throughput, setThroughput] =
    useState<ReadonlyArray<HarnessThroughput<ChartHarness>>>(EMPTY_THROUGHPUT);
  const [sampler] = useState(
    () =>
      new ThroughputSampler<ChartHarness>({
        sampleSecs: SAMPLE_SECS,
        windowSecs: WINDOW_SECS,
        smoothingSecs: SMOOTHING_SECS,
      }),
  );
  // Only the very first sample after mount should baseline already-running threads as pre-existing.
  const isInitialMountRef = useRef(true);

  const sample = useEffectEvent((forcePreExisting: boolean) => {
    const outputs = readActiveRunOutputs(registry, activeThreads, { forcePreExisting });
    const next = sampler.sample(
      outputs,
      (output) => resolveHarness(output, providerEntries),
      Date.now() / 1000,
    );
    setThroughput((prev) => (next.length === 0 && prev.length === 0 ? prev : next));
  });

  const shouldPoll =
    activeThreads.length > 0 || throughput.length > 0 || hasPendingSettledOutputs();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- demand-driven sampling timer: runs only while agents are active or decaying, zero timers when idle
  useEffect(() => {
    const forcePreExisting = isInitialMountRef.current;
    isInitialMountRef.current = false;
    if (!shouldPoll) return;
    sample(forcePreExisting);
    const interval = setInterval(() => sample(false), SAMPLE_SECS * 1000);
    return () => clearInterval(interval);
  }, [shouldPoll]);

  return throughput;
}

export const SidebarAgentThroughput = memo(function SidebarAgentThroughput(props: {
  providerEntries: ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>;
}) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const compact = compactFormatterFor(useFormattingLocale());
  const throughput = useHarnessThroughput(props.providerEntries);
  const [markerController] = useState(() => new EndpointMarkerController());
  // Liveline hides its own tooltip below 300px wide, so the legend doubles as the hover readout.
  const [hover, setHover] = useState<{ time: number; secsAgo: number } | null>(null);
  const [expanded, setExpanded] = useLocalStorage(EXPANDED_KEY, true, Schema.Boolean);
  const activeHover = throughput.length === 0 || !expanded ? null : hover;

  const windowTokens = throughput.reduce((sum, harness) => sum + harness.windowTokens, 0);
  const series = throughput.map((harness) => ({
    id: harness.id,
    color: harnessColor(harness, resolvedTheme),
    data: harness.points as { time: number; value: number }[],
    value: harness.value,
  }));

  // Skip negative grid ticks introduced by Liveline's bottom y-axis margin.
  const formatValue = (value: number) =>
    value < -0.5 ? "" : compact.format(Math.max(0, Math.round(value)));

  // Liveline invokes onHover every animation frame (60-120Hz); bail out unless the readout changes.
  const handleHover = (point: HoverPoint | null) => {
    if (point === null) {
      setHover((prev) => (prev === null ? prev : null));
      return;
    }
    const time = Math.round(point.time * 5) / 5;
    const secsAgo = Math.max(0, Math.round(Date.now() / 1000 - point.time));
    setHover((prev) =>
      prev !== null && prev.time === time && prev.secsAgo === secsAgo ? prev : { time, secsAgo },
    );
  };

  return (
    <SidebarGroup className="shrink-0" data-slot="sidebar-agent-throughput">
      <div className="mx-0.5">
        <CollapsibleSectionHeader
          expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          accessory={
            <span className="font-normal tabular-nums">
              {activeHover === null
                ? gt`${{ tokens: compact.format(Math.round(windowTokens)) }} tok in 60s`
                : gt`${{ secs: activeHover.secsAgo }}s ago`}
            </span>
          }
        >
          {gt({ context: "sidebar section" })`Agent output`}
        </CollapsibleSectionHeader>
      </div>
      {expanded ? (
        <div className="relative h-28">
          {throughput.length === 0 ? (
            <div className="relative flex h-full items-center justify-center px-2">
              <div className="pointer-events-none absolute inset-x-2 border-border/50 border-t border-dashed" />
              <span className="relative bg-sidebar px-2 text-muted-foreground/70 text-xs">
                {gt`No agents streaming`}
              </span>
            </div>
          ) : (
            <>
              <Liveline
                data={EMPTY_DATA}
                value={0}
                series={series}
                theme={resolvedTheme}
                window={WINDOW_SECS}
                scrub
                seriesToggle={false}
                onSeriesEndpoints={markerController.place}
                formatValue={formatValue}
                onHover={handleHover}
                emptyText={gt`No agents streaming`}
                padding={CHART_PADDING}
              />
              {throughput.map((harness) => (
                <HarnessEndMarker
                  key={harness.id}
                  harness={harness}
                  color={harnessColor(harness, resolvedTheme)}
                  controller={markerController}
                />
              ))}
              <ul className="absolute top-1 left-1 flex flex-col gap-0.5 rounded-md bg-sidebar/80 px-1.5 py-1 text-xs backdrop-blur-sm">
                {throughput.map((harness) => (
                  <li key={harness.id} className="flex items-center gap-1">
                    <Tooltip>
                      <TooltipTrigger render={<span className="inline-flex" />}>
                        <HarnessLogo harness={harness} />
                      </TooltipTrigger>
                      <TooltipPopup>{harness.label}</TooltipPopup>
                    </Tooltip>
                    {/* The rate takes the line's color, tying each logo to its line. */}
                    <span
                      className="tabular-nums"
                      style={{ color: harnessColor(harness, resolvedTheme) }}
                    >
                      {gt`${{ rate: Math.round(activeHover === null ? harness.value : rateAt(harness.points, activeHover.time)) }} tok/s`}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : null}
    </SidebarGroup>
  );
});
