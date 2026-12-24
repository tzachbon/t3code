import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { cn } from "~/lib/utils";
import { resolveStorage } from "../../lib/storage";
import { PROJECT_ICON_COLORS } from "../../projectIconColors";

/** The tag the sidebar lists threads for, or null for every thread. Kept across reloads. */
export const useSidebarTagFilter = create<{ readonly tag: string | null }>()(
  persist(() => ({ tag: null as string | null }), {
    name: "t3code:sidebar-tag-filter:v1",
    storage: createJSONStorage(() =>
      resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
    ),
  }),
);

export function toggleSidebarTagFilter(tag: string) {
  useSidebarTagFilter.setState((state) => ({ tag: state.tag === tag ? null : tag }));
}

export function clearSidebarTagFilter() {
  useSidebarTagFilter.setState({ tag: null });
}

const TAG_COLORS = PROJECT_ICON_COLORS.filter((color) => color.value !== "gray");

/** The same tag gets the same color on every row and device. */
function tagColorClassName(tag: string): string {
  let hash = 0;
  for (const char of tag) hash = (hash * 31 + char.codePointAt(0)!) | 0;
  return TAG_COLORS[Math.abs(hash) % TAG_COLORS.length]!.className;
}

/** Tints like the project icon, so tags read as part of the row. */
export function ThreadTagChip(props: {
  readonly tag: string;
  readonly onClick?: () => void;
  readonly onClear?: () => void;
  readonly className?: string;
}) {
  const gt = useGT();
  const tint = { backgroundColor: "color-mix(in srgb, currentColor 16%, transparent)" };
  const chipClassName = cn(
    "inline-flex h-4 max-w-32 shrink-0 items-center rounded px-1.5 font-medium text-2xs leading-4",
    tagColorClassName(props.tag),
    props.className,
  );
  if (props.onClear) {
    return (
      <span className={cn(chipClassName, "h-6 gap-1 pr-0.5 text-xs")} style={tint}>
        <span className="truncate">{props.tag}</span>
        <button
          type="button"
          aria-label={gt`Show all tags`}
          className="inline-flex size-5 cursor-pointer items-center justify-center rounded hover:bg-current/15"
          onClick={props.onClear}
        >
          <XIcon className="size-3" />
        </button>
      </span>
    );
  }
  if (!props.onClick) {
    return (
      <span className={chipClassName} style={tint}>
        <span className="truncate">{props.tag}</span>
      </span>
    );
  }
  const onClick = props.onClick;
  return (
    <button
      type="button"
      aria-label={gt`Filter by tag ${{ tag: props.tag }}`}
      className={cn(chipClassName, "cursor-pointer hover:brightness-125")}
      style={tint}
      // The row selects and drags on pointer down; a tag only filters.
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        event.preventDefault();
        onClick();
      }}
    >
      <span className="truncate">{props.tag}</span>
    </button>
  );
}
