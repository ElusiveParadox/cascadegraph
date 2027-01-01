import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

type Edge = { source: string; target: string };
type Hello = { entry_service: string; targets: string[]; callers?: string[] };

// Play the part of the tool's `login` command: get a code, then collect the token.
async function toolLogin(page: Page, hello: Hello) {
  const started = await page.request.post("/api/v1/agent/login", { data: { tool_version: "0.3.0", ...hello } });
  expect(started.status()).toBe(201);
  const { code, secret } = (await started.json()) as { code: string; secret: string };
  expect(code).toMatch(/^[A-Z0-9]{12}$/);
  const collect = async () => {
    const status = await page.request.post("/api/v1/agent/login/status", { headers: { Authorization: `Bearer ${code}.${secret}` } });
    return { Authorization: `Bearer ${(await status.json()).token}` };
  };
  return { code, collect };
}

// Typed by hand, so lower case and grouped in fours.
async function enterCode(page: Page, code: string) {
  await page.getByTestId("input-login-code").fill(code.toLowerCase().match(/.{4}/g)!.join("-"));
  await page.getByTestId("button-connect").click();
}

async function openMeasureTab(page: Page) {
  const toggle = page.getByTestId("button-mobile-nav");
  if (await toggle.isVisible()) await toggle.click();
  await page.getByTestId("link-nav-measure").filter({ visible: true }).click();
}

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test("a connected tool runs the stress test started on the Measure tab", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("button-analyze-sample")).toBeEnabled();
  await page.getByTestId("button-analyze-sample").click();
  await page.waitForURL(/\/analyses\/[^/]+$/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  try {
    await openMeasureTab(page);
    await expect(page).toHaveURL(new RegExp(`/measure/${id}$`));
    await expect(page.getByText("No results yet")).toBeVisible();
    await expect(page.getByTestId("text-install-command")).toContainText("brew install");

    // Nothing that could break out of the quoted argument produces a command.
    await page.getByTestId("input-measure-path").fill("/x';rm");
    await expect(page.getByTestId("text-measure-command")).toHaveCount(0);
    await page.getByTestId("input-measure-path").fill("/checkout/1");
    await expect(page.getByTestId("text-measure-command")).toContainText("cascadegraph-measure login --server http://127.0.0.1:18081 --path '/checkout/1'");
    await expect(page.getByTestId("button-connect")).toBeDisabled();

    const { edges } = (await (await page.request.get(`/api/v1/analyses/${id}`)).json()) as { edges: Edge[] };
    const entry = edges.find((e) => !edges.some((other) => other.target === e.source))!.source;
    const targets = [...new Set(edges.map((e) => e.target))];
    const login = await toolLogin(page, { entry_service: entry, targets });
    await enterCode(page, login.code);
    await expect(page.getByTestId("section-connection")).toContainText("building and starting");
    const authorization = await login.collect();
    const poll = async () => (await (await page.request.post("/api/v1/agent/poll", { headers: authorization })).json()).job;
    expect(await poll()).toBeNull();

    await expect(page.getByTestId("section-connection")).toContainText("ready for tests", { timeout: 15_000 });
    await page.getByTestId("input-test-requests").fill("2000");
    await expect(page.getByTestId("button-run-test")).toBeDisabled();
    await page.getByTestId("input-test-requests").fill("20");
    await page.getByTestId("button-run-test").click();
    await expect(page.getByTestId("button-run-test")).toContainText("Waiting for your computer");

    const job = await poll();
    expect(job).toMatchObject({ kind: "stress", requests: 20, concurrency: 10, fault: "none" });
    const sent = await page.request.post("/api/v1/agent/results", {
      headers: authorization,
      data: {
        job_id: job.id,
        stress: {
          requests: 20, elapsed_ms: 2000, p50_ms: 40, p95_ms: 80, p99_ms: 90, max_ms: 95,
          statuses: [{ status: 200, count: 20 }],
          calls: edges.map((e) => ({ caller: e.source, target: e.target, total: 20 })),
        },
      },
    });
    expect(sent.status()).toBe(201);

    // The page notices the results by itself.
    await expect(page.getByTestId("section-measurement")).toContainText("not verified by CascadeGraph", { timeout: 15_000 });
    const result = page.getByTestId("section-stress-run");
    await expect(result).toContainText("200 ×20");
    await expect(result).toContainText("95 ms");
    await expect(result.getByText("match").first()).toBeVisible();
    expect(await fits(page)).toBe(true);

    await page.getByTestId("button-disconnect").click();
    await expect(page.getByTestId("input-measure-path")).toBeVisible();
    expect((await page.request.post("/api/v1/agent/poll", { headers: authorization })).status()).toBe(401);
  } finally {
    await page.request.delete(`/api/v1/analyses/${id}`);
  }
});

test("a project without uploaded source connects from the code page", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("button-analyze-sample")).toBeEnabled();
  const login = await toolLogin(page, { entry_service: "edge-api", targets: ["stock"] });
  await page.goto("/connect");

  await enterCode(page, "AAAABBBBCCCC");
  await expect(page.getByTestId("status-error")).toContainText("wrong, already used or expired");
  await enterCode(page, login.code);
  await page.waitForURL(/\/measure\/[^/]+$/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  try {
    await expect(page.getByTestId("section-connection")).toContainText("edge-api");
    const authorization = await login.collect();
    expect((await page.request.post("/api/v1/agent/poll", { headers: authorization })).status()).toBe(200);
    await expect(page.getByTestId("section-connection")).toContainText("ready for tests", { timeout: 15_000 });
    expect(await fits(page)).toBe(true);

    await page.goto("/");
    await expect(page.getByTestId(`link-analysis-${id}`)).toHaveAttribute("href", `/measure/${id}`);
    await page.goto(`/analyses/${id}`);
    await expect(page.getByText("Waiting for your computer")).toBeVisible();

    // What the tool sends after reading the project; the open page picks it up.
    const report = JSON.parse(await readFile(new URL("./fixtures/local-report.json", import.meta.url), "utf8"));
    const sent = await page.request.post("/api/v1/agent/analysis", { headers: authorization, data: report });
    expect(sent.status()).toBe(201);
    await expect(page.getByTestId("text-stat-services")).toBeVisible({ timeout: 15_000 });
    expect(await fits(page)).toBe(true);

    await page.goto(`/security/${id}`);
    await expect(page.getByRole("main")).toContainText("Privileged container");
    await expect(page.getByTestId("text-code-not-sent").first()).toBeVisible();
    expect(await fits(page)).toBe(true);

    await page.goto(`/reports/${id}`);
    await expect(page.getByTestId("list-report-security")).toContainText("Privileged container");
    expect(await fits(page)).toBe(true);

    await page.goto(`/simulation/${id}`);
    await page.getByTestId("input-requests").fill("5");
    await page.getByTestId("button-run-simulation").click();
    await expect(page.getByTestId("text-amplification-baseline")).toBeVisible();

    await page.goto("/");
    await expect(page.getByTestId(`link-analysis-${id}`)).toHaveAttribute("href", `/analyses/${id}`);
  } finally {
    await page.request.delete(`/api/v1/analyses/${id}`);
  }
});
