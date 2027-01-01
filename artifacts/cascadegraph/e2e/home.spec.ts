import { expect, test } from "@playwright/test";

// CI has no Clerk key, so this covers the homepage itself; src/lib/access.test.ts
// covers who is sent to it.
test("the homepage leads with the install command, not sign-up", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/about");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("retries multiply");
  await expect(page.getByRole("heading", { name: "How it works" })).toBeVisible();
  await page.getByTestId("text-install-command-copy").click();
  await expect(page.getByTestId("text-install-command-copy")).toContainText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("brew install elusiveparadox/tap/cascadegraph-measure");
  await expect(page.getByTestId("text-login-command")).toContainText("cascadegraph-measure login --server");
  await expect(page.getByRole("link", { name: /sign up|create .*account/i })).toHaveCount(0);
  await page.getByTestId("link-home-connect").click();
  await expect(page.getByTestId("input-login-code")).toBeVisible();
  await page.goto("/about");
  await page.getByTestId("link-home-open").click();
  await expect(page.getByTestId("button-analyze-sample")).toBeVisible();
});

test("the homepage fits a phone screen", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/about");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
