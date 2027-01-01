import { expect, test, type Page } from "@playwright/test";

type Edge = { source: string; target: string };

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
    await expect(page.getByTestId("button-create-code")).toBeDisabled();
    await page.getByTestId("input-measure-path").fill("/checkout/1");
    await page.getByTestId("button-create-code").click();
    const command = await page.getByTestId("text-measure-command").innerText();
    expect(command).toContain("cascadegraph-measure connect --path '/checkout/1'");
    const code = command.match(/--code (\S+)/)![1];

    // Play the part of the tool.
    const { edges } = (await (await page.request.get(`/api/v1/analyses/${id}`)).json()) as { edges: Edge[] };
    const entry = edges.find((e) => !edges.some((other) => other.target === e.source))!.source;
    const targets = [...new Set(edges.map((e) => e.target))];
    const connected = await page.request.post("/api/v1/agent/connect", {
      headers: { Authorization: `Bearer ${code}` },
      data: { tool_version: "0.2.0", entry_service: entry, targets },
    });
    expect(connected.status()).toBe(201);
    const authorization = { Authorization: `Bearer ${(await connected.json()).token}` };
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
