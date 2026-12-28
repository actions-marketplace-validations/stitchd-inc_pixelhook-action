import { CAPTURE_FORMATS, type CaptureFormat } from "@pixelhook/sdk";

export const MODES = ["capture", "flow", "audit", "compare"] as const;
export type Mode = (typeof MODES)[number];

export const DEVICE_PROFILES = [
  "desktop",
  "desktop_1440p",
  "desktop_4k",
  "laptop",
  "ipad_pro",
  "iphone_15_pro",
  "pixel_8",
] as const;

export const IMAGE_FORMATS: readonly CaptureFormat[] = ["png", "jpeg", "avif", "webp", "tiff", "gif"];

export const SCORE_CATEGORIES = ["overall", "performance", "accessibility", "seo", "security"] as const;
export type ScoreCategory = (typeof SCORE_CATEGORIES)[number];

export const DEFAULT_FORMATS: readonly CaptureFormat[] = ["png"];

/** `all`: one threshold for the overall score and every category the report has. */
export type MinScore = { all: number } | { categories: Partial<Record<ScoreCategory, number>> };

/** Capture options that the action sets itself, from its own inputs. */
const RESERVED_OPTIONS = ["url", "html", "formats", "deviceProfile", "webhookUrl", "byosUploadUrl"];

export interface Config {
  apiKey: string;
  baseUrl: string;
  mode: Mode;
  urls: string[];
  /** Empty (and `fullPage` undefined) when a preset is used and the input was not set: the preset decides. */
  formats: CaptureFormat[];
  deviceProfiles: string[];
  fullPage?: boolean;
  waitForSelector?: string;
  captureOptions: Record<string, unknown>;
  preset?: string;
  flowId?: string;
  url?: string;
  minScore?: MinScore;
  profiles: string[];
  outputDir: string;
  uploadArtifact: boolean;
  artifactName: string;
  failOnError: boolean;
  timeoutMs: number;
  commentOnPr: boolean;
  githubToken: string;
}

export type InputReader = (name: string) => string;

export class InputError extends Error {}

export function parseList(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * One URL per line, or several separated by commas. A comma only separates when another
 * http(s) URL follows it, because commas are allowed in URLs (`/compare?ids=1,2`).
 */
export function parseUrlList(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/\n|,(?=\s*https?:\/\/)/i)
        .map((s) => s.trim().replace(/,+$/, "").trim())
        .filter(Boolean),
    ),
  ];
}

export function parseBool(name: string, value: string, fallback: boolean): boolean {
  const v = value.trim().toLowerCase();
  if (v === "") return fallback;
  if (v === "true") return true;
  if (v === "false") return false;
  throw new InputError(`Input "${name}" must be true or false, got "${value}".`);
}

export function parseUrl(name: string, value: string): string {
  let url: URL;
  try {
    // Without this, "https://a.dev, b.dev" would be read as one URL.
    if (/\s/.test(value)) throw new Error("whitespace");
    url = new URL(value);
    if (url.hostname.includes(",")) throw new Error("comma in the host");
  } catch {
    throw new InputError(`Input "${name}" has an invalid URL: "${value}".`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new InputError(`Input "${name}" must use http or https: "${value}".`);
  }
  if (url.username || url.password) {
    throw new InputError(`Input "${name}" must not contain credentials. Use "capture-options" with httpAuth.`);
  }
  return url.href;
}

/** The API key is sent to this address, so it must be encrypted (except on this machine). */
export function parseBaseUrl(value: string): string {
  const url = new URL(parseUrl("base-url", value));
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new InputError(`Input "base-url" must use https: "${value}". The API key would be sent unencrypted.`);
  }
  return value;
}

function oneOf<T extends string>(name: string, value: string, allowed: readonly T[]): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new InputError(`Input "${name}" has an unknown value "${value}". Use one of: ${allowed.join(", ")}.`);
  }
  return value as T;
}

export function parseFormats(value: string): CaptureFormat[] {
  const formats = parseList(value || DEFAULT_FORMATS.join(",")).map((f) => oneOf("formats", f.toLowerCase(), CAPTURE_FORMATS));
  const images = formats.filter((f) => IMAGE_FORMATS.includes(f));
  if (images.length > 1) {
    throw new InputError(`Input "formats" can have only one image format, got: ${images.join(", ")}.`);
  }
  return formats;
}

export function parseCaptureOptions(value: string): Record<string, unknown> {
  if (!value.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (err) {
    throw new InputError(`Input "capture-options" is not valid JSON: ${(err as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new InputError(`Input "capture-options" must be a JSON object.`);
  }
  const reserved = Object.keys(parsed).filter((k) => RESERVED_OPTIONS.includes(k));
  if (reserved.length) {
    throw new InputError(
      `Input "capture-options" must not set ${reserved.join(", ")}. Use the urls, formats and device-profiles inputs.`,
    );
  }
  return parsed as Record<string, unknown>;
}

function parseScore(name: string, value: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n) || n < 0 || n > 100) {
    throw new InputError(`Input "${name}" must be a number from 0 to 100, got "${value}".`);
  }
  return n;
}

/** `80` (every score) or `overall=80, accessibility=90` (only those scores). */
export function parseMinScore(value: string): MinScore | undefined {
  const entries = parseList(value);
  if (entries.length === 0) return undefined;
  if (entries.length === 1 && !entries[0].includes("=")) return { all: parseScore("min-score", entries[0]) };
  const categories: Partial<Record<ScoreCategory, number>> = {};
  for (const entry of entries) {
    const [key, score, extra] = entry.split("=").map((s) => s.trim());
    if (score === undefined || extra !== undefined) {
      throw new InputError(`Input "min-score" must be a number or category=number pairs, got "${entry}".`);
    }
    categories[oneOf("min-score", key.toLowerCase(), SCORE_CATEGORIES)] = parseScore("min-score", score);
  }
  return { categories };
}

function parsePositiveInt(name: string, value: string, fallback: number): number {
  if (!value.trim()) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new InputError(`Input "${name}" must be a positive whole number.`);
  return n;
}

/**
 * Reads and validates every input. `eventUrl` (from a deployment_status event) is used when the
 * workflow gives no URL.
 */
export function parseInputs(read: InputReader, eventUrl?: string): Config {
  const get = (name: string) => read(name).trim();
  const apiKey = get("api-key");
  if (!apiKey) throw new InputError(`Input "api-key" is required. Pass \${{ secrets.PIXELHOOK_API_KEY }}.`);
  const mode = oneOf("mode", get("mode") || "capture", MODES);
  const preset = get("preset") || undefined;
  // An input that was not set gets its default, unless there is a preset: that must not be overridden.
  const isSet = (name: string) => !preset || get(name) !== "";

  const config: Config = {
    apiKey,
    baseUrl: parseBaseUrl(get("base-url") || "https://pixelhook.dev"),
    mode,
    urls: [],
    formats: isSet("formats") ? parseFormats(get("formats")) : [],
    deviceProfiles: isSet("device-profiles")
      ? parseList(get("device-profiles") || "desktop").map((d) => oneOf("device-profiles", d, DEVICE_PROFILES))
      : [],
    fullPage: isSet("full-page") ? parseBool("full-page", get("full-page"), true) : undefined,
    waitForSelector: get("wait-for-selector") || undefined,
    captureOptions: parseCaptureOptions(get("capture-options")),
    preset,
    profiles: [],
    outputDir: get("output-dir") || "pixelhook-captures",
    uploadArtifact: parseBool("upload-artifact", get("upload-artifact"), true),
    artifactName: get("artifact-name") || "pixelhook-captures",
    failOnError: parseBool("fail-on-error", get("fail-on-error"), true),
    timeoutMs: parsePositiveInt("timeout-seconds", get("timeout-seconds"), 300) * 1000,
    commentOnPr: parseBool("comment-on-pr", get("comment-on-pr"), false),
    githubToken: get("github-token"),
  };
  if (config.commentOnPr && !config.githubToken) {
    throw new InputError(`Input "comment-on-pr" needs "github-token".`);
  }

  if (mode === "capture") {
    const urls = parseUrlList(get("urls"));
    if (urls.length === 0 && eventUrl) urls.push(eventUrl);
    if (urls.length === 0) {
      throw new InputError(`Input "urls" is required in capture mode (or run on a deployment_status event).`);
    }
    config.urls = urls.map((u) => parseUrl("urls", u));
  } else if (mode === "flow") {
    config.flowId = get("flow-id");
    if (!config.flowId) throw new InputError(`Input "flow-id" is required in flow mode.`);
  } else {
    const url = get("url") || eventUrl;
    if (!url) throw new InputError(`Input "url" is required in ${mode} mode (or run on a deployment_status event).`);
    config.url = parseUrl("url", url);
    if (mode === "audit") config.minScore = parseMinScore(get("min-score"));
    if (mode === "compare") {
      config.profiles = parseList(get("profiles") || "desktop,iphone_15_pro").map((p) =>
        oneOf("profiles", p, DEVICE_PROFILES),
      );
      if (config.profiles.length < 2 || config.profiles.length > 4) {
        throw new InputError(`Input "profiles" needs 2 to 4 device profiles.`);
      }
    }
  }
  return config;
}
