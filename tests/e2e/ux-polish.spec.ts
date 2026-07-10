import { expect, test, type Locator, type Page } from "@playwright/test";

const openSetup = async (page: Page) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Impossible Battlegrounds", level: 1 }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Create a battle" }).click();
  const heading = page.getByRole("heading", { name: "Create a battle", level: 1 });
  await expect(heading).toBeVisible();
  return heading;
};

const expectLoadingFocus = async (page: Page) => {
  const heading = page.getByRole("heading", { name: "Preparing battlefield", level: 1 });
  await expect(heading).toBeVisible();
  await expect
    .poll(
      () =>
        heading.evaluate((element) => {
          const active = document.activeElement;
          return (
            active === element ||
            (active instanceof HTMLElement &&
              active.getAttribute("role") === "status" &&
              active.contains(element))
          );
        }),
      { message: "the loading heading or its status region should receive transition focus" },
    )
    .toBe(true);
};

const startBattleFromSetup = async (page: Page) => {
  await page.getByRole("button", { name: "Run battle" }).click();
  await expectLoadingFocus(page);
  const battlefield = page.getByLabel("3D battle playback");
  await expect(battlefield).toBeVisible({ timeout: 60_000 });
  return battlefield;
};

const expectHorizontallyReachable = async (page: Page, locator: Locator) => {
  await locator.scrollIntoViewIfNeeded();
  await expect(locator).toBeVisible();
  await locator.click({ trial: true });
  const bounds = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      viewportWidth: window.innerWidth,
    };
  });
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(bounds.viewportWidth);
};

test.describe("polished UX regression coverage", () => {
  test("an invalid builder remains blocked while the welcome sample stays curated", async ({
    page,
  }) => {
    const setupHeading = await openSetup(page);
    await expect(setupHeading).toBeFocused();

    await page
      .getByRole("region", { name: "Army A" })
      .locator("details")
      .first()
      .locator("summary")
      .click();
    await page.getByRole("button", { name: "Remove squad 1 from Army A" }).click();
    await expect(page.getByRole("button", { name: "Run battle" })).toBeDisabled();

    await page.getByRole("button", { name: "Home" }).click();
    const titleHeading = page.getByRole("heading", {
      name: "Impossible Battlegrounds",
      level: 1,
    });
    await expect(titleHeading).toBeVisible();
    await expect(titleHeading).toBeFocused();
    await expect(page.getByText("100 × Roman Legionary", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Create a battle" }).click();

    await expect(setupHeading).toBeVisible();
    await expect(setupHeading).toBeFocused();
    await expect(page.getByRole("button", { name: "Run battle" })).toBeDisabled();
    await expect(page.getByRole("heading", { name: "Preparing battlefield" })).toHaveCount(0);
    await expect(page.getByText("Army A needs at least one squad", { exact: true })).toBeVisible();
  });

  test("builder composites support roving keyboard focus and a visible search focus ring", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openSetup(page);

    const openField = page.getByRole("radio", { name: /Open Field/ });
    const forest = page.getByRole("radio", { name: /Forest/ });
    await expect(openField).toHaveAttribute("tabindex", "0");
    await expect(forest).toHaveAttribute("tabindex", "-1");
    await openField.focus();
    await page.keyboard.press("ArrowRight");
    await expect(forest).toBeFocused();
    await expect(forest).toHaveAttribute("aria-checked", "true");

    const armyATab = page.getByRole("tab", { name: /Army A/ });
    const armyBTab = page.getByRole("tab", { name: /Army B/ });
    await armyATab.focus();
    await page.keyboard.press("ArrowRight");
    await expect(armyBTab).toBeFocused();
    await expect(armyBTab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#army-a-editor")).toBeHidden();
    await expect(page.locator("#army-b-editor")).toBeVisible();

    await page.getByRole("button", { name: /Unit U\.S\. Army Infantry/ }).click();
    const search = page.getByRole("textbox", { name: "Search units" });
    await search.focus();
    await expect
      .poll(() =>
        search.evaluate((input) => getComputedStyle(input.parentElement!).boxShadow !== "none"),
      )
      .toBe(true);
  });

  test("playback keeps controls intentional, scoped, and free of future-state leakage", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ reducedMotion: "reduce" });

    const setupHeading = await openSetup(page);
    await expect(setupHeading).toBeFocused();
    const battlefield = await startBattleFromSetup(page);
    await expect(page.getByRole("heading", { name: "Battle playback", level: 1 })).toBeFocused();

    await expect(page.getByRole("checkbox", { name: "Developer mode" })).toBeHidden();
    await expect(page.getByText("Developer mode", { exact: true })).toBeHidden();

    const playButton = page.getByRole("button", { name: "Play playback" });
    const speedGroup = page.getByRole("group", { name: "Playback speed" });
    const normalSpeed = speedGroup.getByRole("button", { name: "1x", exact: true });
    const quarterSpeed = speedGroup.getByRole("button", { name: "0.25x", exact: true });
    await expect(playButton).toBeVisible();
    await expect(speedGroup).toBeVisible();
    await expect(normalSpeed).toHaveAttribute("aria-pressed", "true");
    await expect(quarterSpeed).toHaveAttribute("aria-pressed", "false");

    await quarterSpeed.click();

    await expect(quarterSpeed).toHaveAttribute("aria-pressed", "true");
    await expect(normalSpeed).toHaveAttribute("aria-pressed", "false");
    await expect(playButton).toBeVisible();
    await expect(page.getByRole("button", { name: "Pause playback" })).toHaveCount(0);

    const tacticalView = page.getByRole("button", { name: "Tactical", exact: true });
    await expect(tacticalView).toHaveAttribute("aria-pressed", "false");
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
    await expect
      .poll(() => page.evaluate(() => document.activeElement === document.body))
      .toBe(true);

    await page.keyboard.press("t");
    await expect(tacticalView).toHaveAttribute("aria-pressed", "false");

    await battlefield.focus();
    await page.keyboard.press("t");
    await expect(tacticalView).toHaveAttribute("aria-pressed", "true");

    const inspection = page.getByRole("heading", { name: "Unit inspection" }).locator("..");
    await expect(inspection).toBeVisible();
    for (const finalOnlyField of [
      /^(?:Final )?ammo$/i,
      /^(?:Final )?weapon$/i,
      /^(?:Final )?wounds$/i,
    ]) {
      await expect(inspection.getByText(finalOnlyField)).toHaveCount(0);
    }
    await expect(page.locator(".selected-unit-peek[aria-live]")).toHaveCount(0);
    await expect(page.getByText(/^Selected unit:/)).toHaveCount(1);

    await page.getByRole("button", { name: "More battle actions" }).click();
    await page.getByRole("menuitem", { name: "Adjust battle" }).click();
    await expect(setupHeading).toBeVisible();
    await expect(setupHeading).toBeFocused();
  });

  test("mobile playback controls stay reachable and report navigation resets scroll and focus", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await page.getByRole("button", { name: /Start battle/i }).click();
    await expectLoadingFocus(page);
    await expect(page.getByLabel("3D battle playback")).toBeVisible({ timeout: 60_000 });

    const layout = await page.evaluate(() => ({
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
    }));
    expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth);

    await expectHorizontallyReachable(page, page.getByLabel("Timeline"));
    await expectHorizontallyReachable(page, page.getByRole("button", { name: "Play playback" }));
    const reportButton = page.getByRole("button", { name: /Skip to report|View report/i });
    await expectHorizontallyReachable(page, reportButton);

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await reportButton.click();

    const outcomeHeading = page.getByRole("heading", {
      level: 1,
      name: /victory|draw/i,
    });
    await expect(outcomeHeading).toBeVisible();
    await expect(outcomeHeading).toBeInViewport();
    await expect(outcomeHeading).toBeFocused();
    await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(0);
    await expect(page.locator(".report-army-comparison .army-a dd").nth(1)).toHaveText("0");
    await expect(
      page.getByText(
        "Roman Legionary has no combat-effective units left; its survivors are routed or down.",
        { exact: true },
      ),
    ).toBeVisible();
  });

  test("playback remains usable when browser storage is blocked", async ({ page }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        get() {
          throw new DOMException("Storage blocked", "SecurityError");
        },
      });
    });
    await page.goto("/");
    await page.getByRole("button", { name: /Start battle/i }).click();
    await expect(page.getByLabel("3D battle playback")).toBeVisible({ timeout: 60_000 });
    await page.getByRole("button", { name: "Begin playback" }).click();
    await expect(page.getByRole("heading", { name: "Timeline" })).toBeVisible();
  });

  test("browser history recovers interrupted and completed flows", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/");
    await page.getByRole("button", { name: /Start battle/i }).click();
    await expectLoadingFocus(page);
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Impossible Battlegrounds" })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("heading", { name: "Create a battle" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.location.hash)).toBe("#setup");

    await page.getByRole("button", { name: "Run battle" }).click();
    await expect(page.getByLabel("3D battle playback")).toBeVisible({ timeout: 60_000 });
    await page.getByRole("button", { name: "View report" }).click();
    await expect(page.getByRole("heading", { level: 1, name: /victory|draw/i })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Battle playback" })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Create a battle" })).toBeVisible();
  });

  test("short phone landscapes keep playback in a single scrollable column", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto("/");
    await page.getByRole("button", { name: /Start battle/i }).click();
    await expect(page.getByLabel("3D battle playback")).toBeVisible({ timeout: 60_000 });

    const layout = await page.evaluate(() => {
      const stage = document.querySelector(".battle-stage")!.getBoundingClientRect();
      const sidebar = document.querySelector(".battle-sidebar")!.getBoundingClientRect();
      return {
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
        stageBottom: stage.bottom,
        sidebarTop: sidebar.top,
        sidebarWidth: sidebar.width,
      };
    });
    expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth);
    expect(layout.sidebarTop).toBeGreaterThanOrEqual(layout.stageBottom);
    expect(layout.sidebarWidth).toBeGreaterThan(700);
  });
});
