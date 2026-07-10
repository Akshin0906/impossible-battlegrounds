import { expect, test, type Locator, type Page } from "@playwright/test";
import type { BattleSceneDiagnostics } from "../../src/render/BattleScene";

const terrainCases = [
  {
    displayName: "Open Field",
    id: "open_field",
    batches: 6,
    maxCalls: 80,
    plannedInstances: 452,
  },
  {
    displayName: "Forest",
    id: "forest",
    batches: 5,
    maxCalls: 210,
    plannedInstances: 582,
  },
  {
    displayName: "Urban Blocks",
    id: "urban_blocks",
    batches: 5,
    maxCalls: 130,
    plannedInstances: 253,
  },
  {
    displayName: "Rocky Hills",
    id: "rocky_hills",
    batches: 5,
    maxCalls: 105,
    plannedInstances: 554,
  },
] as const;

const configureOneVersusOne = async (page: Page, terrainName: string): Promise<void> => {
  await page.goto("/?dev=true");
  await page.getByRole("button", { name: "Create a battle" }).click();
  const armyA = page.getByRole("region", { name: "Army A" });
  await armyA.getByRole("spinbutton", { name: "Count" }).fill("1");
  const armyBTab = page.getByRole("tab", { name: /Army B/ });
  if (await armyBTab.isVisible()) {
    await armyBTab.click();
    await expect(armyBTab).toHaveAttribute("aria-selected", "true");
  }
  const armyB = page.getByRole("region", { name: "Army B" });
  await armyB.getByRole("spinbutton", { name: "Count" }).fill("1");
  await page.locator("details.advanced-run-options").locator("summary").click();
  await page.getByRole("textbox", { name: "Simulation seed" }).fill("terrain-render-fixture");
  await page.getByRole("radio", { name: terrainName }).click();
  await page.getByRole("button", { name: "Run battle" }).click();
  await expect(page.getByLabel("3D battle playback")).toBeVisible({ timeout: 60_000 });
  const pause = page.getByRole("button", { name: "Pause playback" });
  if (await pause.isVisible()) {
    await pause.click();
  }
};

const readColorCount = async (canvas: Locator): Promise<number> =>
  canvas.evaluate((element) => {
    const source = element as HTMLCanvasElement;
    const sample = document.createElement("canvas");
    sample.width = 96;
    sample.height = 96;
    const context = sample.getContext("2d", { willReadFrequently: true });
    if (!context) {
      return 0;
    }
    context.drawImage(source, 0, 0, sample.width, sample.height);
    const pixels = context.getImageData(0, 0, sample.width, sample.height).data;
    const colors = new Set<string>();
    for (let index = 0; index < pixels.length; index += 4) {
      colors.add(
        `${(pixels[index] ?? 0) >> 4}-${(pixels[index + 1] ?? 0) >> 4}-${(pixels[index + 2] ?? 0) >> 4}`,
      );
    }
    return colors.size;
  });

test.describe("terrain visual rendering", () => {
  for (const terrainCase of terrainCases) {
    test(`renders deterministic layered detail for ${terrainCase.displayName}`, async ({
      browserName,
      page,
    }) => {
      await configureOneVersusOne(page, terrainCase.displayName);
      const canvas = page.getByLabel("3D battle playback");
      await expect.poll(() => readColorCount(canvas)).toBeGreaterThan(15);

      const diagnostics = await page.evaluate<BattleSceneDiagnostics | undefined>(() =>
        window.__battleDiagnostics?.(),
      );
      expect(diagnostics).toBeDefined();
      expect(diagnostics?.terrainId).toBe(terrainCase.id);
      expect(diagnostics?.visualVersion).toBe(2);
      expect(diagnostics?.terrain.realizedBatches).toBe(terrainCase.batches);
      expect(diagnostics?.terrain.plannedInstances).toBe(terrainCase.plannedInstances);
      expect(diagnostics?.scene.instancedMeshes ?? 0).toBeGreaterThanOrEqual(terrainCase.batches);
      expect(diagnostics?.scene.instances ?? 0).toBeGreaterThanOrEqual(
        terrainCase.plannedInstances,
      );
      // Firefox's headless software-WebGL fallback can expand instanced draws one-by-one even
      // though the authored scene remains batched. Chromium and WebKit retain the runtime budget.
      if (browserName !== "firefox") {
        expect(diagnostics?.render.calls ?? Number.POSITIVE_INFINITY).toBeLessThan(
          terrainCase.maxCalls,
        );
        expect(diagnostics?.render.cpuMs ?? Number.POSITIVE_INFINITY).toBeLessThan(25);
      } else {
        expect(Number.isFinite(diagnostics?.render.cpuMs)).toBe(true);
      }
      expect(diagnostics?.scene.uniqueGeometries ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
        60,
      );
      expect(diagnostics?.memory.textures ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(10);
      expect(diagnostics?.memory.programs ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(18);
    });
  }

  test("keeps layered Urban Blocks detail readable in portrait", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await configureOneVersusOne(page, "Urban Blocks");
    await page.evaluate(() => window.scrollTo(0, 0));
    const canvas = page.getByLabel("3D battle playback");
    await expect(canvas).toBeInViewport({ ratio: 0.5 });
    await expect.poll(() => readColorCount(canvas)).toBeGreaterThan(18);

    const diagnostics = await page.evaluate<BattleSceneDiagnostics | undefined>(() =>
      window.__battleDiagnostics?.(),
    );
    expect(diagnostics?.terrainId).toBe("urban_blocks");
    expect(diagnostics?.terrain.realizedBatches).toBe(5);
    expect(diagnostics?.visualVersion).toBe(2);
    expect(diagnostics?.terrain.plannedInstances).toBe(253);
  });
});
