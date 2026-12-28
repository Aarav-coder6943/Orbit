// ORBIT 6.0 Stage 2 — research source connectors (plan D2).
//
// No new API keys: HN Algolia, Google News RSS, GitHub API (existing
// GITHUB_TOKEN when present), Hugging Face, npm registry — plus a generic
// RSS/Atom fetch for blogs and changelogs. Every connector returns items
// with the ORIGINAL url/title/publishedAt exactly as the source provided
// (null date = source gave none — never invented, P2).
//
// All requests go through http.ts's fetchGuarded (SSRF + per-hop DoH),
// and every call spends from the caller's RateBudget (P8). A connector
// failure is thrown; the runner records it and continues.

import { fetchGuarded } from "./http";
import { type CheckDeps } from "./watchtower";
import type { RateBudget } from "./research";

export interface SourceItem {
  title: string;
  url: string;
  publishedAt: string | null; // ISO only when the source provided a date
  sourceName: string;
  excerpt: string; // short verbatim snippet (description/summary as given)
}

export interface ConnectorContext {
  deps: CheckDeps;
  token?: string; // GITHUB_TOKEN when configured
  budget: RateBudget;
}

export interface Connector {
  name: string;
  /** `query` is the research topic — except `rss`, where it is a feed URL. */
  search(query: string, ctx: ConnectorContext): Promise<SourceItem[]>;
}

const MAX_BODY = 500_000;
const EXCERPT_MAX = 400;

async function getText(ctx: ConnectorContext, url: string, init: RequestInit = {}): Promise<string> {
  const { res } = await fetchGuarded(url, ctx.deps, init);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  return text.length > MAX_BODY ? text.slice(0, MAX_BODY) : text;
}

async function getJson<T>(ctx: ConnectorContext, url: string, init: RequestInit = {}): Promise<T> {
  const text = await getText(ctx, url, {
    ...init,
    headers: { accept: "application/json", "user-agent": "orbit-research", ...(init.headers ?? {}) },
  });
  return JSON.parse(text) as T;
}

/** Parse a date the source gave us — unparseable/absent → null (no invention). */
function isoOr(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** HTML snippet → plain text, bounded. Empty input stays empty. */
export function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    // RSS descriptions often carry ESCAPED markup (&lt;p&gt;…): drop those
    // tag-shaped sequences too, but leave bare "&lt;" text comparisons alone.
    .replace(/&lt;\/?[a-z][^&]*?&gt;/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&") // last: &amp;lt; must stay a literal &lt;
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, EXCERPT_MAX);
}

function stripCdata(s: string): string {
  const m = s.match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
  return stripHtml(m ? m[1] : s);
}

// ---------------------------------------------------------------------------

const hackernews: Connector = {
  name: "hackernews",
  async search(query, ctx) {
    const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=12`;
    const data = await getJson<{
      hits?: Array<{
        objectID: string;
        title?: string;
        url?: string;
        created_at?: string;
        story_text?: string;
      }>;
    }>(ctx, url);
    return (data.hits ?? [])
      .filter((h) => h.title)
      .map((h) => ({
        title: h.title as string,
        url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
        publishedAt: isoOr(h.created_at),
        sourceName: "hackernews",
        excerpt: h.story_text ? stripHtml(h.story_text) : "",
      }));
  },
};

const googleNews: Connector = {
  name: "google-news",
  async search(query, ctx) {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
    const xml = await getText(ctx, url, { headers: { accept: "application/rss+xml" } });
    const items: SourceItem[] = [];
    const re = /<item>([\s\S]*?)<\/item>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml)) && items.length < 12) {
      const block = m[1];
      const title = stripCdata((block.match(/<title>([\s\S]*?)<\/title>/) ?? [])[1] ?? "").trim();
      const link = stripCdata((block.match(/<link>([\s\S]*?)<\/link>/) ?? [])[1] ?? "").trim();
      const pub = stripCdata((block.match(/<pubDate>([\s\S]*?)<\/pubDate>/) ?? [])[1] ?? "").trim();
      const publisher = stripCdata((block.match(/<source[^>]*>([\s\S]*?)<\/source>/) ?? [])[1] ?? "").trim();
      if (!title || !link) continue;
      items.push({
        title,
        url: link,
        publishedAt: isoOr(pub),
        sourceName: "google-news",
        excerpt: publisher ? `Publisher: ${publisher}` : "",
      });
    }
    return items;
  },
};

const github: Connector = {
  name: "github",
  async search(query, ctx) {
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=updated&order=desc&per_page=10`;
    const headers: Record<string, string> = { "user-agent": "orbit-research" };
    if (ctx.token) headers.authorization = `Bearer ${ctx.token}`;
    const data = await getJson<{
      items?: Array<{
        full_name: string;
        html_url: string;
        description?: string | null;
        pushed_at?: string;
      }>;
    }>(ctx, url, { headers });
    return (data.items ?? []).map((r) => ({
      title: r.description ? `${r.full_name}: ${r.description}` : r.full_name,
      url: r.html_url,
      publishedAt: isoOr(r.pushed_at),
      sourceName: "github",
      excerpt: r.description ?? "",
    }));
  },
};

const huggingface: Connector = {
  name: "huggingface",
  async search(query, ctx) {
    const url = `https://huggingface.co/api/models?search=${encodeURIComponent(query)}&limit=10`;
    const data = await getJson<
      Array<{ id: string; lastModified?: string; tags?: string[]; pipeline_tag?: string }>
    >(ctx, url);
    return (data ?? []).map((m) => ({
      title: m.id,
      url: `https://huggingface.co/${m.id}`,
      publishedAt: isoOr(m.lastModified),
      sourceName: "huggingface",
      excerpt: m.pipeline_tag
        ? `pipeline: ${m.pipeline_tag}${m.tags?.length ? ` · tags: ${m.tags.slice(0, 6).join(", ")}` : ""}`
        : (m.tags ?? []).slice(0, 6).join(", "),
    }));
  },
};

const npm: Connector = {
  name: "npm",
  async search(query, ctx) {
    const url = `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(query)}&size=10`;
    const data = await getJson<{
      objects?: Array<{
        package: {
          name: string;
          description?: string;
          date?: string;
          links?: { repository?: string; npm?: string };
        };
      }>;
    }>(ctx, url);
    return (data.objects ?? []).map((o) => ({
      title: o.package.name,
      url:
        o.package.links?.repository ||
        o.package.links?.npm ||
        `https://www.npmjs.com/package/${o.package.name}`,
      publishedAt: isoOr(o.package.date),
      sourceName: "npm",
      excerpt: o.package.description ?? "",
    }));
  },
};

/** Topic-search connectors, in rotation order (P8). */
export const CONNECTORS: Connector[] = [hackernews, googleNews, github, huggingface, npm];

/**
 * Generic RSS/Atom feed (blogs, changelogs). Used directly when /research
 * is given a URL, and by Stage 3 for official project blogs.
 */
export const rssConnector: Connector = {
  name: "rss",
  async search(feedUrl, ctx) {
    if (!/^https?:\/\//i.test(feedUrl)) throw new Error("feed must be an http(s) url");
    const xml = await getText(ctx, feedUrl, { headers: { accept: "application/rss+xml, application/atom+xml, text/xml" } });
    const items: SourceItem[] = [];

    const rssRe = /<item>([\s\S]*?)<\/item>/g;
    let m: RegExpExecArray | null;
    while ((m = rssRe.exec(xml)) && items.length < 12) {
      const block = m[1];
      const title = stripCdata((block.match(/<title>([\s\S]*?)<\/title>/) ?? [])[1] ?? "").trim();
      const link = stripCdata((block.match(/<link>([\s\S]*?)<\/link>/) ?? [])[1] ?? "").trim();
      const dateRaw =
        stripCdata((block.match(/<pubDate>([\s\S]*?)<\/pubDate>/) ?? [])[1] ?? "").trim() ||
        stripCdata((block.match(/<(?:updated|published)>([\s\S]*?)<\/(?:updated|published)>/) ?? [])[1] ?? "").trim();
      const desc = stripCdata((block.match(/<description>([\s\S]*?)<\/description>/) ?? [])[1] ?? "").trim();
      if (!title || !link) continue;
      items.push({ title, url: link, publishedAt: isoOr(dateRaw), sourceName: "rss", excerpt: desc });
    }
    if (items.length) return items;

    // Atom entries: <entry> with <link href="…"/>
    const atomRe = /<entry>([\s\S]*?)<\/entry>/g;
    while ((m = atomRe.exec(xml)) && items.length < 12) {
      const block = m[1];
      const title = stripCdata((block.match(/<title>([\s\S]*?)<\/title>/) ?? [])[1] ?? "").trim();
      const href = (block.match(/<link[^>]*href="([^"]+)"/) ?? [])[1] ?? "";
      const dateRaw =
        stripCdata((block.match(/<(?:published|updated)>([\s\S]*?)<\/(?:published|updated)>/) ?? [])[1] ?? "").trim();
      const summary = stripCdata((block.match(/<(?:summary|content)[^>]*>([\s\S]*?)<\/(?:summary|content)>/) ?? [])[1] ?? "").trim();
      if (!title || !href) continue;
      items.push({ title, url: href, publishedAt: isoOr(dateRaw), sourceName: "rss", excerpt: summary });
    }
    return items;
  },
};
