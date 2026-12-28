import { isOk, type Result } from "./types.js";

/** One line, no table breaks or HTML. */
export const cell = (value: unknown, max = 200) =>
  String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .slice(0, max);

export const totalCredits = (results: Result[]) => results.reduce((n, r) => n + (r.creditsCharged || 0), 0);

function statusText(r: Result): string {
  if (isOk(r)) return "completed";
  if (r.status === "skipped") return "skipped";
  return `${r.status}${r.errorCode ? ` (${r.errorCode})` : ""}`;
}

/** The results table shared by the job summary and the pull request comment. */
export function resultsTable(results: Result[], withFiles = true): string {
  const head = withFiles ? "| Page | Device | Status | Credits | Files |" : "| Page | Device | Status | Credits |";
  const sep = withFiles ? "| --- | --- | --- | --- | --- |" : "| --- | --- | --- | --- |";
  const rows = results.map((r) => {
    const cols = [cell(r.url), cell(r.device), cell(statusText(r)), String(r.creditsCharged ?? 0)];
    if (withFiles) cols.push(cell(r.files.map((f) => f.split(/[\\/]/).pop()).join(", "), 500));
    return `| ${cols.join(" | ")} |`;
  });
  return [head, sep, ...rows].join("\n");
}

export interface ReportLinks {
  runUrl?: string;
  artifactUrl?: string;
  artifactName?: string;
}

function linkLines(links: ReportLinks): string[] {
  const lines: string[] = [];
  if (links.artifactUrl) lines.push(`Files: [${cell(links.artifactName ?? "artifact")}](${links.artifactUrl})`);
  if (links.runUrl) lines.push(`Workflow run: [${links.runUrl.split("/").slice(-1)[0]}](${links.runUrl})`);
  return lines;
}

function errorLines(results: Result[]): string[] {
  const failed = results.filter((r) => !isOk(r) && r.status !== "skipped" && r.errorMessage);
  if (!failed.length) return [];
  return ["", "**Errors**", "", ...failed.map((r) => `- ${cell(r.url)} (${cell(r.device)}): ${cell(r.errorMessage, 300)}`)];
}

export function summaryMarkdown(
  mode: string,
  results: Result[],
  links: ReportLinks,
  details?: string,
  gateFailures: string[] = [],
): string {
  const ok = results.filter(isOk).length;
  return [
    `## Pixelhook ${mode}`,
    "",
    `${ok} of ${results.length} succeeded. Credits charged: ${totalCredits(results)}.`,
    "",
    resultsTable(results),
    ...errorLines(results),
    ...(gateFailures.length ? ["", "**Thresholds not met**", "", ...gateFailures.map((f) => `- ${cell(f)}`)] : []),
    ...(details ? ["", details] : []),
    ...(linkLines(links).length ? ["", ...linkLines(links)] : []),
    "",
  ].join("\n");
}

/** Hidden marker that identifies the action's comment. One comment per artifact name. */
export const commentMarker = (artifactName: string) => `<!-- pixelhook-github-action:${cell(artifactName, 100)} -->`;

export function commentBody(marker: string, mode: string, results: Result[], links: ReportLinks, gateFailures: string[] = []): string {
  const ok = results.filter(isOk).length;
  return [
    marker,
    `### Pixelhook ${mode}: ${ok} of ${results.length} succeeded`,
    "",
    resultsTable(results, false),
    "",
    `Credits charged: ${totalCredits(results)}`,
    ...(gateFailures.length ? ["", ...gateFailures.map((f) => `- Failed: ${cell(f)}`)] : []),
    ...(linkLines(links).length ? ["", ...linkLines(links)] : []),
    "",
  ].join("\n");
}

/** The parts of an Octokit client the comment upsert uses. */
export interface CommentApi {
  paginate: (
    route: any,
    params: any,
  ) => Promise<Array<{ id: number; body?: string | null; user?: { login?: string; type?: string } | null }>>;
  rest: {
    users: { getAuthenticated: () => Promise<{ data: { login: string } }> };
    issues: {
      listComments: unknown;
      createComment: (params: any) => Promise<unknown>;
      updateComment: (params: any) => Promise<unknown>;
    };
  };
}

/**
 * Updates the token owner's comment that carries `marker`, or creates one. Anyone can paste the marker
 * in a comment, and `pull-requests: write` lets the action edit that too, so the author is checked.
 */
export async function upsertComment(
  octokit: CommentApi,
  target: { owner: string; repo: string; issue_number: number },
  marker: string,
  body: string,
): Promise<"created" | "updated"> {
  const comments = await octokit.paginate(octokit.rest.issues.listComments, { ...target, per_page: 100 });
  const marked = comments.filter((c) => c.body?.startsWith(marker));
  let existing: (typeof marked)[number] | undefined;
  if (marked.length) {
    // A GitHub App token (GITHUB_TOKEN is one) can't ask who it is; its comments are by a bot.
    const login = await octokit.rest.users.getAuthenticated().then(
      (r) => r.data.login,
      () => undefined,
    );
    existing = marked.find((c) => (login ? c.user?.login === login : c.user?.type === "Bot"));
  }
  if (existing) {
    await octokit.rest.issues.updateComment({ owner: target.owner, repo: target.repo, comment_id: existing.id, body });
    return "updated";
  }
  await octokit.rest.issues.createComment({ ...target, body });
  return "created";
}
