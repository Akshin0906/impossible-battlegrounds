import { expect, test, type Page } from "@playwright/test";
import type { BattleSceneDiagnostics } from "../../src/render/BattleScene";
import type { CameraPresetId } from "../../src/render/battleCamera";

type CameraDiagnostics = BattleSceneDiagnostics["camera"];

const startDefaultBattle = async (page: Page) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?dev=true");
  await page.getByRole("button", { name: /Start battle/i }).click();
  await expect(page.getByLabel("3D battle playback")).toBeVisible({ timeout: 60_000 });
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__battleDiagnostics?.())), {
      message: "battle diagnostics should be installed for camera assertions",
    })
    .toBe(true);
};

const readCamera = async (page: Page): Promise<CameraDiagnostics> => {
  const diagnostics = await page.evaluate<BattleSceneDiagnostics | undefined>(() =>
    window.__battleDiagnostics?.(),
  );
  if (!diagnostics) {
    throw new Error("Battle diagnostics are unavailable. Start the battle with ?dev=true.");
  }
  return diagnostics.camera;
};

const waitForCamera = async (
  page: Page,
  view: CameraPresetId,
  fieldOfView: number,
): Promise<CameraDiagnostics> => {
  await expect
    .poll(
      async () => {
        const camera = await readCamera(page);
        return { fieldOfView: camera.fieldOfView, view: camera.view };
      },
      { message: `${view} should become the active rendered camera view` },
    )
    .toEqual({ fieldOfView, view });
  return readCamera(page);
};

const horizontalDistance = (
  first: Readonly<{ x: number; z: number }>,
  second: Readonly<{ x: number; z: number }>,
): number => Math.hypot(first.x - second.x, first.z - second.z);

const seekTimeline = async (page: Page, fraction: number) => {
  await page.getByLabel("Timeline").evaluate((element, requestedFraction) => {
    const input = element as HTMLInputElement;
    const duration = Number(input.max);
    const nextValue = Math.min(duration, Math.max(0, duration * requestedFraction));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      String(nextValue),
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, fraction);
};

test.describe("battle camera controls", () => {
  test("renders deliberate presets, keyboard shortcuts, and a tracking unit view", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await startDefaultBattle(page);

    const cameraViews = page.getByRole("group", { name: "Camera views" });
    const overviewButton = cameraViews.getByRole("button", { name: "Overview" });
    const tacticalButton = cameraViews.getByRole("button", { name: "Tactical" });
    const cinematicButton = cameraViews.getByRole("button", { name: "Cinematic" });
    const focusButton = cameraViews.getByRole("button", { name: "Focus selected unit" });

    await expect(cameraViews).toHaveAttribute("data-active-view", "overview");
    await expect(overviewButton).toHaveAttribute("aria-pressed", "true");
    const sceneDiagnostics = await page.evaluate<BattleSceneDiagnostics | undefined>(() =>
      window.__battleDiagnostics?.(),
    );
    expect(sceneDiagnostics?.units.total).toBe(120);
    expect(sceneDiagnostics?.units.modelVariants ?? 0).toBeGreaterThanOrEqual(2);
    expect(sceneDiagnostics?.units.minimumSourceParts ?? 0).toBeGreaterThan(20);
    expect(sceneDiagnostics?.units.maximumSourceParts ?? 0).toBeGreaterThanOrEqual(
      sceneDiagnostics?.units.minimumSourceParts ?? Number.POSITIVE_INFINITY,
    );
    expect(sceneDiagnostics?.units.maximumRenderMeshes ?? Number.POSITIVE_INFINITY).toBeLessThan(
      12,
    );
    expect(sceneDiagnostics?.units.selectedSourceParts ?? 0).toBeGreaterThan(20);
    const overview = await waitForCamera(page, "overview", 46);
    expect(overview.distance).toBeGreaterThan(overview.minDistance);
    expect(overview.distance).toBeLessThanOrEqual(overview.maxDistance);
    expect(overview.minDistance).toBeLessThanOrEqual(8);
    expect(overview.maxDistance).toBeLessThan(460);

    await tacticalButton.click();
    await expect(tacticalButton).toHaveAttribute("aria-pressed", "true");
    const tactical = await waitForCamera(page, "tactical", 38);
    expect(tactical.distance).toBeLessThan(overview.distance);
    expect(tactical.elevationDegrees).toBeGreaterThan(overview.elevationDegrees);

    await cinematicButton.click();
    await expect(cinematicButton).toHaveAttribute("aria-pressed", "true");
    const cinematic = await waitForCamera(page, "cinematic", 34);
    expect(cinematic.distance).toBeLessThan(tactical.distance);
    expect(cinematic.elevationDegrees).toBeLessThan(overview.elevationDegrees);

    await focusButton.click();
    await expect(focusButton).toHaveAttribute("aria-pressed", "true");
    const initialFocus = await waitForCamera(page, "selected", 32);
    expect(initialFocus.focusedUnitId).not.toBeNull();
    expect(initialFocus.selectedUnitPosition).not.toBeNull();
    expect(initialFocus.distance).toBeLessThan(cinematic.distance);
    expect(
      horizontalDistance(initialFocus.target, initialFocus.selectedUnitPosition!),
    ).toBeLessThan(0.15);

    let trackedFocus: CameraDiagnostics | undefined;
    for (const fraction of [0.08, 0.16, 0.24, 0.32]) {
      await seekTimeline(page, fraction);
      await expect
        .poll(async () => {
          const camera = await readCamera(page);
          if (!camera.selectedUnitPosition) {
            return Number.POSITIVE_INFINITY;
          }
          return horizontalDistance(camera.target, camera.selectedUnitPosition);
        })
        .toBeLessThan(0.15);
      const candidate = await readCamera(page);
      if (
        candidate.selectedUnitPosition &&
        initialFocus.selectedUnitPosition &&
        horizontalDistance(candidate.selectedUnitPosition, initialFocus.selectedUnitPosition) > 0.2
      ) {
        trackedFocus = candidate;
        break;
      }
    }
    expect(
      trackedFocus,
      "the selected view should follow a unit as the timeline moves",
    ).toBeDefined();
    expect(trackedFocus?.focusedUnitId).toBe(initialFocus.focusedUnitId);
    expect(trackedFocus?.view).toBe("selected");

    const canvas = page.getByLabel("3D battle playback");
    await canvas.focus();
    for (const [key, view, fieldOfView] of [
      ["o", "overview", 46],
      ["t", "tactical", 38],
      ["c", "cinematic", 34],
      ["f", "selected", 32],
    ] as const) {
      await page.keyboard.press(key);
      const keyboardView = await waitForCamera(page, view, fieldOfView);
      await expect(cameraViews).toHaveAttribute("data-active-view", view);
      expect(keyboardView.view).toBe(view);
    }
  });

  test("keeps all camera views usable inside a portrait battlefield", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await startDefaultBattle(page);

    const stage = page.locator(".battle-stage");
    const cameraViews = page.getByRole("group", { name: "Camera views" });
    await expect(cameraViews).toBeVisible();
    await expect(cameraViews).toHaveAttribute("data-active-view", "overview");

    const layout = await page.evaluate(() => {
      const stageRect = document.querySelector(".battle-stage")!.getBoundingClientRect();
      const controlsRect = document
        .querySelector('[role="group"][aria-label="Camera views"]')!
        .getBoundingClientRect();
      const buttonRects = [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="group"][aria-label="Camera views"] button',
        ),
      ].map((button) => {
        const rect = button.getBoundingClientRect();
        return { height: rect.height, width: rect.width };
      });
      return {
        buttonRects,
        controls: {
          bottom: controlsRect.bottom,
          left: controlsRect.left,
          right: controlsRect.right,
          top: controlsRect.top,
        },
        documentWidth: document.documentElement.scrollWidth,
        stage: {
          bottom: stageRect.bottom,
          left: stageRect.left,
          right: stageRect.right,
          top: stageRect.top,
        },
        viewportWidth: window.innerWidth,
      };
    });

    expect(layout.documentWidth).toBe(layout.viewportWidth);
    expect(layout.controls.left).toBeGreaterThanOrEqual(layout.stage.left);
    expect(layout.controls.right).toBeLessThanOrEqual(layout.stage.right);
    expect(layout.controls.top).toBeGreaterThanOrEqual(layout.stage.top);
    expect(layout.controls.bottom).toBeLessThanOrEqual(layout.stage.bottom);
    expect(layout.buttonRects).toHaveLength(4);
    for (const button of layout.buttonRects) {
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(button.width).toBeGreaterThanOrEqual(44);
    }

    await cameraViews.getByRole("button", { name: "Focus selected unit" }).click();
    const focused = await waitForCamera(page, "selected", 32);
    expect(focused.selectedUnitPosition).not.toBeNull();
    expect(horizontalDistance(focused.target, focused.selectedUnitPosition!)).toBeLessThan(0.15);
    await expect(stage).toBeInViewport({ ratio: 0.5 });
  });
});
