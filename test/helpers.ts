import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { vi } from "vitest";
import { type Config, parseInputs } from "../src/inputs.js";
import type { Client } from "../src/types.js";

export const tmp = () => mkdtempSync(path.join(tmpdir(), "pixelhook-action-"));

export function config(inputs: Record<string, string> = {}, eventUrl?: string): Config {
  return parseInputs((name) => ({ "api-key": "phk_test", ...inputs })[name] ?? "", eventUrl);
}

type Fn = (...args: any[]) => unknown;

/**
 * A client whose methods are all spies; pass implementations to override them. `capture` stands for a submission
 * and its wait: it gets the options and the wait options, and gives the record.
 */
export function mockClient(overrides: Partial<Record<keyof Client | "capture", Fn>> = {}) {
  const capture = vi.fn(overrides.capture ?? (async () => undefined));
  const running = new Map<string, unknown>();
  const impl: Record<keyof Client | "capture", Fn> = {
    submitCapture: async (options) => {
      const id = `job_${running.size + 1}`;
      running.set(id, options);
      return { id };
    },
    waitForCapture: async (id, wait) => capture(running.get(id), wait),
    downloadArtifact: async () => new Uint8Array([137, 80, 78, 71]),
    getCapture: async () => undefined,
    runFlow: async () => undefined,
    ...overrides,
    capture,
  };
  const spies = Object.fromEntries(Object.entries(impl).map(([k, f]) => [k, vi.isMockFunction(f) ? f : vi.fn(f)]));
  return spies as unknown as Client & Record<keyof Client | "capture", ReturnType<typeof vi.fn>>;
}
