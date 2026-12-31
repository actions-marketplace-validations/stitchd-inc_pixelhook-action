import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PixelhookError } from "@pixelhook/sdk";
import { describe, expect, it } from "vitest";
import { pool, runCaptures, runFlowMode } from "../src/modes.js";
import { isOk } from "../src/types.js";
import { config, mockClient, tmp } from "./helpers.js";

const done = (id: string, credits = 1) => ({ id, status: "completed", creditsCharged: credits });

describe("pool", () => {
  it("runs at most `limit` tasks at once", async () => {
    let running = 0;
    let peak = 0;
    const seen: number[] = [];
    await pool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      seen.push(n);
      running--;
    });
    expect(peak).toBe(3);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});

describe("runCaptures", () => {
  it("sends only the preset when its settings were not overridden, and saves what it produced", async () => {
    const dir = tmp();
    const client = mockClient({
      capture: async () => ({ ...done("cap_1"), formats: ["jpeg"], deviceProfile: "pixel_8" }),
    });
    const { results } = await runCaptures(client, config({ urls: "https://a.dev", preset: "Mobile", "output-dir": dir }));
    expect(client.capture.mock.calls[0][0]).toEqual({ url: "https://a.dev/", preset: "Mobile" });
    expect(results[0]).toMatchObject({ device: "pixel_8", files: [path.join(dir, "a.dev-home-preset.jpg")] });
  });

  it("captures every url x device and saves the files", async () => {
    const dir = tmp();
    const cfg = config({
      urls: "https://a.dev/pricing, https://b.dev",
      "device-profiles": "desktop\niphone_15_pro",
      formats: "png,markdown",
      "wait-for-selector": "#app",
      preset: "Mobile dark",
      "capture-options": '{"blockAdsAndBanners": true, "fullPage": false}',
      "output-dir": dir,
    });
    let n = 0;
    const client = mockClient({
      capture: async () => ({ ...done(`cap_${++n}`, 2), extractedJson: { markdown: "# Page" } }),
    });
    const { results } = await runCaptures(client, cfg);

    expect(results).toHaveLength(4);
    expect(results.every((r) => r.status === "completed" && r.errorCode === null && r.creditsCharged === 2)).toBe(true);
    expect(results.map((r) => `${r.url} ${r.device}`)).toEqual([
      "https://a.dev/pricing desktop",
      "https://a.dev/pricing iphone_15_pro",
      "https://b.dev/ desktop",
      "https://b.dev/ iphone_15_pro",
    ]);
    expect(results[0].files).toEqual([
      path.join(dir, "a.dev-pricing-desktop.png"),
      path.join(dir, "a.dev-pricing-desktop.md"),
    ]);
    expect(readFileSync(path.join(dir, "b.dev-home-iphone_15_pro.md"), "utf8")).toBe("# Page");
    expect(client.capture).toHaveBeenCalledWith(
      {
        url: "https://a.dev/pricing",
        deviceProfile: "desktop",
        formats: ["png", "markdown"],
        fullPage: false, // capture-options wins over full-page
        waitForSelector: "#app",
        preset: "Mobile dark",
        blockAdsAndBanners: true,
      },
      { timeoutMs: 300_000 },
    );
  });

  const failing = () => {
    let n = 0;
    return mockClient({
      capture: async ({ url }: { url: string }) => {
        n++;
        if (url.includes("broken")) {
          throw new PixelhookError("Selector #app not found", 422, "WAIT_FOR_SELECTOR_TIMEOUT", {
            id: `cap_${n}`,
            status: "failed",
            creditsCharged: 0,
          });
        }
        await new Promise((r) => setTimeout(r, 10));
        return done(`cap_${n}`);
      },
    });
  };
  const urls = ["https://broken.dev", ...Array.from({ length: 6 }, (_, i) => `https://ok${i}.dev`)].join("\n");

  it("keeps going after a failure with fail-on-error: false", async () => {
    const client = failing();
    const { results } = await runCaptures(client, config({ urls, "fail-on-error": "false", "output-dir": tmp() }));
    expect(client.capture).toHaveBeenCalledTimes(7);
    expect(results[0]).toMatchObject({
      status: "failed",
      id: "cap_1",
      errorCode: "WAIT_FOR_SELECTOR_TIMEOUT",
      errorMessage: "Selector #app not found",
      files: [],
    });
    expect(results.slice(1).every((r) => r.status === "completed" && r.files.length === 1)).toBe(true);
  });

  it("stops starting new captures after a failure with fail-on-error: true", async () => {
    const client = failing();
    const { results } = await runCaptures(client, config({ urls, "output-dir": tmp() }));
    // The first 3 start together; the failure stops the rest from starting.
    expect(client.capture).toHaveBeenCalledTimes(3);
    expect(results[0].status).toBe("failed");
    expect(results.filter((r) => r.status === "completed")).toHaveLength(2);
    expect(results.filter((r) => r.status === "skipped")).toHaveLength(4);
  });

  it("reports a failed download and connection errors", async () => {
    const client = mockClient({
      capture: async ({ url }: { url: string }) => {
        if (url.includes("down")) throw new PixelhookError("fetch failed", 0, "CONNECTION_ERROR");
        return done("cap_ok");
      },
      downloadArtifact: async () => {
        throw new PixelhookError("Not found", 404, "ARTIFACT_NOT_FOUND");
      },
    });
    const { results } = await runCaptures(client, config({ urls: "https://a.dev\nhttps://down.dev", "fail-on-error": "false", "output-dir": tmp() }));
    expect(results[0]).toMatchObject({ id: "cap_ok", status: "completed", errorCode: "DOWNLOAD_FAILED", creditsCharged: 1 });
    // The capture was accepted, and can still finish.
    expect(results[1]).toMatchObject({ id: "job_2", status: "error", errorCode: "CONNECTION_ERROR" });
  });

  it("has no id for a capture that was refused", async () => {
    const client = mockClient({
      submitCapture: async () => {
        throw new PixelhookError("No credits left", 402, "QUOTA_EXCEEDED");
      },
    });
    const { results } = await runCaptures(client, config({ urls: "https://a.dev", "output-dir": tmp() }));
    expect(results[0]).toMatchObject({ id: null, status: "error", errorCode: "QUOTA_EXCEEDED" });
  });
});

describe("runFlowMode", () => {
  it("saves the run and its capture files, and sets run outputs", async () => {
    const dir = tmp();
    const client = mockClient({
      runFlow: async () => ({
        run: { id: "run_1", flowId: "flow_1", status: "completed", pagesCaptured: 2, creditsCharged: 5, errorMessage: null, startedAt: "" },
        captures: [
          { id: "cap_a", status: "completed", targetUrl: "https://a.dev/cart", deviceProfile: "desktop", formats: ["png", "markdown"], creditsCharged: 2 },
          { id: "cap_b", status: "failed", targetUrl: "https://a.dev/pay", deviceProfile: "desktop", errorCode: "SELECTOR_MISSING", creditsCharged: 0 },
        ],
      }),
      getCapture: async () => ({ capture: { id: "cap_a", status: "completed", extractedJson: { markdown: "# Cart" } } }),
    });
    const out = await runFlowMode(client, config({ mode: "flow", "flow-id": "flow_1", "output-dir": dir }));
    expect(out.outputs).toEqual({ "run-id": "run_1", "run-status": "completed" });
    expect(out.results.map((r) => [r.id, r.status, r.errorCode, r.creditsCharged])).toEqual([
      ["run_1", "completed", null, 3],
      ["cap_a", "completed", null, 2],
      ["cap_b", "failed", "SELECTOR_MISSING", 0],
    ]);
    expect(out.results[1].files.map((f) => path.basename(f))).toEqual(["a.dev-cart-desktop.png", "a.dev-cart-desktop.md"]);
    expect(existsSync(path.join(dir, "flow-run-run_1.json"))).toBe(true);
  });

  it("reports a flow that could not start", async () => {
    const client = mockClient({ runFlow: async () => Promise.reject(new PixelhookError("Flow is paused", 409, "FLOW_PAUSED")) });
    const out = await runFlowMode(client, config({ mode: "flow", "flow-id": "flow_1", "output-dir": tmp() }));
    expect(out.results[0]).toMatchObject({ status: "error", errorCode: "FLOW_PAUSED" });
    expect(out.outputs["run-status"]).toBe("error");
  });
});
