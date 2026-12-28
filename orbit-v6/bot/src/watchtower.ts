// ORBIT 4.0 Phase 4 — watchtower engine (pure logic, unit-tested).
//
// Monitors external sources (URL content, GitHub releases/commits, product
// prices) and decides — deterministically — whether to alert exactly once
// per change (T12: baseline + content-hash + per-monitor cooldown).
//
// SSRF (T5): every URL is validated BEFORE the fetch and re-validated on
// every redirect hop: http(s) only, no credentials, no private/loopback/
// link-local addresses (literal IPs checked directly; hostnames resolved
// via DNS-over-HTTPS and every answer must be public). The fetch dependency
// is injected so the guard is fully testable.

// ---------- Types ----------

export type MonitorType = "url" | "price" | "github";

export interface MonitorConfig {
  mode?: "release" | "commit"; // github
  threshold?: number; // price: alert only when price <= threshold
  cooldown_m?: number; // per-monitor alert cooldown (default 60)
}

export interface MonitorInput {
  type: MonitorType;
  target: string;
  config: MonitorConfig;
  last_hash: string | null;
  last_alert_at: string | null;
  now: number;
  fail_streak?: number; // consecutive failures BEFORE this check
  incident_alerted_at?: string | null; // Stage 8: one alert per incident (D7)
}

export type CheckOutcome =
  | { kind: "baseline"; hash: string; state: Record<string, unknown>; detail: string }
  | { kind: "unchanged"; detail: string }
  | { kind: "changed"; hash: string; state: Record<string, unknown>; detail: string; announce: boolean }
  | { kind: "error"; detail: string; announce: boolean };

export interface CheckDeps {
  fetchFn: typeof fetch;
  dohResolve: (host: string) => Promise<string[]>;
  /** Stage 8: repo-scoped token for api.github.com (auth'd quota is per
   *  token, not the shared unauthenticated 60/hr — the 403 root cause). */
  githubToken?: string;
}

export const DEFAULT_COOLDOWN_M = 60;
export const MAX_REDIRECTS = 5;
export const ALLOWED_PORTS = new Set(["80", "443", "8080", "8443", ""]);

// ---------- SSRF guard ----------

export class SsrfError extends Error {}

/** True for IPv4/IPv6 literals in private, loopback, link-local, CGNAT,
 *  unspecified, multicast or ULA ranges — the T5 blocklist. */
export function isPrivateIp(ip: string): boolean {
  const v = ip.trim().toLowerCase();
  // IPv4-mapped / dotted forms inside IPv6 (::ffff:127.0.0.1)
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v)) return isPrivateIpv4(v);
  if (!v.includes(":")) return false; // not an IP literal at all
  // IPv6
  if (v === "::" || v === "::1") return true; // unspecified + loopback
  if (v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb")) return true; // link-local fe80::/10
  if (/^f[cd]/.test(v)) return true; // ULA fc00::/7
  if (v.startsWith("ff")) return true; // multicast
  if (v.startsWith("64:ff9b")) return true; // NAT64 (can map to private v4)
  if (v.startsWith("2001:db8")) return true; // documentation
  if (v.startsWith("100:")) return true; // discard/IPv4-translatable edge
  return false;
}

function isPrivateIpv4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10/8
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local incl. metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 192 && b === 0) return true; // 192.0.0/24 + 192.0.2/24 (doc)
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home", ".intranet"];
const BLOCKED_HOSTS = new Set(["localhost", "metadata", "metadata.google.internal"]);

export function isBlockedHostname(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (BLOCKED_HOSTS.has(h)) return true;
  return BLOCKED_HOST_SUFFIXES.some((s) => h.endsWith(s));
}

export function isIpLiteral(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, ""); // [::1] form
  return /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":");
}

/**
 * Validate a monitor/redirect target: scheme, no credentials, blocked
 * hostnames, private IP literals, allowed ports. Returns a parsed URL.
 */
export function validateUrl(raw: string): { ok: true; url: URL } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: `not a valid URL: ${raw.slice(0, 100)}` };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: `only http/https allowed (got ${url.protocol})` };
  }
  if (url.username || url.password) {
    return { ok: false, error: "URLs with embedded credentials are not allowed" };
  }
  if (!ALLOWED_PORTS.has(url.port)) {
    return { ok: false, error: `port ${url.port} not allowed (80/443/8080/8443 only)` };
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isBlockedHostname(host)) {
    return { ok: false, error: `hostname '${host}' is blocked (internal target)` };
  }
  if (isIpLiteral(host) && isPrivateIp(host)) {
    return { ok: false, error: `address ${host} is in a private/reserved range` };
  }
  return { ok: true, url };
}

/**
 * Fetch with the SSRF guard applied BEFORE the request and after EVERY
 * redirect hop (T5): each hop re-runs validateUrl + DoH resolution.
 * Max MAX_REDIRECTS hops. Non-2xx after the final hop is returned as-is
 * (adapters decide what a status means).
 */
export async function fetchGuarded(
  rawUrl: string,
  deps: CheckDeps,
  init: RequestInit = {},
): Promise<{ res: Response; finalUrl: string }> {
  let current = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const v = validateUrl(current);
    if (!v.ok) throw new SsrfError(v.error);
    const host = v.url.hostname.replace(/^\[|\]$/g, "");
    if (!isIpLiteral(host)) {
      // Hostname: every DNS answer must be public (anti-rebinding depth).
      const addrs = await deps.dohResolve(host);
      if (!addrs.length) throw new SsrfError(`no DNS records for ${host}`);
      const bad = addrs.find((a) => isPrivateIp(a));
      if (bad) throw new SsrfError(`hostname ${host} resolves to private address ${bad}`);
    }
    const res = await deps.fetchFn(v.url.toString(), { ...init, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      void res.body?.cancel?.().catch(() => {});
      if (!loc) throw new SsrfError(`redirect without Location header (hop ${hop + 1})`);
      let next: string;
      try {
        next = new URL(loc, v.url).toString();
      } catch {
        throw new SsrfError(`invalid redirect target: ${loc.slice(0, 120)}`);
      }
      current = next;
      continue;
    }
    return { res, finalUrl: v.url.toString() };
  }
  throw new SsrfError(`too many redirects (> ${MAX_REDIRECTS})`);
}

// ---------- Content parsing ----------

/** Strip scripts/styles/tags → readable text (stable for hashing). */
export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200_000);
}

export async function hashText(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Extract a price from structured data only (JSON-LD, og:price meta,
 * itemprop=price) — official embedded data, never CAPTCHA/bypass (spec
 * non-goal). Returns null when a site exposes no structured price.
 */
export function extractPrice(html: string): { price: number; currency: string } | null {
  // 1. JSON-LD (Product / Offer / AggregateOffer), incl. @graph arrays.
  const ldScripts = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const m of ldScripts) {
    try {
      const parsed = JSON.parse(m[1].trim()) as unknown;
      const found = findPriceInJson(parsed);
      if (found) return found;
    } catch {
      /* malformed JSON-LD — try next */
    }
  }
  // 2. og:price:amount meta
  const og = html.match(/<meta[^>]+property=["']og:price:amount["'][^>]+content=["']([^"']+)["']/i)
    ?? html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:price:amount["']/i);
  if (og) {
    const currency = html.match(/property=["']og:price:currency["'][^>]+content=["']([^"']+)["']/i)?.[1] ?? "";
    const price = parseAmount(og[1]);
    if (price !== null) return { price, currency };
  }
  // 3. itemprop="price"
  const item = html.match(/<[^>]*itemprop=["']price["'][^>]*content=["']([^"']+)["']/i);
  if (item) {
    const price = parseAmount(item[1]);
    if (price !== null) {
      const cur = html.match(/<[^>]*itemprop=["']priceCurrency["'][^>]*content=["']([^"']+)["']/i)?.[1] ?? "";
      return { price, currency: cur };
    }
  }
  return null;
}

function findPriceInJson(node: unknown): { price: number; currency: string } | null {
  if (node === null || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findPriceInJson(item);
      if (found) return found;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  const type = obj["@type"];
  const isTarget = type === "Product" || type === "Offer" || type === "AggregateOffer";
  if (isTarget || "price" in obj || "offers" in obj) {
    const direct = typeof obj.price === "string" || typeof obj.price === "number" ? parseAmount(String(obj.price)) : null;
    if (direct !== null) {
      return { price: direct, currency: typeof obj.priceCurrency === "string" ? obj.priceCurrency : "" };
    }
    if (obj.offers !== undefined) {
      const nested = findPriceInJson(obj.offers);
      if (nested) return nested;
    }
  }
  for (const value of Object.values(obj)) {
    const found = findPriceInJson(value);
    if (found) return found;
  }
  return null;
}

function parseAmount(raw: string): number | null {
  // Keep digits, dot, minus; treat commas as thousands separators.
  const cleaned = raw.replace(/[^\d.,-]/g, "").replace(/,/g, "");
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// ---------- GitHub adapter (fixed host, validated slug) ----------

export const REPO_SLUG_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

export interface GithubState {
  label: string;
  url: string;
  at: string | null;
}

export async function fetchGithubState(
  slug: string,
  mode: "release" | "commit",
  deps: CheckDeps,
): Promise<{ hash: string; state: GithubState }> {
  if (!REPO_SLUG_RE.test(slug)) throw new Error(`invalid repo slug '${slug}' (owner/repo expected)`);
  const url =
    mode === "commit"
      ? `https://api.github.com/repos/${slug}/commits?per_page=1`
      : `https://api.github.com/repos/${slug}/releases/latest`;
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "orbit-watchtower",
    "x-github-api-version": "2022-11-28",
  };
  // Stage 8 (root-cause fix): authenticate when the token exists — the
  // shared unauthenticated 60 req/hr quota is what produced the 403s.
  if (deps.githubToken) headers.authorization = `Bearer ${deps.githubToken}`;
  const res = await deps.fetchFn(url, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) throw new Error(mode === "release" ? "repo has no releases" : "repo not found or empty");
  // Stage 8 (D7): 429, or 403 with the ratelimit exhausted, is a RATE
  // LIMIT — thrown with a canonical prefix so classifyWatchError keeps it
  // log-only (never an incident, never alerts). A 403 without exhausted
  // quota is a real auth/permission failure and stays an incident.
  const remaining = res.headers.get("x-ratelimit-remaining");
  const retryAfter = res.headers.get("retry-after");
  if (res.status === 429 || (res.status === 403 && (remaining === "0" || retryAfter !== null))) {
    const reset = res.headers.get("x-ratelimit-reset");
    const resetAt = reset && Number.isFinite(Number(reset)) ? new Date(Number(reset) * 1000).toISOString() : null;
    throw new Error(`rate_limited: GitHub API HTTP ${res.status}${resetAt ? `, resets ${resetAt}` : ""}`);
  }
  if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
  const body = (await res.json()) as Record<string, unknown>;
  if (mode === "commit") {
    const commit = Array.isArray(body) ? (body[0] as Record<string, unknown> | undefined) : undefined;
    if (!commit) throw new Error("no commits returned");
    const info = commit.commit as { message?: string; author?: { date?: string } } | undefined;
    return {
      hash: String(commit.sha),
      state: {
        label: String(info?.message ?? "").split("\n")[0].slice(0, 120),
        url: String(commit.html_url ?? ""),
        at: info?.author?.date ?? null,
      },
    };
  }
  return {
    hash: String(body.tag_name ?? body.name ?? ""),
    state: {
      label: String(body.name ?? body.tag_name ?? ""),
      url: String(body.html_url ?? ""),
      at: typeof body.published_at === "string" ? body.published_at : null,
    },
  };
}

// ---------- Check decision (one monitor, one pass) ----------

const FETCH_TIMEOUT_MS = 20_000;

/** Shared baseline/compare/announce decision (T12). */
function compare(
  input: MonitorInput,
  hash: string,
  state: Record<string, unknown>,
  detail: string,
  cooldownMs: number,
): CheckOutcome {
  if (input.last_hash === null) return { kind: "baseline", hash, state, detail };
  if (input.last_hash === hash) return { kind: "unchanged", detail };
  const announce = cooldownOk(input.last_alert_at, input.now, cooldownMs);
  return { kind: "changed", hash, state, detail, announce };
}

export async function runMonitorCheck(input: MonitorInput, deps: CheckDeps): Promise<CheckOutcome> {
  const cooldownMs = (input.config.cooldown_m ?? DEFAULT_COOLDOWN_M) * 60_000;
  try {
    if (input.type === "github") {
      const mode = input.config.mode ?? "release";
      const { hash, state } = await fetchGithubState(input.target, mode, deps);
      return compare(input, hash, { ...state, mode }, `latest ${mode}: ${state.label || hash.slice(0, 7)}${state.at ? ` (${state.at})` : ""}`, cooldownMs);
    }

    const { res } = await fetchGuarded(input.target, deps, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { "user-agent": "orbit-watchtower", accept: "text/html,application/xhtml+xml,*/*" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.text();

    if (input.type === "price") {
      const found = extractPrice(body);
      if (!found) throw new Error("no structured price data on page (JSON-LD/og:price not found)");
      const hash = `price:${found.price}:${found.currency}`;
      const state = { ...found };
      const threshold = input.config.threshold;
      const withinThreshold = threshold === undefined || found.price <= threshold;
      const detail = `price ${found.price}${found.currency ? ` ${found.currency}` : ""}${threshold !== undefined ? ` (threshold ${threshold})` : ""}`;
      if (input.last_hash === null) return { kind: "baseline", hash, state, detail };
      if (input.last_hash === hash) return { kind: "unchanged", detail };
      const announce = withinThreshold && cooldownOk(input.last_alert_at, input.now, cooldownMs);
      return { kind: "changed", hash, state, detail, announce };
    }

    // url content
    const text = htmlToText(body);
    const hash = await hashText(text);
    const detail = `content hash ${hash.slice(0, 12)} (${text.length} chars)`;
    if (input.last_hash === null) return { kind: "baseline", hash, state: { chars: text.length }, detail };
    if (input.last_hash === hash) return { kind: "unchanged", detail };
    const announce = cooldownOk(input.last_alert_at, input.now, cooldownMs);
    return { kind: "changed", hash, state: { chars: text.length }, detail, announce };
  } catch (e) {
    const detail = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    // Stage 8 (D7): rate limits are log-only; a real incident alerts EXACTLY
    // once (streak ≥ 2 with no incident alert yet — recurrences are recorded
    // in watch_runs only). shouldAnnounceFailure stays as the 6h spacing
    // floor underneath, so nothing from T12 is replaced, only narrowed.
    const announce =
      shouldOpenIncident({
        failStreak: (input.fail_streak ?? 0) + 1,
        incidentAlertedAt: input.incident_alerted_at ?? null,
        detail,
      }) && shouldAnnounceFailure(input, cooldownMs);
    return { kind: "error", detail, announce };
  }
}

// ---------- Incidents (ORBIT 6.0 Stage 8, P7 / decision D7) ----------

export type IncidentState = "ok" | "failing" | "rate_limited";

/** Canonical rate-limit detail prefix thrown by fetchGithubState. */
export const RATE_LIMIT_PREFIX = "rate_limited:";

/**
 * Rate limit vs real failure. 429 always counts; a detail carrying the
 * canonical prefix (GitHub 403 with x-ratelimit-remaining: 0) counts;
 * anything else — including a plain 403 — is a real incident needing
 * intervention (P7: rate limits never alert, real failures must).
 */
export function classifyWatchError(detail: string): "rate_limited" | "incident" {
  if (detail.startsWith(RATE_LIMIT_PREFIX)) return "rate_limited";
  if (/\bHTTP 429\b/.test(detail)) return "rate_limited";
  return "incident";
}

export interface IncidentGateInput {
  failStreak: number; // INCLUDING this failure
  incidentAlertedAt: string | null;
  detail: string;
}

/** Exactly one alert per incident: open only from the 2nd consecutive
 *  failure and only while no incident alert has gone out yet. */
export function shouldOpenIncident(i: IncidentGateInput): boolean {
  if (classifyWatchError(i.detail) === "rate_limited") return false;
  if (i.failStreak < 2) return false;
  return !i.incidentAlertedAt;
}

/** What incident_state becomes after this failure. A rate limit during an
 *  open incident keeps it open (recovery must still be announced); a rate
 *  limit outside one is log-only state, never 'failing'. */
export function failureStateAfter(current: IncidentState, detail: string): IncidentState {
  if (classifyWatchError(detail) === "rate_limited") return current === "failing" ? "failing" : "rate_limited";
  return "failing";
}

export interface RecoveryInput {
  current: IncidentState;
  alertedAt: string | null;
  recoveryNotified: boolean;
}

export interface RecoveryDecision {
  notify: boolean; // exactly one recovery notice per announced incident
  state: IncidentState;
}

/** A successful check always returns state to 'ok'; the single recovery
 *  notice fires only for an incident that actually alerted (D7). Blips and
 *  rate limits recover silently. */
export function decideRecovery(i: RecoveryInput): RecoveryDecision {
  const notify = i.current === "failing" && !!i.alertedAt && !i.recoveryNotified;
  return { notify, state: "ok" };
}

// ---------- Sweep grouping (D7: one message per sweep-level failure) ----------

export interface PendingWatchAlert {
  id: string;
  type: MonitorType;
  target: string;
  kind: "changed" | "error" | "recovery";
  text: string;
}

/** From this many same-kind notifications in ONE sweep, collapse into a
 *  single grouped message (an outage must not produce N near-identical
 *  alerts). Changed alerts never group — each one is distinct content. */
export const SWEEP_GROUP_MIN = 3;

function groupSweepMessage(kind: "error" | "recovery", items: PendingWatchAlert[]): string {
  const head =
    kind === "error"
      ? `⚠️ ORBIT Watch sweep — ${items.length} monitors failing in one pass (likely a shared cause):`
      : `✅ ORBIT Watch sweep — ${items.length} monitors recovered together:`;
  const lines = items.map((p) => `- ${p.id} · ${p.type} · ${p.target}`);
  const tail =
    kind === "error"
      ? "\n\nChecks continue on schedule — alerting only is grouped here. Detail: /watch diag"
      : "\n\nAll clear.";
  return [head, ...lines, tail].join("\n");
}

/**
 * Compose the messages a sweep actually sends: changed alerts always
 * individually; error/recovery notifications collapse into one grouped
 * message at SWEEP_GROUP_MIN or more, otherwise pass through.
 */
export function composeSweepAlerts(pending: PendingWatchAlert[]): string[] {
  const changed = pending.filter((p) => p.kind === "changed");
  const errors = pending.filter((p) => p.kind === "error");
  const recoveries = pending.filter((p) => p.kind === "recovery");
  const out: string[] = changed.map((p) => p.text);
  out.push(
    ...(errors.length >= SWEEP_GROUP_MIN
      ? [groupSweepMessage("error", errors)]
      : errors.map((p) => p.text)),
  );
  out.push(
    ...(recoveries.length >= SWEEP_GROUP_MIN
      ? [groupSweepMessage("recovery", recoveries)]
      : recoveries.map((p) => p.text)),
  );
  return out;
}

// ---------- Recovery notice & diagnostics formatting ----------

export function formatRecoveryNotice(
  m: { id: string; type: MonitorType; target: string },
  lastError: string | null,
): string {
  const lines = [
    `✅ ORBIT Watch · ${m.id}`,
    `Back up — the ${m.type} monitor is checking again.`,
    m.target,
  ];
  if (lastError) lines.push(`It was failing: ${lastError}`);
  return lines.join("\n");
}

export interface DiagRow {
  id: string;
  type: MonitorType;
  target: string;
  status: string;
  incident_state: string;
  fail_streak: number;
  last_error_detail: string | null;
  incident_alerted_at: string | null;
  recovery_notified: number;
  last_check_at: string | null;
  last_alert_at: string | null;
}

function agoIso(iso: string | null, now: number): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const mins = Math.round((now - t) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

/**
 * /watch diag — the P7 diagnostic: incident state, streak, last error,
 * when the one incident alert went out, recovery status, check recency.
 * States plainly that checks are never disabled (only alerting throttles).
 */
export function formatWatchDiag(rows: DiagRow[], now: number): string {
  if (!rows.length) return "No monitors — create one with /watch url <page-url> (or /watch gh <owner/repo>).";
  const lines = [
    `Watch diagnostics — ${rows.length} monitor${rows.length === 1 ? "" : "s"}`,
    "Checks always run on schedule; only alerting is throttled (one alert per incident, one recovery notice).",
    "",
  ];
  for (const r of rows) {
    lines.push(`${r.id} · ${r.type} · ${r.target}`);
    const state =
      r.incident_state === "failing"
        ? r.incident_alerted_at
          ? `failing — incident open, one alert sent ${agoIso(r.incident_alerted_at, now)}`
          : `failing — ${r.fail_streak} run(s), no alert yet (blips stay silent)`
        : r.incident_state === "rate_limited"
          ? "rate_limited — log-only, never alerts, never an incident"
          : "ok";
    lines.push(`  state: ${state}`);
    if (r.last_error_detail) lines.push(`  last error: ${r.last_error_detail}`);
    if (r.recovery_notified) lines.push("  recovery notice: sent");
    lines.push(`  last check: ${agoIso(r.last_check_at, now)} · last alert: ${agoIso(r.last_alert_at, now)} · status: ${r.status}`);
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

function cooldownOk(lastAlertAt: string | null, now: number, cooldownMs: number): boolean {
  if (!lastAlertAt) return true;
  const t = Date.parse(lastAlertAt);
  if (!Number.isFinite(t)) return true;
  return now - t >= cooldownMs;
}

/** Errors alert only from the 2nd consecutive failure (single blips are
 *  silent), then at most once per 6h — T12 spam control. */
export function shouldAnnounceFailure(input: Pick<MonitorInput, "last_alert_at" | "now"> & { fail_streak?: number }, cooldownMs: number): boolean {
  const streak = (input.fail_streak ?? 0) + 1; // this check's streak
  if (streak < 2) return false;
  const remindMs = Math.max(6 * 3600_000, cooldownMs);
  return cooldownOk(input.last_alert_at, input.now, remindMs);
}

// ---------- Formatting ----------

export function formatWatchAlert(
  m: { id: string; type: MonitorType; target: string },
  kind: "changed" | "error",
  detail: string,
  streak = 1,
): string {
  if (kind === "error") {
    return (
      `⚠️ ORBIT Watch · ${m.id}\nCheck failed ${streak}× — ${m.type}\n${m.target}\nReason: ${detail}\n\n` +
      `/watch list · /watch pause ${m.id} · /watch del ${m.id}`
    );
  }
  return (
    `👁 ORBIT Watch · ${m.id}\n${m.type} monitor changed\n${m.target}\n${detail}\n\n` +
    `/watch list · /watch pause ${m.id}`
  );
}

export interface WatchListRow {
  id: string;
  type: MonitorType;
  target: string;
  status: string;
  interval_m: number;
  last_check_at: string | null;
  last_alert_at: string | null;
  fail_streak: number;
}

export function formatWatchList(rows: WatchListRow[], now: number): string {
  if (!rows.length) {
    return (
      "No monitors yet. Create one:\n" +
      "  /watch url <page-url> — alert when page content changes\n" +
      "  /watch gh <owner/repo> [release|commit] — alert on new release/commit\n" +
      "  /watch price <url> [max-price] — alert when structured price changes (or drops below max)\n" +
      "Then: /watch test <id>, /watch pause <id>, /watch del <id>"
    );
  }
  const lines = rows.map((r) => {
    const checked = r.last_check_at ? ago(now - Date.parse(r.last_check_at)) : "never";
    const changed = r.last_alert_at ? `, last alert ${ago(now - Date.parse(r.last_alert_at))}` : "";
    const fail = r.fail_streak > 0 ? ` · ⚠️ ${r.fail_streak} fail(s)` : "";
    return `${r.id} · [${r.status}] ${r.type} · every ${r.interval_m}m · checked ${checked}${changed}${fail}\n  ${r.target}`;
  });
  return `Watch monitors (${rows.length}):\n${lines.join("\n")}\n\n/test: /watch test <id> · pause: /watch pause <id> · remove: /watch del <id>`;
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

// ---------- /watch command parsing (pure) ----------

export type WatchCmd =
  | { cmd: "help" }
  | { cmd: "list" }
  | { cmd: "create"; mtype: MonitorType; target: string; opts: { mode?: "release" | "commit"; threshold?: number; every?: number } }
  | { cmd: "test"; id: string }
  | { cmd: "pause"; id: string }
  | { cmd: "resume"; id: string }
  | { cmd: "del"; id: string }
  | { cmd: "set"; id: string; cooldown_m?: number; every?: number }
  | { cmd: "diag"; id?: string }
  | { cmd: "error"; error: string };

const ID_RE = /^orbit-mon-\d{4,}$/;

export function parseWatchCommand(text: string): WatchCmd {
  const parts = text.trim().split(/\s+/);
  const sub = (parts[1] ?? "").toLowerCase();
  const arg = parts[2] ?? "";
  const rest = parts.slice(3);
  if (!sub || sub === "help") return { cmd: "help" };
  if (sub === "list") return { cmd: "list" };

  if (sub === "url" || sub === "price") {
    if (!arg) return { cmd: "error", error: `usage: /watch ${sub} <url>${sub === "price" ? " [max-price]" : " [every_m]"}` };
    const opts: { threshold?: number; every?: number } = {};
    if (sub === "price") {
      const t = rest.find((r) => /^\d+(\.\d+)?$/.test(r));
      if (t) opts.threshold = Number(t);
    } else {
      const e = rest.find((r) => /^\d+$/.test(r));
      if (e) opts.every = Math.max(15, Number(e));
    }
    return { cmd: "create", mtype: sub, target: arg, opts };
  }

  if (sub === "gh") {
    if (!arg || !REPO_SLUG_RE.test(arg)) {
      return { cmd: "error", error: "usage: /watch gh <owner/repo> [release|commit]" };
    }
    const mode = rest.find((r) => r === "release" || r === "commit") as "release" | "commit" | undefined;
    return { cmd: "create", mtype: "github", target: arg, opts: { mode: mode ?? "release" } };
  }

  if (["test", "pause", "resume", "del"].includes(sub)) {
    if (!ID_RE.test(arg)) return { cmd: "error", error: `usage: /watch ${sub} <monitor-id> (see /watch list)` };
    return { cmd: sub as "test" | "pause" | "resume" | "del", id: arg };
  }

  if (sub === "diag") {
    if (arg && !ID_RE.test(arg)) return { cmd: "error", error: "usage: /watch diag [monitor-id]" };
    return { cmd: "diag", id: arg || undefined };
  }

  if (sub === "set") {
    if (!ID_RE.test(arg)) return { cmd: "error", error: "usage: /watch set <monitor-id> cooldown=<minutes> every=<minutes>" };
    const out: { cmd: "set"; id: string; cooldown_m?: number; every?: number } = { cmd: "set", id: arg };
    for (const kv of rest) {
      const m = kv.match(/^(cooldown|every)=(\d+)$/);
      if (!m) return { cmd: "error", error: `bad option '${kv}' — use cooldown=<m> or every=<m>` };
      const v = Math.max(m[1] === "every" ? 15 : 0, Number(m[2]));
      if (m[1] === "cooldown") out.cooldown_m = v;
      else out.every = v;
    }
    if (out.cooldown_m === undefined && out.every === undefined) {
      return { cmd: "error", error: "nothing to set — use cooldown=<m> and/or every=<m>" };
    }
    return out;
  }

  return { cmd: "error", error: `unknown /watch subcommand '${sub}' — try /watch help` };
}
