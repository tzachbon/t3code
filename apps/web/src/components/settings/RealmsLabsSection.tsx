import { T, useGT } from "gt-react";
import {
  BellOffIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  LayersIcon,
  PinIcon,
  PlusIcon,
  RocketIcon,
  SearchIcon,
} from "lucide-react";

import { cn } from "../../lib/utils";
import { updateRealmData, useRealmDataStore } from "../../realmDataStore";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useUpdateScopedSettings } from "./useScopedSettings";

const PREVIEW_META = {
  apiServer: "api-server · 2m",
  webApp: "web-app · 6m",
  ossCli: "oss-cli · 14m",
} as const;

function MiniSectionHeader(props: {
  readonly label: string;
  readonly count?: string;
  readonly expanded?: boolean;
}) {
  const expanded = props.expanded ?? true;
  return (
    <div className="flex items-center justify-between gap-1 px-1 py-0.5 text-3xs font-medium text-sidebar-muted-foreground">
      <span className="flex items-center gap-1 truncate">
        {expanded ? (
          <ChevronDownIcon aria-hidden className="size-2.5 shrink-0" />
        ) : (
          <ChevronRightIcon aria-hidden className="size-2.5 shrink-0" />
        )}
        <span className="truncate">{props.label}</span>
      </span>
      {props.count ? <span className="tabular-nums opacity-80">{props.count}</span> : null}
    </div>
  );
}

function MiniResizeDivider() {
  return (
    <div aria-hidden className="my-1 flex items-center justify-center">
      <div className="h-px flex-1 bg-sidebar-border/80" />
      <div className="mx-1.5 h-1 w-5 rounded-full bg-sidebar-border" />
      <div className="h-px flex-1 bg-sidebar-border/80" />
    </div>
  );
}

function SidebarLabsPreview(props: {
  readonly realmsEnabled: boolean;
  readonly virtualFoldersEnabled: boolean;
}) {
  const gt = useGT();
  const modeLabel =
    props.realmsEnabled && props.virtualFoldersEnabled
      ? gt`Realms + Folders`
      : props.realmsEnabled
        ? gt`Realms only`
        : props.virtualFoldersEnabled
          ? gt`Folders only`
          : gt`Standard sidebar`;

  return (
    <div data-testid="realms-labs-preview" className="px-4 py-3.5 sm:px-5">
      <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-muted/20 p-3.5 sm:flex-row sm:items-start">
        <div
          aria-label={gt`Sidebar layout preview`}
          className="flex w-full shrink-0 flex-col rounded-lg border border-sidebar-border bg-sidebar p-2 text-2xs text-sidebar-foreground shadow-xs sm:w-64"
        >
          <div className="mb-1.5 flex items-center justify-between gap-1.5 px-1">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md bg-accent/45 px-2 py-1 text-3xs text-sidebar-muted-foreground">
              <SearchIcon aria-hidden className="size-2.5 shrink-0" />
              <span className="truncate">
                <T>Search threads…</T>
              </span>
            </div>
            <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-accent/45 text-sidebar-muted-foreground">
              <PlusIcon aria-hidden className="size-2.5" />
            </span>
          </div>

          {props.realmsEnabled ? (
            <>
              <div className="flex flex-col gap-0.5">
                <MiniSectionHeader label={gt`Realms`} />
                <div className="flex items-center justify-between rounded-md px-1.5 py-0.5 text-sidebar-muted-foreground">
                  <span className="truncate">
                    <T>All projects</T>
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-md bg-accent px-1.5 py-1 font-medium text-accent-foreground">
                  <span className="flex items-center gap-1.5 truncate">
                    <LayersIcon aria-hidden className="size-3 shrink-0" />
                    <span className="truncate">
                      <T>Work</T>
                    </span>
                  </span>
                  <span className="text-3xs text-sidebar-muted-foreground">3</span>
                </div>
                <div className="flex items-center justify-between rounded-md px-1.5 py-0.5 text-sidebar-muted-foreground">
                  <span className="flex items-center gap-1.5 truncate">
                    <LayersIcon aria-hidden className="size-3 shrink-0 opacity-70" />
                    <span className="truncate">OSS</span>
                  </span>
                  <span className="inline-flex items-center gap-1 text-3xs tabular-nums">
                    <span className="size-1.5 rounded-full bg-info" />2
                  </span>
                </div>
              </div>
              {props.virtualFoldersEnabled ? (
                <MiniResizeDivider />
              ) : (
                <div className="my-1.5 h-px bg-sidebar-border/70" />
              )}
            </>
          ) : null}

          <div className="flex flex-col gap-0.5">
            <MiniSectionHeader label={gt({ context: "sidebar section" })`Pinned`} />
            <div className="flex items-center gap-1.5 rounded-md px-1.5 py-1">
              <PinIcon aria-hidden className="size-2.5 shrink-0 text-sidebar-muted-foreground" />
              <span className="truncate font-medium">
                <T>Fix auth refresh</T>
              </span>
            </div>
          </div>

          {props.virtualFoldersEnabled ? (
            <>
              <MiniResizeDivider />
              <div className="flex flex-col gap-0.5">
                <MiniSectionHeader label={gt`Virtual Folders`} />
                <div className="flex items-center justify-between gap-1 rounded-md px-1.5 py-1">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ChevronDownIcon
                      aria-hidden
                      className="size-2.5 shrink-0 text-sidebar-muted-foreground"
                    />
                    <RocketIcon
                      aria-hidden
                      className="size-3 shrink-0"
                      style={{ color: "#6366f1" }}
                    />
                    <span className="truncate font-medium">
                      <T>Core</T>
                    </span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-3xs tabular-nums text-sidebar-muted-foreground">
                    <span className="inline-flex items-center gap-0.5">
                      <span className="size-1.5 rounded-full bg-warning" />1
                    </span>
                    <span className="inline-flex items-center gap-0.5">
                      <span className="size-1.5 rounded-full bg-info" />2
                    </span>
                  </span>
                </div>
                <div className="ml-2.5 flex flex-col gap-0.5 border-l border-sidebar-border/70 pl-2">
                  <div className="flex items-center justify-between gap-1 rounded-md px-1.5 py-0.5 text-sidebar-foreground/90">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <ChevronDownIcon
                        aria-hidden
                        className="size-2.5 shrink-0 text-sidebar-muted-foreground"
                      />
                      <FolderIcon
                        aria-hidden
                        className="size-3 shrink-0 text-sidebar-muted-foreground"
                      />
                      <span className="truncate font-medium">api-server</span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-0.5 text-3xs tabular-nums text-sidebar-muted-foreground">
                      <span className="size-1.5 rounded-full bg-warning" />1
                    </span>
                  </div>
                  <div className="ml-2.5 border-l border-sidebar-border/70 pl-2">
                    <div className="flex items-center justify-between gap-1.5 rounded-md bg-accent/70 px-1.5 py-0.5">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="size-1.5 shrink-0 rounded-full bg-warning" />
                        <span className="truncate font-medium">
                          <T>Migrate OAuth tokens</T>
                        </span>
                      </span>
                      <span className="shrink-0 text-3xs tabular-nums text-sidebar-muted-foreground">
                        2m
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-1 rounded-md px-1.5 py-0.5 text-sidebar-muted-foreground">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ChevronRightIcon aria-hidden className="size-2.5 shrink-0" />
                    <FolderIcon aria-hidden className="size-3 shrink-0" />
                    <span className="truncate">web-app</span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-3xs tabular-nums">
                    <span className="size-1.5 rounded-full bg-info" />2
                  </span>
                </div>
              </div>

              <MiniResizeDivider />

              <div className="flex flex-col gap-0.5">
                <MiniSectionHeader label={gt`Inbox`} count="1" />
                <div className="flex flex-col gap-0.5 rounded-md bg-accent/70 px-1.5 py-1">
                  <div className="flex items-center gap-1.5">
                    <span className="size-1.5 shrink-0 rounded-full bg-warning" />
                    <span className="truncate font-medium">
                      <T>Migrate OAuth tokens</T>
                    </span>
                  </div>
                  <span className="truncate pl-3 text-3xs text-sidebar-muted-foreground">
                    {PREVIEW_META.apiServer}
                  </span>
                </div>
                <div className="flex items-center justify-between px-2 py-0.5 text-3xs">
                  <span className="flex items-center gap-1.5">
                    <span className="size-1.5 rounded-full bg-info" />
                    <T>Working</T>
                  </span>
                  <span className="tabular-nums text-sidebar-muted-foreground">2</span>
                </div>
                <div className="flex items-center justify-between px-2 py-0.5 text-3xs text-sidebar-muted-foreground/80">
                  <T>Settled</T>
                  <span className="tabular-nums">12</span>
                </div>
              </div>
            </>
          ) : (
            <div className="mt-1.5 flex flex-col gap-0.5">
              <MiniSectionHeader label={gt({ context: "sidebar section" })`Active`} />
              <div className="flex flex-col gap-0.5 rounded-md bg-accent/70 px-1.5 py-1">
                <div className="flex items-center gap-1.5">
                  <span className="size-1.5 shrink-0 rounded-full bg-warning" />
                  <span className="truncate font-medium">
                    <T>Migrate OAuth tokens</T>
                  </span>
                </div>
                <span className="truncate pl-3 text-3xs text-sidebar-muted-foreground">
                  {PREVIEW_META.apiServer}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 rounded-md px-1.5 py-1">
                <div className="flex items-center gap-1.5">
                  <span className="size-1.5 shrink-0 rounded-full bg-info" />
                  <span className="truncate">
                    <T>Polish mobile layout</T>
                  </span>
                </div>
                <span className="truncate pl-3 text-3xs text-sidebar-muted-foreground">
                  {PREVIEW_META.webApp}
                </span>
              </div>
              {!props.realmsEnabled ? (
                <div className="flex flex-col gap-0.5 rounded-md px-1.5 py-1">
                  <div className="flex items-center gap-1.5">
                    <span className="size-1.5 shrink-0 rounded-full bg-success" />
                    <span className="truncate">
                      <T>Fix CI cache</T>
                    </span>
                  </div>
                  <span className="truncate pl-3 text-3xs text-sidebar-muted-foreground">
                    {PREVIEW_META.ossCli}
                  </span>
                </div>
              ) : null}
              <div className="mt-1 border-t border-sidebar-border/60 pt-1">
                <MiniSectionHeader
                  label={gt({ context: "sidebar section" })`Settled`}
                  count="12"
                  expanded={false}
                />
              </div>
            </div>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2 pt-0.5">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                "inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-medium",
                props.realmsEnabled || props.virtualFoldersEnabled
                  ? "bg-primary/12 text-primary"
                  : "bg-muted text-muted-foreground",
              )}
            >
              {modeLabel}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {props.realmsEnabled && props.virtualFoldersEnabled ? (
              <T>
                Switch isolated Realms at the top, browse nested Folders in the middle, and triage
                live thread status in the docked Activity pane.
              </T>
            ) : props.realmsEnabled ? (
              <T>
                Filter the standard sidebar by Realm, silence background Realms, and jump back to
                each Realm's last active thread automatically.
              </T>
            ) : props.virtualFoldersEnabled ? (
              <T>
                Group all projects into nested virtual folders with custom icons, colors, recursive
                status counts, drag &amp; drop, and resizable panes.
              </T>
            ) : (
              <T>
                Default T3 Code sidebar showing Pinned, Active, and Settled threads across all
                projects. Enable either option above to preview its layout.
              </T>
            )}
          </p>
          <ul className="flex flex-col gap-1 text-2xs text-muted-foreground">
            {props.realmsEnabled ? (
              <li className="flex items-center gap-1.5">
                <BellOffIcon aria-hidden className="size-3 shrink-0 text-foreground/70" />
                <span>
                  <T>Notifications from inactive Realms are silenced.</T>
                </span>
              </li>
            ) : null}
            {props.virtualFoldersEnabled ? (
              <li className="flex items-center gap-1.5">
                <FolderIcon aria-hidden className="size-3 shrink-0 text-foreground/70" />
                <span>
                  <T>
                    Drag projects or folders to reorganize, or right-click to customize icons and
                    colors.
                  </T>
                </span>
              </li>
            ) : null}
          </ul>
        </div>
      </div>
    </div>
  );
}

export function RealmsLabsSection() {
  const searchableSetting = useSearchableSetting();
  const realmsEnabled = useRealmDataStore((data) => data.realmsEnabled);
  const virtualFoldersEnabled = useRealmDataStore((data) => data.virtualFoldersEnabled);
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();

  return (
    <>
      <SettingsRow
        {...searchableSetting("realms")}
        devicePreference
        description={gt`Organize projects into isolated workspaces (Realms) that silence notifications from other Realms and restore your last thread when switching.`}
        control={
          <Switch
            checked={realmsEnabled}
            onCheckedChange={(checked) => updateRealmData({ realmsEnabled: Boolean(checked) })}
            aria-label={gt`Realms`}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("virtual-folders")}
        devicePreference
        description={gt`Organize projects and active threads in nested Virtual Folders above the standard Inbox, Working, Snoozed, and Settled view. Enabling this disables Boring sidebar.`}
        control={
          <Switch
            checked={virtualFoldersEnabled}
            onCheckedChange={(checked) => {
              const enabled = Boolean(checked);
              updateRealmData({ virtualFoldersEnabled: enabled });
              if (enabled) updateSettings({ boringSidebarEnabled: false });
            }}
            aria-label={gt`Virtual project folders`}
          />
        }
      />
      <SidebarLabsPreview
        realmsEnabled={realmsEnabled}
        virtualFoldersEnabled={virtualFoldersEnabled}
      />
    </>
  );
}
