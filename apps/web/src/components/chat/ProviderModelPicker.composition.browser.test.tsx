import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionSelection,
  type ResolvedKeybindingsConfig,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { useState } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { OwnerWindowContext } from "../../lib/ownerWindow";
import { act, render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ModelPickerEffortScope } from "./ComposerModelEffort";
import { PortalContainerContext } from "../ui/portal-container";
import { ProviderModelPicker } from "./ProviderModelPicker";

const instanceId = ProviderInstanceId.make("codex");

function Picker({ keybindings = [] }: { keybindings?: ResolvedKeybindingsConfig }) {
  const [model, setModel] = useState("original");
  return (
    <>
      <output aria-label="Selected model">{model}</output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={deriveProviderInstanceEntries([
          {
            instanceId,
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-01-01T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
          },
        ])}
        keybindings={keybindings}
        modelOptionsByInstance={
          new Map([
            [
              instanceId,
              [
                { slug: "original", name: "Original model" },
                { slug: "target", name: "Target model" },
              ],
            ],
          ])
        }
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(_, selected) => setModel(selected)}
      />
    </>
  );
}

it("keeps composition keys out of model selection and dismissal", async () => {
  await using screen = await render(<Picker />);
  await page.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await search.fill("Target");
  await expect.element(page.getByRole("option", { name: /Target model/ })).toBeVisible();

  for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ["Enter", "Escape"]) {
      const event = new KeyboardEvent("keydown", {
        key,
        ...nativeEvent,
        bubbles: true,
        cancelable: true,
      });
      await act(() => search.element().dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
      await expect.element(search).toBeVisible();
      await expect
        .element(screen.getByRole("status", { name: "Selected model" }))
        .toHaveTextContent("original");
    }
  }

  await userEvent.keyboard("{Enter}");
  await expect.element(search).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent("target");
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(search).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});

it("locks background scroll on the owning pop-out window instead of the main window", async () => {
  const popout = window.open("about:blank", "", "popup,width=640,height=480");
  if (popout === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popout.close() };

  await using _screen = await render(
    createPortal(
      <OwnerWindowContext value={popout}>
        <PortalContainerContext value={popout.document.body}>
          <Picker />
        </PortalContainerContext>
      </OwnerWindowContext>,
      popout.document.body,
    ),
  );

  const trigger = popout.document.querySelector<HTMLButtonElement>(
    'button[aria-label="Choose model"]',
  );
  if (trigger === null) throw new Error("expected model picker trigger in pop-out");
  await act(() => trigger.click());
  const pickerContent = await vi.waitFor(() => {
    const node = popout.document.querySelector<HTMLElement>("[data-model-picker-content]");
    expect(node).not.toBeNull();
    return node!;
  });

  const PopoutWheelEvent = (popout as typeof window).WheelEvent;
  const wheel = (target: EventTarget, Wheel: typeof WheelEvent = PopoutWheelEvent) => {
    const event = new Wheel("wheel", { bubbles: true, cancelable: true, deltaY: 120 });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };

  expect(wheel(popout.document.body)).toBe(true);
  expect(popout.document.body.style.overflow).toBe("hidden");
  expect(wheel(pickerContent)).toBe(false);
  expect(wheel(document.body, WheelEvent)).toBe(false);
  expect(document.body.style.overflow).not.toBe("hidden");

  await act(() => trigger.click());
  await vi.waitFor(() =>
    expect(popout.document.querySelector("[data-model-picker-content]")).toBeNull(),
  );
  expect(wheel(popout.document.body)).toBe(false);
  expect(popout.document.body.style.overflow).toBe("");
});

const effort = {
  id: "effort",
  label: "Effort",
  type: "select",
  currentValue: "medium",
  options: [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium", isDefault: true },
    { id: "high", label: "High" },
  ],
} as const;
// Cursor ACP can default Fast to on, but T3 only turns it on when the user picks it.
const effortModels: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "original",
    name: "Original model",
    isCustom: false,
    capabilities: createModelCapabilities({ optionDescriptors: [effort] }),
  },
  {
    slug: "target",
    name: "Target model",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        effort,
        { id: "fastMode", label: "Fast", type: "boolean", currentValue: true },
      ],
    }),
  },
];
const effortEntries = deriveProviderInstanceEntries([
  {
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: effortModels,
    slashCommands: [],
    skills: [],
  },
]);

function EffortPicker() {
  const [model, setModel] = useState("original");
  const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
  return (
    <ModelPickerEffortScope
      traits={{
        provider: ProviderDriverKind.make("codex"),
        instanceId,
        models: effortModels,
        model,
        modelOptions: options,
        onModelOptionsChange: (next) => setOptions(next ?? []),
      }}
      instanceEntries={effortEntries}
    >
      <output aria-label="Selected model">
        {[model, ...options.map((option) => `${option.id}=${String(option.value)}`)].join(" ")}
      </output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={effortEntries}
        keybindings={[]}
        modelOptionsByInstance={new Map([[instanceId, effortModels]])}
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(_, selected) => {
          setModel(selected);
          setOptions(
            useComposerDraftStore.getState().stickyOptionsByModelByProvider[instanceId]?.[
              selected
            ] ?? [],
          );
        }}
      />
    </ModelPickerEffortScope>
  );
}

it("sets a model's effort from its row and applies it when that model is picked", async () => {
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  await using screen = await render(<EffortPicker />);
  const selected = screen.getByRole("status", { name: "Selected model" });
  const levelBar = (name: RegExp, level: string) =>
    page
      .getByRole("option", { name })
      .element()
      .querySelector<HTMLElement>(`[data-level="${level}"]`)!;
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByPlaceholder("Search models...")).toHaveFocus();

  await userEvent.keyboard("{ArrowDown}");
  await expect
    .element(page.getByRole("option", { name: /Target model/ }))
    .toHaveAttribute("data-highlighted");
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(selected).toHaveTextContent("original");
  await userEvent.keyboard("{Enter}");
  await expect.element(selected).toHaveTextContent("target effort=high fastMode=false");

  await page.getByRole("button", { name: "Choose model" }).click();
  await userEvent.hover(page.getByRole("option", { name: /Original model/ }));
  await userEvent.click(levelBar(/Original model/, "low"));
  await expect.element(selected).toHaveTextContent("original effort=low");

  await page.getByRole("button", { name: "Choose model" }).click();
  await userEvent.hover(page.getByRole("option", { name: /Original model/ }));
  await userEvent.click(levelBar(/Original model/, "high"));
  await expect.element(selected).toHaveTextContent("original effort=high");
});
