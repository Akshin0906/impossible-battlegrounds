import { expect, test, type Locator, type Page } from "@playwright/test";
import type { BattleSceneDiagnostics } from "../../src/render/BattleScene";

const terrainCases = [
  { displayName: "Open Field", id: "open_field", batches: 6, maxCalls: 80 },
  { displayName: "Forest", id: "forest", batches: 5, maxCalls: 210 },
  { displayName: "Urban Blocks", id: "urban_blocks", batches: 5, maxCalls: 130 },
  { displayName: "Rocky Hills", id: "rocky_hills", batches: 5, maxCalls: 105 },
] as const;

const configureOneVersusOne = async (page: Page, terrainName: string): Promise<void> => {
  await page.goto("/?dev=true");
  await page.getByRole("button", { name: "Customize setup" }).click();
  const armyA = page.getByRole("region", { name: "Army A" });
  const armyB = page.getByRole("region", { name: "Army B" });
  await armyA.getByRole("spinbutton", { name: "Count" }).fill("1");
  await armyB.getByRole("spinbutton", { name: "Count" }).fill("1");
  await page.getByRole("textbox", { name: "Seed" }).fill("terrain-render-fixture");
  await page.getByRole("button", { name: /Terrain/ }).click();
  await page.getByRole("menuitemradio", { name: terrainName, exact: true }).click();
  await page.getByRole("button", { name: "Start battle" }).click();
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
      page,
    }) => {
      await configureOneVersusOne(page, terrainCase.displayName);
      const canvas = page.getByLabel("3D battle playback");
      await expect.poll(() => readColorCount(canvas)).toBeGreaterThan(18);

      const diagnostics = await page.evaluate<BattleSceneDiagnostics | undefined>(() =>
        window.__battleDiagnostics?.(),
      );
      expect(diagnostics).toBeDefined();
      expect(diagnostics?.terrainId).toBe(terrainCase.id);
      expect(diagnostics?.visualVersion).toBe(1);
      expect(diagnostics?.terrain.realizedBatches).toBe(terrainCase.batches);
      expect(diagnostics?.terrain.plannedInstances ?? 0).toBeGreaterThan(250);
      expect(diagnostics?.render.calls ?? Number.POSITIVE_INFINITY).toBeLessThan(
        terrainCase.maxCalls,
      );
      expect(diagnostics?.render.cpuMs ?? Number.POSITIVE_INFINITY).toBeLessThan(25);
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
    expect(diagnostics?.terrain.plannedInstances).toBe(325);
  });
});
