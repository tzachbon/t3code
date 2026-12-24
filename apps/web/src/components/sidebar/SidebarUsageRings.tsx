import { useAtomValue } from "@effect/atom-react";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  type LimitPool,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { memo, useEffect, useState } from "react";

import { environmentPresentations } from "../../state/presentation";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ClaudeAI, OpenAI } from "../Icons";
import { providerClients } from "../settings/providerDriverMeta";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";

// Lucide's own grid and circle (24 units, r=10, stroke 2), drawn at the footer's icon size, so
// the ring matches the circle icon beside it exactly.
const SIZE = 24;
const STROKE = 2;
const LOGO = 12;
const RADIUS = 10;
const CENTER = SIZE / 2;
/** Degrees left empty at 3 and 9 o'clock so the two halves read as separate meters. */
const GAP_DEG = 14;
const HALF = Math.PI * RADIUS * ((180 - GAP_DEG) / 180);

interface UsageSummary {
  readonly driver: LimitPool["driver"];
  readonly label: string;
  readonly displayName: string;
  readonly accentColor: string | undefined;
  readonly session: LimitPoolWindow | undefined;
  readonly weekly: LimitPoolWindow | undefined;
}

/** Antigravity reports Gemini and third-party pools side by side; only Gemini's is its own. */
function relevantWindows(pool: LimitPool): readonly LimitPoolWindow[] {
  const windows = displayLimitWindows(pool);
  if (pool.driver !== "antigravity") return windows;
  const gemini = windows.filter(
    (window) =>
      window.id.toLowerCase().startsWith("gemini") ||
      window.label.toLowerCase().startsWith("gemini"),
  );
  return gemini.length > 0 ? gemini : windows;
}

function summarize(pool: LimitPool): UsageSummary | null {
  const windows = relevantWindows(pool);
  const session = windows.find((window) => window.kind === "session");
  const weekly = windows.find((window) => window.kind === "weekly");
  if (!session && !weekly) return null;
  const label = providerClients.get(pool.driver)?.label ?? String(pool.driver);
  const account = pool.accounts[0];
  return {
    driver: pool.driver,
    label,
    displayName: account?.displayName ?? label,
    accentColor: account?.accentColor,
    session,
    weekly,
  };
}

/** Providers with a session or weekly limit, recomputed live; `now` ticks once a minute. */
export function useSidebarUsage(): {
  readonly summaries: readonly UsageSummary[];
  readonly now: number;
} {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a minute timer keeps reset countdowns current while mounted
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const summaries = collectLimitPools(collectLimitAccounts(presentations), now).flatMap((pool) => {
    const summary = summarize(pool);
    return summary ? [summary] : [];
  });
  return { summaries, now };
}

/** Half-circle arc starting at 9 o'clock, going over the top (`top`) or under the bottom. */
function halfPath(top: boolean): string {
  const offset = (GAP_DEG / 2) * (Math.PI / 180);
  const startAngle = Math.PI - offset;
  const endAngle = offset;
  const y = (angle: number) => CENTER + (top ? -1 : 1) * RADIUS * Math.sin(angle);
  const x = (angle: number) => CENTER + RADIUS * Math.cos(angle);
  return `M ${x(startAngle)} ${y(startAngle)} A ${RADIUS} ${RADIUS} 0 0 ${top ? 1 : 0} ${x(endAngle)} ${y(endAngle)}`;
}

const TOP = halfPath(true);
const BOTTOM = halfPath(false);

function Half({ d, remaining }: { readonly d: string; readonly remaining: number | null }) {
  const filled = remaining === null ? 0 : (Math.max(0, Math.min(100, remaining)) / 100) * HALF;
  return (
    <>
      <path d={d} fill="none" stroke="currentColor" strokeOpacity={0.25} strokeWidth={STROKE} />
      {filled > 0 ? (
        <path
          d={d}
          fill="none"
          stroke="currentColor"
          strokeWidth={STROKE}
          strokeDasharray={`${filled} ${HALF}`}
        />
      ) : null}
    </>
  );
}

function Row({
  name,
  window,
  now,
}: {
  readonly name: string;
  readonly window: LimitPoolWindow | undefined;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  if (!window) return null;
  const reset = window.members
    .map((member) => member.window)
    .filter((candidate) => candidate.resetsAt !== undefined)
    .sort((a, b) => Date.parse(a.resetsAt ?? "") - Date.parse(b.resetsAt ?? ""))[0];
  const resetText = reset ? formatResetsIn(reset, now, m, "in") : null;
  return (
    <div className="tabular-nums">
      {name} · {gt`${{ remaining: Math.round(window.remainingPercent) }}% left`}
      {resetText ? <span className="text-muted-foreground"> · {resetText}</span> : null}
    </div>
  );
}

const LOGO_AT = (SIZE - LOGO) / 2;

/**
 * Single-colour marks nested in the ring's own svg, so they take the footer's icon colour and
 * hover like the lucide icons beside them. Antigravity's bundled mark is a downscaled PNG, so it
 * gets Gemini's spark as a vector instead (the ring shows Gemini's limits).
 */
function ProviderMark({ summary }: { readonly summary: UsageSummary }) {
  const box = { x: LOGO_AT, y: LOGO_AT, width: LOGO, height: LOGO };
  switch (summary.driver) {
    case "claudeAgent":
      return <ClaudeAI {...box} className="fill-current" />;
    case "codex":
      return <OpenAI {...box} className="fill-current" />;
    case "antigravity":
      return (
        <svg {...box} viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 0C12 6.627 17.373 12 24 12C17.373 12 12 17.373 12 24C12 17.373 6.627 12 0 12C6.627 12 12 6.627 12 0Z" />
        </svg>
      );
    default:
      return (
        <foreignObject {...box}>
          <ProviderInstanceIcon
            driverKind={summary.driver}
            displayName={summary.displayName}
            showBadge={false}
            className="size-3 grayscale"
            iconClassName="size-3"
          />
        </foreignObject>
      );
  }
}

const UsageRing = memo(function UsageRing({
  summary,
  now,
  onOpen,
}: {
  readonly summary: UsageSummary;
  readonly now: number;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const { session, weekly } = summary;
  return (
    <SharedTooltipTrigger
      side="top"
      label={
        <div className="flex flex-col gap-0.5 text-left">
          <div className="font-medium">{summary.label}</div>
          <Row name={gt`Session`} window={session} now={now} />
          <Row name={gt`Weekly`} window={weekly} now={now} />
        </div>
      }
      render={
        <SidebarMenuButton
          aria-label={gt`${{ provider: summary.label }} usage`}
          onClick={onOpen}
          size="icon"
        />
      }
    >
      <svg aria-hidden viewBox={`0 0 ${SIZE} ${SIZE}`} className="size-4">
        <Half d={TOP} remaining={session ? session.remainingPercent : null} />
        <Half d={BOTTOM} remaining={weekly ? weekly.remainingPercent : null} />
        <ProviderMark summary={summary} />
      </svg>
    </SharedTooltipTrigger>
  );
});

/** ChatGPT-style meters: the top half is the session window, the bottom half the weekly one. */
export const SidebarUsageRings = memo(function SidebarUsageRings({
  summaries,
  now,
}: {
  readonly summaries: readonly UsageSummary[];
  readonly now: number;
}) {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  if (summaries.length === 0) return null;
  const openUsage = () => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/usage" });
  };
  return (
    <>
      {summaries.map((summary) => (
        <SidebarMenuItem key={summary.driver} className="shrink-0">
          <UsageRing summary={summary} now={now} onOpen={openUsage} />
        </SidebarMenuItem>
      ))}
    </>
  );
});
