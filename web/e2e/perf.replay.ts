import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, release, totalmem } from "node:os";
import { gzipSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import type { Manifest } from "../src/contracts";
import { type PerfRun, percentile } from "../src/perf";

/** docs/PERFORMANCE_BUDGET.md, for the reference device (MacBook Air M1, 1440×900 at DPR 2). */
const BUDGET = {
  frame_p95_ms: 16.7,
  frame_p99_ms: 25,
  step_p95_ms: 1.0,
  draw_calls: 150,
  shadow_calls: 60,
  triangles: 1_500_000,
  gpu_bytes: 256 * 2 ** 20,
  js_heap_bytes: 300 * 2 ** 20,
  world_bytes: 15 * 2 ** 20,
  js_gz_bytes: 2 ** 20,
} as const;
const RUNS = 3;
/** The south-wall camera stop: 30 m out from the CITE wall, looking at it (world frame x,y,z, yaw and pitch in radians). */
const STOP = "62.87,15.85,191.59,0.2958,0.08";
const REPORT = "perf_report.json";

const max = (values: readonly number[]) => values.reduce((a, b) => Math.max(a, b), -Infinity);

function summary(run: PerfRun) {
  return {
    frames: run.frame_ms.length,
    frame_ms: {
      p50: percentile(run.frame_ms, 50),
      p95: percentile(run.frame_ms, 95),
      p99: percentile(run.frame_ms, 99),
      max: max(run.frame_ms),
    },
    step_ms: { p95: percentile(run.step_ms, 95), max: max(run.step_ms) },
    draw_calls_max: max(run.calls),
    shadow_calls_max: max(run.shadow_calls),
    triangles_max: max(run.triangles),
    gpu_bytes: run.gpu_bytes,
    textures: run.textures,
    geometries: run.geometries,
    js_heap_bytes: run.js_heap_bytes,
  };
}

/** Gzipped bytes of the built JS, as the budget's "≤ 1 MB JS (gz)" counts them. */
function jsGzBytes(dir: string): number {
  return readdirSync(`${dir}/assets`)
    .filter((name) => name.endsWith(".js"))
    .reduce((sum, name) => sum + gzipSync(readFileSync(`${dir}/assets/${name}`)).byteLength, 0);
}

test("the spawn→goal replay on the real bake, measured against the performance budget", async ({
  page,
  browserName,
}, testInfo) => {
  test.setTimeout(RUNS * 240_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console.error: ${message.text()}`);
  });
  await page.route("**/route.json", (route) => route.fulfill({ path: "e2e/route.json" }));
  // Cross-origin isolation gives rAF timestamps 5 µs resolution instead of 100 µs, which reads a 16.67 ms vsync
  // interval as 16.6 or 16.8 ms. The page's assets are all same-origin, so it renders the same.
  await page.route(
    (url) => url.pathname === "/",
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          "cross-origin-opener-policy": "same-origin",
          "cross-origin-embedder-policy": "require-corp",
        },
      });
    },
  );
  const manifest = (await (await page.request.get("/manifest.json")).json()) as Manifest;

  const runs: PerfRun[] = [];
  const stops: PerfRun[] = [];
  for (let i = 0; i < RUNS; i++) {
    await page.goto(`/?replay=route.json&perf&stop=${STOP}`);
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    if (i === 0) {
      await expect
        .poll(
          async () => Number.parseFloat((await page.locator("#distance").textContent()) ?? ""),
          {
            timeout: 120_000,
          },
        )
        .toBeLessThan(120);
      const shot = testInfo.outputPath("walk.png");
      await page.screenshot({ path: shot });
      await testInfo.attach("walk", { path: shot, contentType: "image/png" });
    }
    await expect(page.locator("body")).toHaveAttribute("data-route", "done", { timeout: 200_000 });
    if (i === 0) {
      const shot = testInfo.outputPath("goal.png");
      await page.screenshot({ path: shot });
      await testInfo.attach("goal", { path: shot, contentType: "image/png" });
    }
    const run = await page.evaluate(() => window.perf);
    if (run === undefined) throw new Error("the replay published no window.perf");
    runs.push(run);
    await expect(page.locator("body")).toHaveAttribute("data-stop", "done", { timeout: 60_000 });
    if (i === 0) {
      const shot = testInfo.outputPath("stop.png");
      await page.screenshot({ path: shot });
      await testInfo.attach("stop", { path: shot, contentType: "image/png" });
    }
    const stop = await page.evaluate(() => window.perfStop);
    if (stop === undefined) throw new Error("the camera stop published no window.perfStop");
    stops.push(stop);
  }

  const first = runs[0] as PerfRun;
  expect(
    first.webgl_renderer,
    "frame times from a software renderer are not a GPU measurement",
  ).not.toMatch(/SwiftShader|llvmpipe|Software/i);
  const worst = (pick: (run: PerfRun) => number) => max([...runs, ...stops].map(pick));
  const measured = {
    frame_p95_ms: worst((r) => percentile(r.frame_ms, 95)),
    frame_p99_ms: worst((r) => percentile(r.frame_ms, 99)),
    step_p95_ms: max(runs.map((r) => percentile(r.step_ms, 95))),
    draw_calls: worst((r) => max(r.calls)),
    shadow_calls: worst((r) => max(r.shadow_calls)),
    triangles: worst((r) => max(r.triangles)),
    gpu_bytes: worst((r) => r.gpu_bytes.geometry + r.gpu_bytes.shadow_maps),
    js_heap_bytes: worst((r) => r.js_heap_bytes ?? Number.NaN),
    world_bytes: manifest.assets.reduce((sum, asset) => sum + asset.bytes, 0),
    js_gz_bytes: jsGzBytes("dist-bake"),
  };
  const results = Object.fromEntries(
    (Object.keys(BUDGET) as (keyof typeof BUDGET)[]).map((key) => [
      key,
      { measured: measured[key], budget: BUDGET[key], pass: measured[key] <= BUDGET[key] },
    ]),
  );
  const cpu = cpus()[0]?.model ?? "unknown";
  const report = {
    date: new Date().toISOString(),
    command: "npm run perf",
    device: {
      cpu,
      memory_gb: Math.round(totalmem() / 2 ** 30),
      os: `${process.platform} ${release()}`,
      browser: `${browserName} ${page.context().browser()?.version() ?? "unknown"}`,
      webgl_renderer: first.webgl_renderer,
      is_reference_device: /Apple M1\b/.test(cpu) && !/Pro|Max|Ultra/.test(cpu),
    },
    world_version: manifest.world_version,
    viewport: [1440, 900],
    device_scale_factor: 2,
    canvas_px: first.canvas_px,
    timer: "cross-origin isolated page: rAF and performance.now() at 5 µs resolution",
    note: "World bytes are the manifest's uncompressed asset sizes, an upper bound on the compressed download.",
    runs: runs.map(summary),
    south_wall_stop: { camera: STOP, runs: stops.map(summary) },
    results,
  };
  writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`);
  await testInfo.attach(REPORT, { path: REPORT, contentType: "application/json" });
  console.log(JSON.stringify({ device: report.device, results }, null, 2));

  expect(errors).toEqual([]);
  for (const [key, result] of Object.entries(results))
    expect(result.pass, `${key} ${result.measured} > ${result.budget}`).toBe(true);
});
