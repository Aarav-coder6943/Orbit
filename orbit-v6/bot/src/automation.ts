// ORBIT 4.0 Phase 5 — automation ecosystem (pure logic, unit-tested).
//
// Coordinates external automation systems instead of reimplementing them:
//   - GitHub Actions: workflow_dispatch + repository_dispatch (official API)
//   - n8n: authenticated webhook trigger + callback webhook for results
//
// Every dispatch creates an execution record (automation_runs) that is only
// marked COMPLETED when the external system CONFIRMS success (run conclusion
// from the GitHub API, or a signed callback from n8n). No confirmation within
// AUTO_TIMEOUT_MS → FAILED with "no confirmation received" — we never claim
// success we did not observe.

// ---------- Types ----------

export type AutoKind = "github" | "github_event" | "n8n";
export type AutoStatus = "DISPATCHED" | "RUNNING" | "COMPLETED" | "FAILED";

export interface AutomationRun {
  id: string;
  kind: AutoKind;
  target: string;
  external_id: string | null;
  status: AutoStatus;
  conclusion: string | null;
  request_json: string;
  detail: string | null;
  chat_id: number;
  dispatched_at: string;
  finished_at: string | null;
}

export const AUTO_TIMEOUT_MS = 6 * 3600_000; // no confirmation in 6h → FAILED
export const MAX_INPUTS = 20;
export const MAX_REQUEST_BYTES = 4096;

// ---------- Validation (GitHub) ----------

/** Workflow file name only — no separators, so no path traversal into the repo. */
export function validateWorkflowFile(name: string): { ok: true } | { ok: false; error: string } {
  if (!/^[\w][\w.-]{0,98}\.ya?ml$/.test(name)) {
    return { ok: false, error: `invalid workflow file '${name.slice(0, 60)}' — expected e.g. orbit-e2e.yml` };
  }
  if (name.includes("..")) return { ok: false, error: "workflow name may not contain '..'" };
  return { ok: true };
}

export function validateRef(ref: string): { ok: true } | { ok: false; error: string } {
  if (!/^[\w.\-/]{1,100}$/.test(ref) || ref.includes("..")) {
    return { ok: false, error: `invalid ref '${ref.slice(0, 60)}' — expected a branch/tag/sha` };
  }
  return { ok: true };
}

export function validateEventType(t: string): { ok: true } | { ok: false; error: string } {
  if (!/^[\w][\w.-]{0,63}$/.test(t)) {
    return { ok: false, error: `invalid event type '${t.slice(0, 60)}'` };
  }
  return { ok: true };
}

/** Workflow inputs are strings by GitHub's design: k=v pairs, bounded. */
export function parseInputs(pairs: string[]): { ok: true; inputs: Record<string, string> } | { ok: false; error: string } {
  const inputs: Record<string, string> = {};
  let bytes = 0;
  if (pairs.length > MAX_INPUTS) return { ok: false, error: `too many inputs (max ${MAX_INPUTS})` };
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq <= 0) return { ok: false, error: `bad input '${pair.slice(0, 40)}' — use key=value` };
    const key = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (!/^[\w-]{1,64}$/.test(key)) return { ok: false, error: `invalid input key '${key.slice(0, 40)}'` };
    if (value.length > 500) return { ok: false, error: `input '${key}' too long (max 500 chars)` };
    if (/[\u0000-\u0008\u000b-\u001f]/.test(value)) return { ok: false, error: `input '${key}' contains control characters` };
    bytes += key.length + value.length;
    if (bytes > MAX_REQUEST_BYTES) return { ok: false, error: "inputs exceed size limit" };
    inputs[key] = value;
  }
  return { ok: true, inputs };
}

/** JSON payload (repository_dispatch / n8n): object, scalar values, bounded. */
export function parseJsonPayload(raw: string | undefined): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  if (raw === undefined || raw.trim() === "") return { ok: true, payload: {} };
  if (raw.length > MAX_REQUEST_BYTES) return { ok: false, error: `payload too large (max ${MAX_REQUEST_BYTES} chars)` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "payload is not valid JSON" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "payload must be a JSON object" };
  }
  const obj = parsed as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    if (v !== null && typeof v === "object") {
      return { ok: false, error: `payload key '${k.slice(0, 40)}' must be a scalar value` };
    }
  }
  return { ok: true, payload: obj };
}

// ---------- Request builders (GitHub — fixed host, no SSRF surface) ----------

export const GITHUB_API = "https://api.github.com";

export function buildWorkflowDispatch(
  repo: string,
  file: string,
  ref: string,
  inputs: Record<string, string>,
): { url: string; init: RequestInit } {
  return {
    url: `${GITHUB_API}/repos/${repo}/actions/workflows/${encodeURIComponent(file)}/dispatches`,
    init: {
      method: "POST",
      headers: ghHeaders(),
      body: JSON.stringify({ ref, inputs }),
    },
  };
}

export function buildRepositoryDispatch(
  repo: string,
  eventType: string,
  payload: Record<string, unknown>,
): { url: string; init: RequestInit } {
  return {
    url: `${GITHUB_API}/repos/${repo}/dispatches`,
    init: {
      method: "POST",
      headers: ghHeaders(),
      body: JSON.stringify({ event_type: eventType, client_payload: payload }),
    },
  };
}

export function buildWorkflowsListUrl(repo: string): string {
  return `${GITHUB_API}/repos/${repo}/actions/workflows?per_page=30`;
}

export function buildRunStatusUrl(repo: string, runId: string): string {
  if (!/^\d{1,15}$/.test(runId)) throw new Error("invalid run id");
  return `${GITHUB_API}/repos/${repo}/actions/runs/${runId}`;
}

/** After a 204 dispatch, find the run it created (newest of that event).
 * GitHub's `created=` qualifier accepts ISO-8601 dates only — unix
 * timestamps silently return zero results (verified live 2026-12-08). */
export function buildRunSearchUrl(repo: string, event: "workflow_dispatch" | "repository_dispatch", sinceIso: string): string {
  const since = Date.parse(sinceIso);
  const from = Number.isFinite(since) ? new Date(since - 60_000).toISOString() : new Date(0).toISOString();
  return `${GITHUB_API}/repos/${repo}/actions/runs?event=${event}&per_page=5&created=>${from}`;
}

function ghHeaders(): Record<string, string> {
  return {
    accept: "application/vnd.github+json",
    "user-agent": "orbit-automation",
    "x-github-api-version": "2022-11-28",
    // token is added at call time (secret never lives in this module)
    "content-type": "application/json",
  };
}

export function withToken(init: RequestInit, token: string): RequestInit {
  return {
    ...init,
    headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${token}` },
  };
}

// ---------- GitHub run status mapping ----------

const TERMINAL_CONCLUSIONS = new Set([
  "success",
  "failure",
  "cancelled",
  "timed_out",
  "action_required",
  "neutral",
  "skipped",
  "stale",
  "startup_failure",
]);

/**
 * Map a GitHub Actions run object to our record states.
 * ONLY an observed `success` conclusion becomes COMPLETED (never claim
 * success without verification); every other terminal conclusion is FAILED.
 */
export function mapGithubRun(run: Record<string, unknown>): { status: AutoStatus; conclusion: string | null; detail: string } {
  const status = String(run.status ?? "");
  const conclusion = typeof run.conclusion === "string" ? run.conclusion : null;
  if (status === "completed") {
    if (conclusion === "success") {
      return { status: "COMPLETED", conclusion, detail: "workflow completed successfully (verified via GitHub API)" };
    }
    return { status: "FAILED", conclusion: conclusion ?? "unknown", detail: `workflow ended with conclusion '${conclusion ?? "unknown"}'` };
  }
  if (status === "in_progress") return { status: "RUNNING", conclusion: null, detail: "workflow run in progress" };
  if (status === "queued" || status === "waiting" || status === "pending" || status === "requested" || status === "waiting_for_requester") {
    return { status: "DISPATCHED", conclusion: null, detail: `workflow run ${status}` };
  }
  return { status: "RUNNING", conclusion: null, detail: `workflow run status '${status || "unknown"}'` };
}

export function runTimedOut(dispatchedAt: string, now: number, timeoutMs = AUTO_TIMEOUT_MS): boolean {
  const t = Date.parse(dispatchedAt);
  if (!Number.isFinite(t)) return true; // unparseable → treat as timed out
  return now - t >= timeoutMs;
}

// ---------- n8n ----------

/** Webhook path appended to the configured base: /webhook/<path>. */
export function validateN8nPath(path: string): { ok: true } | { ok: false; error: string } {
  if (!/^[\w][\w\-/]{0,118}$/.test(path) || path.includes("..") || path.includes("//")) {
    return { ok: false, error: `invalid n8n webhook path '${path.slice(0, 60)}'` };
  }
  return { ok: true };
}

export function buildN8nUrl(base: string, path: string): string {
  const clean = base.replace(/\/+$/, "");
  return `${clean}/webhook/${path.replace(/^\/+/, "")}`;
}

/** Body n8n receives: our run id is included so the workflow can call back. */
export function buildN8nBody(runId: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ orbit_run: runId, payload });
}

export function n8nHeaders(token: string, runId: string): Record<string, string> {
  return {
    "content-type": "application/json",
    "user-agent": "orbit-automation",
    "x-orbit-token": token,
    "x-orbit-run": runId,
  };
}

/** Callback payload from an n8n workflow → our terminal states. */
export function mapCallbackStatus(status: string): { status: AutoStatus; detail: string } | null {
  const s = status.toLowerCase();
  if (s === "success" || s === "ok" || s === "completed") {
    return { status: "COMPLETED", detail: "n8n callback: workflow reported success" };
  }
  if (s === "failure" || s === "failed" || s === "error" || s === "cancelled") {
    return { status: "FAILED", detail: `n8n callback: workflow reported '${status}'` };
  }
  return null; // unknown status values are refused (never guess)
}

// ---------- Command parsing (pure) ----------

export type AutoCmd =
  | { cmd: "help" }
  | { cmd: "runs" }
  | { cmd: "gh_list" }
  | { cmd: "gh"; file: string; ref: string; inputs: Record<string, string> }
  | { cmd: "gh_event"; event: string; payload: Record<string, unknown> }
  | { cmd: "n8n"; path: string; payload: Record<string, unknown> }
  | { cmd: "detail"; id: string }
  | { cmd: "error"; error: string };

// Accepts both orbit-auto-0001 and the emitted orbit-auto-run-0001 forms.
const RUN_ID_RE = /^orbit-auto(?:-run)?-\d{4,}$/;

export function parseAutoCommand(text: string): AutoCmd {
  const parts = text.trim().split(/\s+/);
  const sub = (parts[1] ?? "").toLowerCase();
  if (!sub || sub === "help") return { cmd: "help" };
  if (sub === "runs") return { cmd: "runs" };

  if (sub === "gh") {
    const arg = parts[2] ?? "";
    if (arg === "list") return { cmd: "gh_list" };
    if (!arg) return { cmd: "error", error: "usage: /auto gh <workflow.yml> [ref] [key=value…] · /auto gh list" };
    const fileCheck = validateWorkflowFile(arg);
    if (!fileCheck.ok) return { cmd: "error", error: fileCheck.error };
    const rest = parts.slice(3);
    const refArg = rest.length > 0 && !rest[0].includes("=") ? rest[0] : undefined;
    const ref = refArg ?? "main";
    if (refArg) {
      const refCheck = validateRef(ref);
      if (!refCheck.ok) return { cmd: "error", error: refCheck.error };
    }
    const stray = rest.find((p) => !p.includes("=") && p !== refArg);
    if (stray) return { cmd: "error", error: `unexpected argument '${stray.slice(0, 40)}' — only [ref] then key=value inputs` };
    const inputPairs = rest.filter((p) => p.includes("="));
    const parsed = parseInputs(inputPairs);
    if (!parsed.ok) return { cmd: "error", error: parsed.error };
    return { cmd: "gh", file: arg, ref, inputs: parsed.inputs };
  }

  if (sub === "gh-event") {
    const event = parts[2] ?? "";
    const eventCheck = validateEventType(event);
    if (!eventCheck.ok) return { cmd: "error", error: `${eventCheck.error} — usage: /auto gh-event <event_type> [json]` };
    const parsed = parseJsonPayload(parts.slice(3).join(" "));
    if (!parsed.ok) return { cmd: "error", error: parsed.error };
    return { cmd: "gh_event", event, payload: parsed.payload };
  }

  if (sub === "n8n") {
    const path = parts[2] ?? "";
    const pathCheck = validateN8nPath(path);
    if (!pathCheck.ok) return { cmd: "error", error: `${pathCheck.error} — usage: /auto n8n <webhook-path> [json]` };
    const parsed = parseJsonPayload(parts.slice(3).join(" "));
    if (!parsed.ok) return { cmd: "error", error: parsed.error };
    return { cmd: "n8n", path, payload: parsed.payload };
  }

  if (sub === "run") {
    const id = parts[2] ?? "";
    if (!RUN_ID_RE.test(id)) return { cmd: "error", error: "usage: /auto run <run-id> (see /auto runs)" };
    return { cmd: "detail", id };
  }

  return { cmd: "error", error: `unknown /auto subcommand '${sub}' — try /auto help` };
}

// ---------- Formatting ----------

export function formatAutoHelp(): string {
  return (
    "Automation — trigger external systems, records + verified results:\n" +
    "  /auto gh <workflow.yml> [ref] [key=value…]  dispatch a GitHub Actions workflow\n" +
    "  /auto gh list                              workflows available to dispatch\n" +
    "  /auto gh-event <event_type> [json]         repository_dispatch fallback\n" +
    "  /auto n8n <webhook-path> [json]            trigger an n8n webhook (header auth)\n" +
    "  /auto runs                                 recent execution records\n" +
    "  /auto run <run-id>                         detail + refresh status now\n\n" +
    "Records go DISPATCHED → RUNNING → COMPLETED/FAILED. COMPLETED is only\n" +
    "ever set from an external confirmation (GitHub run conclusion or an n8n\n" +
    "callback) — no confirmation within 6h → FAILED."
  );
}

export function formatAutoDispatched(run: { id: string; kind: AutoKind; target: string }): string {
  const what = run.kind === "n8n" ? `n8n webhook /webhook/${run.target}` : run.kind === "github_event" ? `repository_dispatch '${run.target}'` : `workflow ${run.target}`;
  return (
    `Dispatched ${run.id}\n${what}\n\n` +
    `Status: /auto run ${run.id} · history: /auto runs\n` +
    `You'll get a message when it finishes (or fails).`
  );
}

export interface AutoListRow {
  id: string;
  kind: AutoKind;
  target: string;
  status: AutoStatus;
  conclusion: string | null;
  dispatched_at: string;
}

export function formatAutoRuns(rows: AutoListRow[], now: number): string {
  if (!rows.length) {
    return "No automation runs yet. Try:\n  /auto gh list\n  /auto gh orbit-e2e.yml\n  /auto n8n <webhook-path>";
  }
  const lines = rows.map((r) => {
    const when = ago(now - Date.parse(r.dispatched_at));
    const extra = r.status === "COMPLETED" ? " ✓" : r.status === "FAILED" ? ` ✗ (${(r.conclusion ?? "failed").slice(0, 24)})` : "";
    return `${r.id} · ${r.status}${extra} · ${r.kind} ${r.target} · ${when}`;
  });
  return `Automation runs (${rows.length}):\n${lines.join("\n")}\n\nDetail: /auto run <run-id>`;
}

export function formatAutoDetail(run: AutomationRun, now: number, live?: string): string {
  const lines = [
    `${run.id} · ${run.status}${run.conclusion ? ` (${run.conclusion})` : ""}`,
    `kind: ${run.kind} · target: ${run.target}`,
    run.external_id ? `external id: ${run.external_id}` : "external id: not yet resolved",
    `dispatched: ${ago(now - Date.parse(run.dispatched_at))} ago`,
  ];
  if (run.detail) lines.push(`detail: ${run.detail}`);
  if (live) lines.push(`refresh: ${live}`);
  if (run.status === "COMPLETED" || run.status === "FAILED") lines.push(`finished: ${run.finished_at ?? "?"}`);
  else if (run.kind === "n8n") lines.push("awaiting n8n callback (POST /internal/n8n-callback)");
  return lines.join("\n");
}

function ago(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const m = Math.round(ms / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}
