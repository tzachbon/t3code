import { type RuntimeMode } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { ComposerContextPermissions } from "../ComposerContextPermissions";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { PortalContainerContext } from "../ui/portal-container";
import {
  focusPermissionsOnOpen,
  markOpenToPermissions,
  useComposerMenuProps,
} from "./composerEventScope";
import { ComposerPermissionsSection } from "./ComposerFooterControls";
import { resolveRuntimeModeOption, runtimeModeOptions } from "./runtimeModeConfig";

const options = runtimeModeOptions.map((mode) => resolveRuntimeModeOption(mode));

// Mirrors the overflow menu, which holds the Permissions section.
function OverflowMenu() {
  const [mode, setMode] = useState<RuntimeMode>("full-access");
  const composerMenuProps = useComposerMenuProps();
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Menu onOpenChangeComplete={(open) => focusPermissionsOnOpen(open, triggerRef.current)}>
        <MenuTrigger ref={triggerRef}>More</MenuTrigger>
        <MenuPopup {...composerMenuProps}>
          <ComposerPermissionsSection
            runtimeMode={mode}
            runtimeModeOptions={options}
            onRuntimeModeChange={setMode}
          />
        </MenuPopup>
      </Menu>
      <p role="status">{mode}</p>
    </>
  );
}

it("reaches the Permissions slider from the keyboard and picks modes with arrows", async () => {
  await using screen = await render(<OverflowMenu />, { router: false }); // no routes involved
  const trigger = screen.getByRole("button", { name: "More" });
  await userEvent.tab();
  await expect.element(trigger).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  const slider = page.getByRole("slider", { name: "Permissions" });
  await expect.element(slider).toHaveFocus();
  await expect
    .element(slider)
    .toHaveAttribute("aria-valuetext", "Full access. Allow commands and edits without prompts.");

  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
  await expect.element(screen.getByRole("status")).toHaveTextContent("auto-accept-edits");
  await expect.element(slider).toHaveFocus();
  await userEvent.keyboard("{Home}");
  await expect.element(screen.getByRole("status")).toHaveTextContent("approval-required");
  await userEvent.keyboard("{Escape}");
  await expect.element(slider).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();
});

function ContextPermissions() {
  const [mode, setMode] = useState<RuntimeMode>("full-access");
  return (
    <ComposerContextPermissions
      environmentId={null}
      runtimeMode={mode}
      supportedRuntimeModes={["approval-required", "full-access"]}
      instanceId={undefined}
      cwd={null}
      onRuntimeModeChange={setMode}
    />
  );
}

it("opens permissions directly from the context strip and applies a supported mode", async () => {
  await using screen = await render(<ContextPermissions />, { router: false }); // no routes involved
  await userEvent.click(screen.getByRole("button", { name: "Permissions: Full access" }));
  const slider = page.getByRole("slider", { name: "Permissions" });
  await expect
    .element(slider)
    .toHaveAttribute("aria-valuetext", "Full access. Allow commands and edits without prompts.");
  await userEvent.keyboard("{ArrowLeft}");
  await expect
    .element(screen.getByRole("button", { name: "Permissions: Supervised" }))
    .toBeVisible();
  await expect
    .element(slider)
    .toHaveAttribute("aria-valuetext", "Supervised. Ask before commands and file changes.");
  await userEvent.keyboard("{ArrowLeft}");
  await expect
    .element(screen.getByRole("button", { name: "Permissions: Supervised" }))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(slider).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Permissions: Supervised" }))
    .toHaveFocus();
});

it("focuses the Permissions slider in a thread pop-out", async () => {
  const popoutWindow = window.open("about:blank", "", "popup,width=480,height=320");
  if (popoutWindow === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popoutWindow.close() };
  await using _screen = await render(
    createPortal(
      <OwnerWindowContext value={popoutWindow}>
        <PortalContainerContext value={popoutWindow.document.body}>
          <OverflowMenu />
        </PortalContainerContext>
      </OwnerWindowContext>,
      popoutWindow.document.body,
    ),
    { router: false },
  );

  const trigger = popoutWindow.document.querySelector<HTMLButtonElement>("button");
  if (trigger === null) throw new Error("expected pop-out menu trigger");
  markOpenToPermissions(trigger);
  await act(async () => {
    trigger.click();
  });

  await vi.waitFor(() => {
    expect(popoutWindow.document.activeElement?.getAttribute("aria-valuetext")).toBe(
      "Full access. Allow commands and edits without prompts.",
    );
  });
});
