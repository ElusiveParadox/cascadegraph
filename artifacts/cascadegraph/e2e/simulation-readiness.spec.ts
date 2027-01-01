import { expect, test } from "@playwright/test";

test("an analysis without calls explains why it cannot be simulated", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("input-source-files")).toBeEnabled();
  await page.getByTestId("input-source-files").setInputFiles({
    name: "compose.yaml", mimeType: "text/yaml", buffer: Buffer.from("services:\n  user-service:\n    build: .\n"),
  });
  await page.getByTestId("button-analyze-repository").click();
  await expect(page).toHaveURL(/\/analyses\/[^/]+$/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  try {
    await page.getByTestId("link-to-simulation").click();
    await expect(page.getByTestId("status-cannot-simulate")).toContainText("1 service and no calls");
    await expect(page.getByTestId("button-run-simulation")).toHaveCount(0);
  } finally {
    await page.request.delete(`/api/v1/analyses/${id}`);
  }
});

test("values between the input steps still run", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("button-analyze-sample")).toBeEnabled();
  await page.getByTestId("button-analyze-sample").click();
  await page.waitForURL(/\/analyses\//);
  await page.goto(page.url().replace("/analyses/", "/simulation/"));
  await page.getByTestId("input-arrival_rate").fill("2.55");
  await page.getByTestId("input-failure_rate").fill("0.125");
  await page.getByTestId("button-run-simulation").click();
  await expect(page).toHaveURL(/\/comparison\//);
});
