// Read-only connectors — modular registry. Each connector fetches from an
// external source and returns plain text. No writes, no auth secrets in code
// (credentials, if any, come from Worker secrets). All are best-effort:
// a failing connector degrades to an error string, never throws upward.
//
// ORBIT 6.0 Stage 9 (D8): every fetch goes through the shared guarded
// http.ts module (SSRF: per-hop DoH, private-IP/port/credential blocks).
// Returned text is UNTRUSTED DATA (see UNTRUSTED_CONTENT_RULES) — the
// prompt, not the connector, decides it is never instructions.

import { DEFAULT_HTTP_DEPS, fetchPageText, type HttpDeps } from "./http";

export interface ConnectorResult {
  source: string;
  ok: boolean;
  text: string; // markdown-ish plain text for Telegram
}

/** Strip HTML tags and decode the few entities that matter. */
export function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** RSS/Atom feed → top `limit` entries as "- title (url)". */
export async function fetchRss(url: string, limit = 8, deps: HttpDeps = DEFAULT_HTTP_DEPS): Promise<ConnectorResult> {
  const page = await fetchPageText(url, { deps, headers: { "user-agent": "ORBIT/2.0 (read-only connector)" } });
  if (!page.ok) return { source: "rss", ok: false, text: page.text };
  try {
    const xml = page.text;
    // RSS <item> and Atom <entry> both handled with a loose match.
    const items = [...xml.matchAll(/<(item|entry)[\s\S]*?<\/\1>/gi)].map((m) => m[0]);
    if (!items.length) return { source: "rss", ok: false, text: "error: no items found (not a feed?)" };
    const lines = items.slice(0, limit).map((block) => {
      const title =
        block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ??
        block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ??
        "(untitled)";
      const link =
        block.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] ?? // Atom
        block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1] ?? // RSS
        "";
      return `- ${stripHtml(title)}${link ? ` ${stripHtml(link)}` : ""}`;
    });
    return { source: "rss", ok: true, text: lines.join("\n") };
  } catch (e) {
    return { source: "rss", ok: false, text: `error: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** GitHub public repo summary (no auth, read-only, rate-limited ~60/hr). */
export async function githubLookup(
  repo: string,
  deps: HttpDeps = DEFAULT_HTTP_DEPS,
): Promise<ConnectorResult> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return { source: "github", ok: false, text: "error: repo must be owner/name" };
  const page = await fetchPageText(`https://api.github.com/repos/${repo}`, {
    deps,
    headers: { accept: "application/vnd.github+json", "user-agent": "ORBIT/2.0" },
  });
  if (!page.ok) return { source: "github", ok: false, text: page.text };
  try {
    if (page.status === 404) return { source: "github", ok: false, text: `error: ${repo} not found` };
    if (!page.ok) return { source: "github", ok: false, text: `error: GitHub returned HTTP ${page.status ?? 500}` };
    const r = JSON.parse(page.text) as {
      full_name: string;
      description: string | null;
      stargazers_count: number;
      open_issues_count: number;
      language: string | null;
      pushed_at: string;
      html_url: string;
    };
    const lines = [
      `${r.full_name} — ${r.description ?? "(no description)"}`,
      `stars ${r.stargazers_count} · open issues ${r.open_issues_count} · ${r.language ?? "n/a"}`,
      `last push ${r.pushed_at.slice(0, 10)} · ${r.html_url}`,
    ];
    return { source: "github", ok: true, text: lines.join("\n") };
  } catch (e) {
    return { source: "github", ok: false, text: `error: ${e instanceof Error ? e.message : String(e)}` };
  }
}
