import { test, expect } from "@playwright/test";
import { accounts, hasAccount, signIn, trackErrors, expectNoErrorPage } from "./helpers";

test.describe("P4 owner overview and reports", () => {
  test("owner overview cards and school-grouped staff setup render", async ({ page }) => {
    test.skip(!hasAccount("owner"), "TEST_OWNER_* is required");
    const errors = trackErrors(page);

    await signIn(page, "owner");
    await page.goto("/platform");
    await expect(page.getByText("Active schools")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Trial schools")).toBeVisible();
    await expect(page.getByText("Payments this month")).toBeVisible();
    await expect(page.getByText("Paid until / renewal due")).toBeVisible();

    await page.getByRole("button", { name: "Staff setup" }).click();
    await expect(page.getByPlaceholder("Search staff name or email")).toBeVisible();
    await expect(page.getByText("All schools")).toBeVisible();

    await expectNoErrorPage(page);
    expect(errors.filter((error) => error.startsWith("pageerror"))).toEqual([]);
  });

  test("director reports has filtered overview, classes, and good-deeds tabs", async ({ page }) => {
    test.skip(!hasAccount("director"), "TEST_DIRECTOR_* is required");
    const errors = trackErrors(page);

    await signIn(page, "director");
    await page.goto("/reports");
    await expect(page.getByRole("heading", { name: "Conduct reports" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("All academic years")).toBeVisible();
    await expect(page.getByRole("button", { name: "Classes" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Good deeds" })).toBeVisible();

    await page.getByRole("button", { name: "Classes" }).click();
    await expect(page.getByText("Class conduct ranking")).toBeVisible();
    await expect(page.getByText("Best behaved class")).toBeVisible();
    await expect(page.getByText("Needs attention")).toBeVisible();

    await page.getByRole("button", { name: "Good deeds" }).click();
    await expect(page.getByText("Good deeds by category")).toBeVisible();
    await expect(page.getByText("Good deeds by class")).toBeVisible();

    await expectNoErrorPage(page);
    expect(errors.filter((error) => error.startsWith("pageerror"))).toEqual([]);
  });
});
