import type { PixelhookClient } from "@pixelhook/sdk";

/** The SDK methods the action uses (a subset, so tests can mock it). */
export type Client = Pick<PixelhookClient, "submitCapture" | "waitForCapture" | "downloadArtifact" | "getCapture" | "runFlow">;

export interface Result {
  /** Without its query values (redact.ts): it goes to logs, outputs and comments. */
  url: string;
  device: string;
  id: string | null;
  status: string;
  /** Paths of the saved files, relative to the workspace (they start with output-dir). */
  files: string[];
  creditsCharged: number;
  errorCode: string | null;
  errorMessage?: string;
  /** Capture options that Pixelhook ignored, and what else it reports about a capture. */
  warnings?: string[];
}

export const isOk = (r: Result) => r.status === "completed" && !r.errorCode;
