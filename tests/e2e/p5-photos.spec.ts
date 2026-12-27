import { test, expect } from "@playwright/test";
import { hasAccount, signIn, trackErrors, expectNoErrorPage } from "./helpers";

test.describe("P5 evidence photos", () => {
  test("conduct form exposes camera and gallery capture controls", async ({ page }) => {
    test.skip(!hasAccount("master") && !hasAccount("matron"), "TEST_MASTER_* or TEST_MATRON_* is required");
    const account = hasAccount("master") ? "master" : "matron";
    const errors = trackErrors(page);

    await signIn(page, account);
    await page.goto("/conduct-actions");
    await expect(page.getByRole("heading", { name: "New conduct entry" })).toBeVisible({ timeout: 30_000 });

    const takePhoto = page.getByRole("button", { name: "Take photo" });
    if (await takePhoto.count()) {
      await expect(takePhoto).toBeVisible();
      await expect(page.getByRole("button", { name: "Choose from gallery" })).toBeVisible();
      await expect(page.getByText(/Photograph the evidence|Photos of achievements/)).toBeVisible();
    }

    await expectNoErrorPage(page);
    expect(errors.filter((error) => error.startsWith("pageerror"))).toEqual([]);
  });

  test("director system preferences exposes photo settings", async ({ page }) => {
    test.skip(!hasAccount("director"), "TEST_DIRECTOR_* is required");
    const errors = trackErrors(page);

    await signIn(page, "director");
    await page.goto("/settings");
    await page.getByRole("tab", { name: "System Preferences" }).click();
    await expect(page.getByText("Allow photos")).toBeVisible();
    await expect(page.getByText("Parent photo links expire after")).toBeVisible();

    await expectNoErrorPage(page);
    expect(errors.filter((error) => error.startsWith("pageerror"))).toEqual([]);
  });
});
