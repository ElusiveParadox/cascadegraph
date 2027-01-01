import { expect, test, type Page } from "@playwright/test";

const compose = `services:
  user-service:
    build: .
    privileged: true
    ports: ["8000:8000"]
    environment:
      - DB_USER=admin
      - DB_PASSWORD=e2e-fake-password
      - API_KEY=e2e-fake-key
      - DEBUG=True
    volumes:
      - .:/app
`;

async function openSecurityTab(page: Page) {
  const toggle = page.getByTestId("button-mobile-nav");
  if (await toggle.isVisible()) await toggle.click();
  await page.getByTestId("link-nav-security").filter({ visible: true }).click();
}

test("serious Compose problems are highlighted without showing secret values", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("input-source-files")).toBeEnabled();
  await page.getByTestId("input-source-files").setInputFiles({
    name: "compose.yaml", mimeType: "text/yaml", buffer: Buffer.from(compose),
  });
  await page.getByTestId("button-analyze-repository").click();
  await expect(page).toHaveURL(/\/analyses\/[^/]+$/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  try {
    // The service graph does not repeat the security warnings; the report lists them.
    await expect(page.getByTestId("text-stat-services")).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText(/Privileged container|Secret written|Security problems|security checks/i);

    await openSecurityTab(page);
    await expect(page).toHaveURL(new RegExp(`/security/${id}$`));
    const main = page.getByRole("main");
    await expect(main.locator('[data-testid^="card-security-"]')).toHaveCount(5);
    await expect(main).toContainText("Privileged container");
    await expect(main).toContainText("DB_PASSWORD");
    await expect(main).not.toContainText("e2e-fake");
    await page.getByTestId("button-security-1-evidence-0").click();
    await expect(main).toContainText("=[REDACTED]");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    expect(await (await page.request.get(`/api/v1/analyses/${id}`)).text()).not.toContain("e2e-fake");

    await page.goto(`/reports/${id}`);
    await expect(page.getByTestId("button-download-report")).toBeVisible();
    await expect(page.getByTestId("list-report-security")).toContainText("Privileged container");
    await expect(page.getByRole("main")).not.toContainText("e2e-fake");
  } finally {
    await page.request.delete(`/api/v1/analyses/${id}`);
  }
});

test("the security tab says when nothing is found", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("input-source-files")).toBeEnabled();
  await page.getByTestId("input-source-files").setInputFiles({
    name: "compose.yaml", mimeType: "text/yaml", buffer: Buffer.from("services:\n  api:\n    image: api\n"),
  });
  await page.getByTestId("button-analyze-repository").click();
  await expect(page).toHaveURL(/\/analyses\/[^/]+$/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  try {
    await openSecurityTab(page);
    await expect(page.getByText("None found")).toBeVisible();
    await expect(page.locator('[data-testid^="card-security-"]')).toHaveCount(0);
  } finally {
    await page.request.delete(`/api/v1/analyses/${id}`);
  }
});
