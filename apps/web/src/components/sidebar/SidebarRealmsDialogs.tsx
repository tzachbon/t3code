import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { ProjectIconColor } from "@t3tools/contracts";
import type { RealmConfig } from "../../lib/realmSchema";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, FolderIcon } from "lucide-react";
import { createElement, lazy, Suspense, useState } from "react";

import { partitionProjectsByRealmMembership } from "../../lib/realms";
import { cn } from "../../lib/utils";
import { PROJECT_ICON_COLORS, projectIconColorClassName } from "../../projectIconColors";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

// Mirrors ProjectFavicon.tsx: loads all Lucide icons lazily in one shared chunk on first use.
const LazyLucideFolderIcon = lazy(() =>
  import("../../lib/lucideIconByName").then(({ lucideIconByName }) => ({
    default: function LazyLucideFolderIcon(props: {
      readonly name: string;
      readonly className: string;
    }) {
      return createElement(lucideIconByName(props.name) ?? FolderIcon, {
        className: props.className,
      });
    },
  })),
);

const LazyFolderIconGrid = lazy(() =>
  Promise.all([import("../../projectIconOptions"), import("../../lib/lucideIconByName")]).then(
    ([{ filterProjectIconNames }, { lucideIconByName }]) => ({
      default: function LazyFolderIconGrid(props: {
        readonly query: string;
        readonly selectedIcon: string | null;
        readonly color: ProjectIconColor | null;
        readonly onSelect: (iconName: string | null) => void;
      }) {
        const filtered = filterProjectIconNames(props.query);
        const choices = props.query.trim().length === 0 ? ["folder", ...filtered] : filtered;
        const colorClassName = props.color ? projectIconColorClassName(props.color) : undefined;
        return (
          <div className="grid max-h-36 grid-cols-8 gap-1 overflow-y-auto rounded-md border border-border/60 p-1">
            {choices.map((iconName) => {
              const selected = (props.selectedIcon ?? "folder") === iconName;
              const IconComp =
                iconName === "folder" ? FolderIcon : (lucideIconByName(iconName) ?? FolderIcon);
              return (
                <button
                  key={iconName}
                  type="button"
                  aria-label={iconDisplayLabel(iconName)}
                  aria-pressed={selected}
                  onClick={() => props.onSelect(iconName === "folder" ? null : iconName)}
                  className={cn(
                    "flex size-8 cursor-pointer items-center justify-center rounded-md border transition-colors hover:bg-secondary/70",
                    selected
                      ? "border-ring bg-secondary text-foreground"
                      : "border-transparent text-muted-foreground",
                  )}
                >
                  <IconComp aria-hidden className={cn("size-4", colorClassName)} />
                </button>
              );
            })}
          </div>
        );
      },
    }),
  ),
);

function iconDisplayLabel(name: string): string {
  return name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function RealmFolderGlyph(props: {
  readonly icon?: string | null | undefined;
  readonly color?: ProjectIconColor | null | undefined;
  readonly className?: string;
}) {
  const colorClassName = props.color
    ? projectIconColorClassName(props.color)
    : "text-sidebar-muted-foreground";
  const glyphClassName = cn("size-3.5 shrink-0", colorClassName, props.className);
  if (!props.icon || props.icon === "folder") {
    return <FolderIcon aria-hidden className={glyphClassName} />;
  }
  return (
    <Suspense fallback={<FolderIcon aria-hidden className={glyphClassName} />}>
      <LazyLucideFolderIcon name={props.icon} className={glyphClassName} />
    </Suspense>
  );
}

export function RealmEditorDialog(props: {
  readonly open: boolean;
  readonly editingRealm: RealmConfig | null;
  readonly realms: ReadonlyArray<RealmConfig>;
  readonly initialProjectKeys: ReadonlyArray<string>;
  readonly projectGroups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (input: {
    readonly id?: string;
    readonly name: string;
    readonly projectKeys: ReadonlyArray<string>;
  }) => void;
  readonly onDelete?: ((realmId: string) => void) | undefined;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup>
        {/* Popup mounts per open so draft state resets cleanly without render-time sync. */}
        <RealmEditorBody
          editingRealm={props.editingRealm}
          realms={props.realms}
          initialProjectKeys={props.initialProjectKeys}
          projectGroups={props.projectGroups}
          onClose={() => props.onOpenChange(false)}
          onSave={props.onSave}
          onDelete={props.onDelete}
        />
      </DialogPopup>
    </Dialog>
  );
}

function RealmEditorBody(props: {
  readonly editingRealm: RealmConfig | null;
  readonly realms: ReadonlyArray<RealmConfig>;
  readonly initialProjectKeys: ReadonlyArray<string>;
  readonly projectGroups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly onClose: () => void;
  readonly onSave: (input: {
    readonly id?: string;
    readonly name: string;
    readonly projectKeys: ReadonlyArray<string>;
  }) => void;
  readonly onDelete?: ((realmId: string) => void) | undefined;
}) {
  const gt = useGT();
  const [name, setName] = useState(props.editingRealm?.name ?? "");
  const [selectedKeys, setSelectedKeys] = useState<string[]>(() => [
    ...(props.editingRealm?.projectKeys ?? props.initialProjectKeys),
  ]);

  const toggleProject = (projectKey: string) => {
    setSelectedKeys((current) =>
      current.includes(projectKey)
        ? current.filter((key) => key !== projectKey)
        : [...current, projectKey],
    );
  };

  const canSubmit = name.trim().length > 0;
  const pickableProjects = props.projectGroups.filter((group) => !group.archived);
  const partitionedProjects = partitionProjectsByRealmMembership(
    pickableProjects,
    (group) => group.projectKey,
    props.realms,
  );

  const renderPickerRow = (group: SidebarProjectSnapshot, realmNames?: ReadonlyArray<string>) => {
    const checked = selectedKeys.includes(group.projectKey);
    return (
      <button
        key={group.projectKey}
        type="button"
        role="checkbox"
        aria-checked={checked}
        onClick={() => toggleProject(group.projectKey)}
        className={cn(
          "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-secondary/70",
          checked && "bg-secondary",
        )}
      >
        <span
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded border",
            checked ? "border-primary bg-primary text-primary-foreground" : "border-border",
          )}
        >
          {checked ? <CheckIcon className="size-3" /> : null}
        </span>
        <ProjectFavicon
          project={group}
          fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
          className="size-4 shrink-0"
        />
        <span className="min-w-0 flex-1 truncate">{group.displayName}</span>
        {realmNames && realmNames.length > 0 ? (
          <span className="max-w-[110px] shrink-0 truncate text-xs text-muted-foreground">
            {realmNames.join(", ")}
          </span>
        ) : null}
      </button>
    );
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{props.editingRealm ? <T>Edit realm</T> : <T>New realm</T>}</DialogTitle>
        <DialogDescription>
          <T>
            Choose the projects that belong to this realm. Other realms stay silent while it is
            active.
          </T>
        </DialogDescription>
      </DialogHeader>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSubmit) return;
          props.onSave({
            ...(props.editingRealm ? { id: props.editingRealm.id } : {}),
            name: name.trim(),
            projectKeys: selectedKeys,
          });
          props.onClose();
        }}
      >
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="realm-name-input">
                <T>Name</T>
              </Label>
              <Input
                id="realm-name-input"
                autoFocus
                value={name}
                onChange={(event) => setName(event.currentTarget.value)}
                placeholder={gt`e.g. Work, Open Source, Home`}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>
                <T>Projects</T>
              </Label>
              {pickableProjects.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No projects available yet.</T>
                </p>
              ) : (
                <div className="flex max-h-64 flex-col gap-1 overflow-y-auto rounded-md border border-border p-1.5">
                  {partitionedProjects.inRealm.length > 0 ? (
                    <>
                      <div className="flex items-center justify-between px-2 pt-1 pb-0.5 text-2xs font-medium text-muted-foreground">
                        <span>
                          <T>Projects without a realm</T>
                        </span>
                        <span className="tabular-nums">
                          {partitionedProjects.withoutRealm.length}
                        </span>
                      </div>
                      {partitionedProjects.withoutRealm.length === 0 ? (
                        <p className="px-2 py-1 text-xs text-muted-foreground">
                          <T>All projects are assigned to a realm.</T>
                        </p>
                      ) : (
                        partitionedProjects.withoutRealm.map((group) => renderPickerRow(group))
                      )}
                      <div className="mt-1.5 flex items-center justify-between border-t border-border/60 px-2 pt-2 pb-0.5 text-2xs font-medium text-muted-foreground">
                        <span>
                          <T>Projects in a realm</T>
                        </span>
                        <span className="tabular-nums">{partitionedProjects.inRealm.length}</span>
                      </div>
                      {partitionedProjects.inRealm.map(({ item, realmNames }) =>
                        renderPickerRow(item, realmNames),
                      )}
                    </>
                  ) : (
                    pickableProjects.map((group) => renderPickerRow(group))
                  )}
                </div>
              )}
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          {props.editingRealm && props.onDelete ? (
            <div className="mr-auto">
              <Button
                type="button"
                variant="destructive-outline"
                onClick={() => {
                  props.onDelete?.(props.editingRealm!.id);
                  props.onClose();
                }}
              >
                <T>Delete</T>
              </Button>
            </div>
          ) : null}
          <Button type="button" variant="outline" onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" disabled={!canSubmit}>
            {props.editingRealm ? <T>Save</T> : <T>Create realm</T>}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

export function RealmFolderDialog(props: {
  readonly open: boolean;
  readonly mode: "create" | "edit";
  readonly initialName: string;
  readonly initialIcon?: string | null | undefined;
  readonly initialColor?: ProjectIconColor | null | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (input: {
    readonly name: string;
    readonly icon: string | null;
    readonly color: ProjectIconColor | null;
  }) => void;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup>
        <RealmFolderBody
          mode={props.mode}
          initialName={props.initialName}
          initialIcon={props.initialIcon}
          initialColor={props.initialColor}
          onClose={() => props.onOpenChange(false)}
          onSubmit={props.onSubmit}
        />
      </DialogPopup>
    </Dialog>
  );
}

function RealmFolderBody(props: {
  readonly mode: "create" | "edit";
  readonly initialName: string;
  readonly initialIcon?: string | null | undefined;
  readonly initialColor?: ProjectIconColor | null | undefined;
  readonly onClose: () => void;
  readonly onSubmit: (input: {
    readonly name: string;
    readonly icon: string | null;
    readonly color: ProjectIconColor | null;
  }) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [name, setName] = useState(props.initialName);
  const [icon, setIcon] = useState<string | null>(props.initialIcon ?? null);
  const [color, setColor] = useState<ProjectIconColor | null>(props.initialColor ?? null);
  const [iconQuery, setIconQuery] = useState("");
  const canSubmit = name.trim().length > 0;

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {props.mode === "edit" ? <T>Edit folder</T> : <T>New virtual folder</T>}
        </DialogTitle>
        <DialogDescription>
          <T>Virtual folders organize your projects without touching files on disk.</T>
        </DialogDescription>
      </DialogHeader>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSubmit) return;
          props.onSubmit({
            name: name.trim(),
            icon: icon && icon !== "folder" ? icon : null,
            color,
          });
          props.onClose();
        }}
      >
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="realm-folder-name-input">
                <T>Folder name</T>
              </Label>
              <div className="flex items-center gap-2">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-secondary/40">
                  <RealmFolderGlyph icon={icon} color={color} className="size-4" />
                </span>
                <Input
                  id="realm-folder-name-input"
                  autoFocus
                  value={name}
                  onChange={(event) => setName(event.currentTarget.value)}
                  placeholder={gt`e.g. Core Backend, Release v2.4`}
                />
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>
                <T>Color</T>
              </Label>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  aria-label={gt`Default color`}
                  aria-pressed={color === null}
                  onClick={() => setColor(null)}
                  className={cn(
                    "flex size-6 cursor-pointer items-center justify-center rounded-full border border-border bg-secondary/50 transition-transform hover:scale-105",
                    color === null && "ring-2 ring-ring ring-offset-1 ring-offset-background",
                  )}
                >
                  <span className="size-2.5 rounded-full bg-muted-foreground/70" />
                </button>
                {PROJECT_ICON_COLORS.map((entry) => {
                  const selected = color === entry.value;
                  return (
                    <button
                      key={entry.value}
                      type="button"
                      aria-label={messages(entry.label)}
                      aria-pressed={selected}
                      onClick={() => setColor(entry.value)}
                      className={cn(
                        "size-6 cursor-pointer rounded-full transition-transform hover:scale-105",
                        entry.swatchClassName,
                        selected && "ring-2 ring-ring ring-offset-1 ring-offset-background",
                      )}
                    />
                  );
                })}
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="realm-folder-icon-search">
                <T>Icon</T>
              </Label>
              {/* Native search inputs clear on Escape even during IME composition. */}
              <Input
                id="realm-folder-icon-search"
                type="text"
                role="searchbox"
                value={iconQuery}
                onChange={(event) => setIconQuery(event.currentTarget.value)}
                aria-label={gt`Search Lucide icons`}
                placeholder={gt`Search all Lucide icons`}
              />
              <Suspense
                fallback={
                  <div className="flex h-24 items-center justify-center rounded-md border border-border/60 text-xs text-muted-foreground">
                    <T>Loading</T>
                  </div>
                }
              >
                <LazyFolderIconGrid
                  query={iconQuery}
                  selectedIcon={icon}
                  color={color}
                  onSelect={setIcon}
                />
              </Suspense>
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" disabled={!canSubmit}>
            {props.mode === "edit" ? <T>Save</T> : <T>Create folder</T>}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
