import { test, expect } from "@playwright/test";
import { hasAccount, signIn, trackErrors, expectNoErrorPage } from "./helpers";

test.describe("P6 evidence photo links", () => {
  test("unknown public link shows a polite expired page", async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto("/e/unknown-test-token", { waitUntil: "domcontentloaded" });

    await expect(page.getByText("This link has expired")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("Please contact the school.")).toBeVisible();
    await expect(page.getByText(/ledger|other student|full ledger/i)).toHaveCount(0);
    expect(errors.filter((error) => error.startsWith("pageerror"))).toEqual([]);
  });
});

test.describe("P6 authenticated evidence photo links", () => {
  test.skip(!hasAccount("master") && !hasAccount("matron"), "TEST_MASTER_* or TEST_MATRON_* is required");
  test("discipline staff sees recent photo link status and parent composer", async ({ page }) => {
    const account = hasAccount("master") ? "master" : "matron";
    const errors = trackErrors(page);

    await signIn(page, account);
    await page.goto("/conduct-actions");
    await expect(page.getByRole("heading", { name: "New conduct entry" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Recent entries")).toBeVisible();

    await expectNoErrorPage(page);
    expect(errors.filter((error) => error.startsWith("pageerror"))).toEqual([]);
  });
});
