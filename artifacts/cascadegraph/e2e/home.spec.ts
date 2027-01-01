import { expect, test } from "@playwright/test";

// CI has no Clerk key, so this covers the homepage itself; src/lib/access.test.ts
// covers who is sent to it.
test("the homepage explains the product and leads into the workbench", async ({ page }) => {
  await page.goto("/about");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("retries multiply");
  await expect(page.getByRole("heading", { name: "How it works" })).toBeVisible();
  await page.getByTestId("link-home-open").first().click();
  await expect(page.getByTestId("button-analyze-sample")).toBeVisible();
});

test("the homepage fits a phone screen", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/about");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
