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
  await expect(page.getByTestId("text-login-command")).toHaveText("cg login");
  // "How it works" offers the install command again, so no scrolling back up.
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await page.getByTestId("text-how-install-copy").click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("brew install elusiveparadox/tap/cascadegraph-measure");
  await expect(page.getByTestId("page-home")).not.toContainText(/\p{Extended_Pictographic}/u);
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
  // Nor a wide one: the moving dots on the trails must not add a sideways scroll.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByTestId("link-home-connect").scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
});

test("dark mode is kept for the workbench and left off the homepage", async ({ page }) => {
  const root = page.locator("html");
  await page.goto("/");
  await expect(page.getByTestId("button-analyze-sample")).toBeVisible();
  await expect(root).not.toHaveClass(/\bdark\b/);
  // On a phone the switch is inside the navigation menu.
  const openMenu = async () => {
    const menu = page.getByTestId("button-mobile-nav");
    if (await menu.isVisible()) await menu.click();
  };
  await openMenu();
  await page.getByTestId("button-theme").filter({ visible: true }).click();
  await expect(root).toHaveClass(/\bdark\b/);
  await page.reload();
  await expect(root).toHaveClass(/\bdark\b/);
  await page.goto("/about");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(root).not.toHaveClass(/\bdark\b/);
});

test("the sidebar leads with connecting a computer and has no validation tab", async ({ page, isMobile }) => {
  await page.goto("/");
  if (isMobile) await page.getByTestId("button-mobile-nav").click();
  const nav = page.getByRole("navigation", { name: "Workspace" });
  const order = await nav.locator('[data-testid^="link-nav-"]').evaluateAll(items => items.map(item => item.getAttribute("data-testid")));
  expect(order.slice(0, 3)).toEqual(["link-nav-home", "link-nav-connect", "link-nav-measure"]);
  expect(order).not.toContain("link-nav-validation");
  await nav.getByTestId("link-nav-connect").click();
  await expect(page).toHaveURL(/\/connect$/);
});

test("the header stays at the top once the page is scrolled", async ({ page }) => {
  await page.goto("/about");
  const header = page.locator("header[data-pinned]");
  await expect(header).toHaveAttribute("data-pinned", "false");
  await page.evaluate(() => window.scrollTo({ top: 900, behavior: "instant" }));
  await expect(header).toHaveAttribute("data-pinned", "true");
  await expect(header.getByRole("link")).toBeInViewport();
});
