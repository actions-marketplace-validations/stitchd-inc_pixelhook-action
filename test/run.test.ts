import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PixelhookError } from "@pixelhook/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultClient, type Deps, type GitHubContext, run } from "../src/run.js";
import { mockClient, tmp } from "./helpers.js";

let dir: string;
let outputFile: string;
// The same for every test: core.summary keeps the first path that it reads.
const summaryFile = path.join(tmp(), "summary.md");
const savedEnv = { ...process.env };

function setInputs(inputs: Record<string, string>) {
  for (const [k, v] of Object.entries(inputs)) process.env[`INPUT_${k.toUpperCase()}`] = v;
}

/** Parses the GITHUB_OUTPUT file (name<<delimiter ... delimiter blocks). */
function outputs(): Record<string, string> {
  const text = readFileSync(outputFile, "utf8");
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/^(.+?)<<(.+)\n([\s\S]*?)\n\2$/gm)) out[m[1]] = m[3];
  return out;
}

function deps(context: Partial<GitHubContext>, client = mockClient()) {
  const octokit = {
    paginate: vi.fn(async () => []),
    rest: {
      users: { getAuthenticated: vi.fn(async () => ({ data: { login: "me" } })) },
      issues: {
        listComments: vi.fn(),
        createComment: vi.fn(async (_params: { issue_number: number; body: string }) => ({})),
        updateComment: vi.fn(async (_params: unknown) => ({})),
      },
    },
  };
  const d = {
    context: { eventName: "push", payload: {}, repo: { owner: "o", repo: "r" }, runId: 42, serverUrl: "https://github.com", ...context },
    createClient: vi.fn(() => client),
    uploadArtifact: vi.fn(async () => ({ id: 99 })),
    getOctokit: vi.fn(() => octokit),
  } satisfies Deps;
  return { ...d, octokit, client };
}

beforeEach(() => {
  dir = tmp();
  outputFile = path.join(dir, "output.txt");
  writeFileSync(outputFile, "");
  writeFileSync(summaryFile, "");
  process.env.GITHUB_OUTPUT = outputFile;
  process.env.GITHUB_STEP_SUMMARY = summaryFile;
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});

afterEach(() => {
  process.env = { ...savedEnv };
  process.exitCode = 0;
  vi.restoreAllMocks();
});

describe("run", () => {
  it("leaves query values out of everything it publishes, and still captures the full URL", async () => {
    const stdout = vi.mocked(process.stdout.write);
    const urls = "https://a.dev/?bypass=s3cret-1, https://a.dev/?bypass=s3cret-2";
    setInputs({
      "api-key": "phk_secret",
      urls,
      "output-dir": path.join(dir, "shots"),
      "comment-on-pr": "true",
      "github-token": "t",
      "fail-on-error": "false",
    });
    const client = mockClient({
      capture: vi.fn(async ({ url }) => {
        if (url.endsWith("2")) throw new PixelhookError(`${url} returned 500`, 422, "HTTP_STATUS_5XX", { id: "cap_2", status: "failed" });
        return { id: "cap_1", status: "completed", diagnostics: { warnings: [`${url} was slow`] } };
      }),
    });
    const d = deps({ eventName: "pull_request", payload: { pull_request: { number: 7 } } }, client);
    await run(d);

    expect(client.submitCapture.mock.calls.map(([o]) => o.url)).toEqual(urls.split(", "));
    const results = JSON.parse(outputs().results);
    expect(results.map((r: { url: string }) => r.url)).toEqual(Array(2).fill("https://a.dev/?bypass=REDACTED"));
    expect(results[0].files).toEqual([path.join(dir, "shots", "a.dev-bypass-desktop.png")]);
    const published = [
      stdout.mock.calls.map(([chunk]) => String(chunk)).join(""),
      readFileSync(outputFile, "utf8"),
      readFileSync(summaryFile, "utf8"),
      d.octokit.rest.issues.createComment.mock.calls[0][0].body,
    ];
    expect(published[0]).toContain("https://a.dev/?bypass=REDACTED was slow");
    expect(published[2]).toContain("returned 500");
    for (const text of published) expect(text).not.toContain("s3cret");
  });

  it("warns about capture options that Pixelhook ignored, also when the capture failed", async () => {
    const stdout = vi.mocked(process.stdout.write);
    setInputs({
      "api-key": "phk_secret",
      urls: "https://a.dev/ok, https://a.dev/bad",
      "output-dir": path.join(dir, "shots"),
      "capture-options": '{"fullpage":true}',
      "fail-on-error": "false",
    });
    const warnings = ["Unknown field fullpage was ignored. Did you mean fullPage?"];
    const client = mockClient({
      submitCapture: async ({ url }) => ({ id: url.endsWith("ok") ? "cap_ok" : "cap_bad", warnings }),
      waitForCapture: async (id) => {
        if (id === "cap_bad") throw new PixelhookError("Job still running", 0, "JOB_TIMEOUT");
        return { id, status: "completed" };
      },
    });
    await run(deps({}, client));
    const log = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
    expect(log).toContain(`::warning::https://a.dev/ok [desktop]: ${warnings[0]}`);
    expect(log).toContain(`::warning::https://a.dev/bad [desktop]: ${warnings[0]}`);
    // A capture that is still running can be looked up later.
    expect(JSON.parse(outputs()["capture-ids"])).toEqual(["cap_ok", "cap_bad"]);
  });

  it("captures the deployment_status URL, uploads files, writes outputs and summary", async () => {
    setInputs({ "api-key": "phk_secret", "output-dir": path.join(dir, "shots"), "device-profiles": "desktop,pixel_8" });
    const client = mockClient({ capture: vi.fn(async () => ({ id: "cap_1", status: "completed", creditsCharged: 1 })) });
    const d = deps(
      {
        eventName: "deployment_status",
        payload: { deployment_status: { state: "success", environment_url: "https://preview-123.example.com/" } },
      },
      client,
    );
    await run(d);

    expect(process.exitCode).not.toBe(1);
    expect(client.capture).toHaveBeenCalledTimes(2);
    expect(client.capture.mock.calls[0][0]).toMatchObject({ url: "https://preview-123.example.com/", deviceProfile: "desktop" });
    expect(d.uploadArtifact).toHaveBeenCalledWith(
      "pixelhook-captures",
      [path.join(dir, "shots", "preview-123.example.com-home-desktop.png"), path.join(dir, "shots", "preview-123.example.com-home-pixel_8.png")],
      path.join(dir, "shots"),
    );
    const out = outputs();
    expect(JSON.parse(out["capture-ids"])).toEqual(["cap_1", "cap_1"]);
    expect(out["credits-charged"]).toBe("2");
    expect(out["output-dir"]).toBe(path.join(dir, "shots"));
    expect(JSON.parse(out.results)[1]).toEqual({
      url: "https://preview-123.example.com/",
      device: "pixel_8",
      id: "cap_1",
      status: "completed",
      files: [path.join(dir, "shots", "preview-123.example.com-home-pixel_8.png")],
      creditsCharged: 1,
      errorCode: null,
    });
    const summary = readFileSync(summaryFile, "utf8");
    expect(summary).toContain("2 of 2 succeeded");
    expect(summary).toContain("https://github.com/o/r/actions/runs/42/artifacts/99");
    expect(d.getOctokit).not.toHaveBeenCalled();
  });

  it("masks the api key and fails with a clear message on bad input", async () => {
    setInputs({ "api-key": "phk_secret", urls: "javascript:alert(1)" });
    const writes: string[] = [];
    vi.mocked(process.stdout.write).mockImplementation((s) => (writes.push(String(s)), true));
    await run(deps({}));
    expect(writes.join("")).toContain("::add-mask::phk_secret");
    expect(writes.join("")).toContain('::error::Input "urls" must use http or https');
    expect(process.exitCode).toBe(1);
  });

  it("posts a pull request comment and fails when a capture fails", async () => {
    setInputs({ "api-key": "k", urls: "https://a.dev", "output-dir": dir, "comment-on-pr": "true", "github-token": "ghs_x" });
    const client = mockClient({
      capture: async () => {
        throw new PixelhookError("Target returned HTTP 503", 422, "TARGET_HTTP_ERROR", { id: "cap_9", status: "failed" });
      },
    });
    const d = deps({ eventName: "pull_request", payload: { pull_request: { number: 7 } } }, client);
    await run(d);

    expect(d.getOctokit).toHaveBeenCalledWith("ghs_x");
    const call = d.octokit.rest.issues.createComment.mock.calls[0][0];
    expect(call.issue_number).toBe(7);
    expect(call.body).toContain("<!-- pixelhook-github-action:pixelhook-captures -->");
    expect(call.body).toContain("failed (TARGET_HTTP_ERROR)");
    expect(d.uploadArtifact).not.toHaveBeenCalled(); // no files
    expect(process.exitCode).toBe(1);
  });

  it("only warns with fail-on-error: false", async () => {
    setInputs({ "api-key": "k", urls: "https://a.dev", "output-dir": dir, "fail-on-error": "false" });
    const client = mockClient({ capture: async () => Promise.reject(new PixelhookError("No credits", 402, "INSUFFICIENT_CREDITS")) });
    await run(deps({}, client));
    expect(process.exitCode).not.toBe(1);
    expect(JSON.parse(outputs().results)[0]).toMatchObject({ status: "error", errorCode: "INSUFFICIENT_CREDITS" });
  });

  it("does not print a malformed api key in the error", async () => {
    // The real client: base-url is a closed local port, so nothing is sent.
    setInputs({ "api-key": "phk_part1\nphk_part2", urls: "https://a.dev", "base-url": "http://127.0.0.1:1", "output-dir": dir });
    const writes: string[] = [];
    vi.mocked(process.stdout.write).mockImplementation((s) => (writes.push(String(s)), true));
    await run({ ...deps({}), createClient: defaultClient });
    expect(process.exitCode).toBe(1);
    const errors = writes.filter((w) => w.startsWith("::error"));
    expect(errors.join("")).toContain("apiKey contains");
    expect(errors.join("")).not.toContain("phk_part");
  });

  it("does not fail the step when the pull request comment cannot be written", async () => {
    setInputs({ "api-key": "k", urls: "https://a.dev", "output-dir": dir, "comment-on-pr": "true", "github-token": "t" });
    const client = mockClient({ capture: async () => ({ id: "c", status: "completed", creditsCharged: 1 }) });
    const d = deps({ eventName: "pull_request", payload: { pull_request: { number: 3 } } }, client);
    d.octokit.paginate.mockRejectedValueOnce(new Error("Resource not accessible by integration"));
    await run(d);
    expect(process.exitCode).not.toBe(1);
  });
});
