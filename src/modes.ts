import type { CaptureFormat, CaptureOptions, CaptureRecord, JobAccepted } from "@pixelhook/sdk";
import { PixelhookError } from "@pixelhook/sdk";
import { baseName, OUTPUTS, saveCaptureFiles, uniqueName, writeJson } from "./files.js";
import { type Config, DEFAULT_FORMATS } from "./inputs.js";
import { publicText } from "./redact.js";
import { type Client, isOk, type Result } from "./types.js";

export const CONCURRENCY = 3;

export interface ModeOutcome {
  results: Result[];
  /** Extra step outputs (run-id, run-status). */
  outputs: Record<string, string>;
}

/** Runs `fn` over `items`, at most `limit` at a time. Stops starting new items once `stop()` is true. */
export async function pool<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
  stop: () => boolean = () => false,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !stop()) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

const errorText = (err: unknown) => publicText((err as Error)?.message ?? String(err));

/** Undefined when there are none, so that they are left out of the results. */
function warningsOf(record: CaptureRecord | undefined, submission: string[] = []): string[] | undefined {
  const all = [...submission, ...(record?.diagnostics?.warnings ?? [])].map(publicText);
  return all.length ? all : undefined;
}

function errorFields(err: unknown): Pick<Result, "status" | "creditsCharged" | "errorCode" | "errorMessage"> {
  if (err instanceof PixelhookError) {
    const body = (err.body ?? {}) as { status?: string; creditsCharged?: number };
    return {
      status: err.status === 422 && typeof body.status === "string" ? body.status : "error",
      creditsCharged: typeof body.creditsCharged === "number" ? body.creditsCharged : 0,
      errorCode: err.code ?? `HTTP_${err.status}`,
      errorMessage: publicText(err.message),
    };
  }
  return { status: "error", creditsCharged: 0, errorCode: "ACTION_ERROR", errorMessage: errorText(err) };
}

function errorId(err: unknown): string | null {
  const body = err instanceof PixelhookError ? (err.body as { id?: unknown } | undefined) : undefined;
  return typeof body?.id === "string" ? body.id : null;
}

/** One capture per URL x device profile, 3 at a time, files saved to output-dir. */
export async function runCaptures(client: Client, cfg: Config): Promise<ModeOutcome> {
  const used = new Set<string>();
  // With a preset and no device-profiles input, the preset picks the device.
  const devices: Array<string | undefined> = cfg.deviceProfiles.length ? cfg.deviceProfiles : [undefined];
  const jobs = cfg.urls.flatMap((url) =>
    devices.map((device) => ({ url, device, base: uniqueName(baseName(url, device ?? "preset"), used) })),
  );
  const results: Result[] = jobs.map(({ url, device }) => ({
    url: publicText(url),
    device: device ?? "preset",
    id: null,
    status: "skipped",
    files: [],
    creditsCharged: 0,
    errorCode: null,
  }));
  let failed = false;

  await pool(
    jobs.map((job, i) => ({ ...job, i })),
    CONCURRENCY,
    async ({ url, device, base, i }) => {
      const result = results[i];
      const options: CaptureOptions = {
        ...(cfg.fullPage === undefined ? {} : { fullPage: cfg.fullPage }),
        ...(cfg.waitForSelector ? { waitForSelector: cfg.waitForSelector } : {}),
        ...(cfg.preset ? { preset: cfg.preset } : {}),
        ...cfg.captureOptions,
        url,
        ...(device ? { deviceProfile: device } : {}),
        ...(cfg.formats.length ? { formats: cfg.formats } : {}),
      };
      let submitted: JobAccepted | undefined;
      try {
        submitted = await client.submitCapture(options);
        const record = await client.waitForCapture(submitted.id, { timeoutMs: cfg.timeoutMs });
        Object.assign(result, {
          id: record.id,
          status: record.status,
          creditsCharged: record.creditsCharged ?? 0,
          warnings: warningsOf(record, submitted.warnings),
        });
        // With a preset, the capture's own record says which formats and device the preset chose.
        const used = record as CaptureRecord & { formats?: CaptureFormat[]; deviceProfile?: string };
        if (!device && used.deviceProfile) result.device = used.deviceProfile;
        const formats = cfg.formats.length ? cfg.formats : (used.formats ?? DEFAULT_FORMATS);
        result.files = await saveCaptureFiles(client, record, formats, cfg.outputDir, base);
      } catch (err) {
        if (result.id) {
          // The capture ran; saving a file failed.
          Object.assign(result, { errorCode: "DOWNLOAD_FAILED", errorMessage: errorText(err) });
        } else {
          const record = err instanceof PixelhookError ? (err.body as CaptureRecord | undefined) : undefined;
          Object.assign(result, {
            id: errorId(err) ?? submitted?.id ?? null,
            ...errorFields(err),
            warnings: warningsOf(record, submitted?.warnings),
          });
        }
      }
      if (!isOk(result)) failed = true;
    },
    () => failed && cfg.failOnError,
  );
  return { results, outputs: {} };
}

const TEXT_FORMATS = new Set(Object.entries(OUTPUTS).filter(([, o]) => o.type === "text").map(([f]) => f));

/** Runs a Capture Flow, waits for the run, and saves the files of its captures. */
export async function runFlowMode(client: Client, cfg: Config): Promise<ModeOutcome> {
  const flowId = cfg.flowId!;
  let response: Awaited<ReturnType<Client["runFlow"]>>;
  try {
    response = await client.runFlow(flowId, { timeoutMs: cfg.timeoutMs });
  } catch (err) {
    return {
      results: [{ url: `flow:${flowId}`, device: "-", id: errorId(err), files: [], ...errorFields(err) }],
      outputs: { "run-status": "error" },
    };
  }
  const { run, captures } = response;
  const used = new Set<string>();
  const results: Result[] = [];
  for (const c of captures as Array<CaptureRecord & { formats?: CaptureFormat[]; deviceProfile?: string }>) {
    const url = c.targetUrl ? publicText(c.targetUrl) : `flow:${flowId}`;
    const device = c.deviceProfile ?? "-";
    const result: Result = {
      url,
      device,
      id: c.id,
      status: c.status,
      files: [],
      creditsCharged: c.creditsCharged ?? 0,
      errorCode: c.status === "completed" ? null : (c.errorCode ?? "CAPTURE_FAILED"),
      errorMessage: c.errorMessage ? publicText(c.errorMessage) : undefined,
      warnings: warningsOf(c),
    };
    if (result.status === "completed" && c.formats?.length) {
      try {
        let record: CaptureRecord = c;
        if (!c.extractedJson && c.formats.some((f) => TEXT_FORMATS.has(f))) {
          record = (await client.getCapture(c.id)).capture as CaptureRecord;
        }
        const base = uniqueName(c.targetUrl ? baseName(c.targetUrl, device) : `flow-${run.id}-${device}`, used);
        result.files = await saveCaptureFiles(client, record, c.formats, cfg.outputDir, base);
      } catch (err) {
        Object.assign(result, { errorCode: "DOWNLOAD_FAILED", errorMessage: errorText(err) });
      }
    }
    results.push(result);
  }
  const runFile = await writeJson(cfg.outputDir, `flow-run-${String(run.id).replace(/[^\w-]/g, "-")}.json`, response);
  // The run row holds the rest of the run's credits, so the rows add up to run.creditsCharged.
  const capturesTotal = results.reduce((n, r) => n + r.creditsCharged, 0);
  results.unshift({
    url: `flow:${flowId}`,
    device: "-",
    id: String(run.id),
    status: String(run.status),
    files: [runFile],
    creditsCharged: Math.max(0, (run.creditsCharged ?? 0) - capturesTotal),
    errorCode: run.status === "completed" ? null : "FLOW_RUN_FAILED",
    errorMessage: run.errorMessage ? publicText(run.errorMessage) : undefined,
  });
  return { results, outputs: { "run-id": String(run.id), "run-status": String(run.status) } };
}
