// ORBIT 6.0 Stage 2 — source connectors (P2, D2).
//
// Every connector is exercised against canned HTTP responses through the
// real SSRF-guarded fetch path (fake CheckDeps): parsing, original
// url/title/date preservation (null = source gave none), token header,
// error propagation.

import { describe, it, expect } from "vitest";
import { CONNECTORS, rssConnector, stripHtml, type ConnectorContext } from "../src/sources";
import { RateBudget } from "../src/research";
import type { CheckDeps } from "../src/watchtower";

// ---------------------------------------------------------------------------

interface Call {
  url: string;
  headers: Record<string, string>;
}

function makeDeps(
  handler: (url: string) => Response | string | number,
): { deps: CheckDeps; calls: Call[] } {
  const calls: Call[] = [];
  const deps: CheckDeps = {
    fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers: Record<string, string> = {};
      const h = init?.headers;
      if (h && typeof h === "object" && !(h instanceof Headers)) {
        for (const [k, v] of Object.entries(h as Record<string, string>)) headers[k] = v;
      }
      calls.push({ url, headers });
      const out = handler(url);
      if (typeof out === "string") return new Response(out, { status: 200 });
      if (typeof out === "number") return new Response("", { status: out });
      return out;
    }) as typeof fetch,
    dohResolve: async () => ["93.184.216.34"],
  };
  return { deps, calls };
}

function ctxFor(deps: CheckDeps, token?: string): ConnectorContext {
  return { deps, token, budget: new RateBudget(10) };
}

function byName(name: string) {
  const c = CONNECTORS.find((x) => x.name === name);
  if (!c) throw new Error(`no connector ${name}`);
  return c;
}

// ---------------------------------------------------------------------------

describe("hackernews connector", () => {
  const feed = JSON.stringify({
    hits: [
      {
        objectID: "42",
        title: "Show HN: A local-first agent harness",
        url: "https://example.com/agent-harness",
        created_at: "2026-12-25T10:00:00.000Z",
      },
      { objectID: "43", title: "Ask HN: best local LLM?", created_at: "2026-12-26T09:00:00.000Z" },
      { objectID: "44" }, // no title → dropped
    ],
  });

  it("parses hits, preserving original url and date", async () => {
    const { deps } = makeDeps(() => feed);
    const items = await byName("hackernews").search("agent harness", ctxFor(deps));
    expect(items).toHaveLength(2);
    expect(items[0].title).toBe("Show HN: A local-first agent harness");
    expect(items[0].url).toBe("https://example.com/agent-harness");
    expect(items[0].publishedAt).toBe("2026-12-25T10:00:00.000Z");
    expect(items[0].sourceName).toBe("hackernews");
  });

  it("falls back to the HN discussion URL when the story has no link", async () => {
    const { deps } = makeDeps(() => feed);
    const items = await byName("hackernews").search("x", ctxFor(deps));
    expect(items[1].url).toBe("https://news.ycombinator.com/item?id=43");
  });

  it("propagates HTTP failures", async () => {
    const { deps } = makeDeps(() => 429);
    await expect(byName("hackernews").search("x", ctxFor(deps))).rejects.toThrow("HTTP 429");
  });
});

describe("google-news connector", () => {
  const xml = `<?xml version="1.0"?>
<rss><channel>
<item>
  <title><![CDATA[OpenAI releases o3-mini open weights]]></title>
  <link>https://news.google.com/rss/articles/abc</link>
  <pubDate>Fri, 25 Dec 2026 08:30:00 GMT</pubDate>
  <source url="https://tech.example.com">Tech Example</source>
</item>
<item>
  <title><![CDATA[Second story without a date]]></title>
  <link>https://tech.example.com/story2</link>
</item>
</channel></rss>`;

  it("parses items with CDATA titles, links and source-provided dates", async () => {
    const { deps } = makeDeps(() => xml);
    const items = await byName("google-news").search("open weights", ctxFor(deps));
    expect(items).toHaveLength(2);
    expect(items[0].title).toBe("OpenAI releases o3-mini open weights");
    expect(items[0].url).toBe("https://news.google.com/rss/articles/abc");
    expect(items[0].publishedAt).toBe("2026-12-25T08:30:00.000Z");
    expect(items[0].excerpt).toContain("Tech Example");
  });

  it("a missing pubDate stays null — never invented", async () => {
    const { deps } = makeDeps(() => xml);
    const items = await byName("google-news").search("x", ctxFor(deps));
    expect(items[1].publishedAt).toBeNull();
  });
});

describe("github connector", () => {
  const payload = JSON.stringify({
    items: [
      {
        full_name: "owner/agent-harness",
        html_url: "https://github.com/owner/agent-harness",
        description: "A local-first agent harness",
        pushed_at: "2026-12-24T12:00:00Z",
      },
    ],
  });

  it("maps repos and sends the token when configured", async () => {
    const { deps, calls } = makeDeps(() => payload);
    const items = await byName("github").search("agent harness", ctxFor(deps, "ghp_test"));
    expect(items).toHaveLength(1);
    expect(items[0].title).toContain("owner/agent-harness");
    expect(items[0].url).toBe("https://github.com/owner/agent-harness");
    expect(items[0].publishedAt).toBe("2026-12-24T12:00:00.000Z");
    expect(calls[0].headers.authorization).toBe("Bearer ghp_test");
  });

  it("omits the authorization header when no token is set", async () => {
    const { deps, calls } = makeDeps(() => payload);
    await byName("github").search("x", ctxFor(deps));
    expect(calls[0].headers.authorization).toBeUndefined();
  });
});

describe("huggingface connector", () => {
  const payload = JSON.stringify([
    { id: "meta/Llama-3.2-3B", lastModified: "2026-12-20T00:00:00Z", pipeline_tag: "text-generation", tags: ["llama"] },
    { id: "org/model-no-dates" },
  ]);

  it("maps models, preserving source-provided modification dates", async () => {
    const { deps } = makeDeps(() => payload);
    const items = await byName("huggingface").search("llama", ctxFor(deps));
    expect(items).toHaveLength(2);
    expect(items[0].url).toBe("https://huggingface.co/meta/Llama-3.2-3B");
    expect(items[0].publishedAt).toBe("2026-12-20T00:00:00.000Z");
    expect(items[0].excerpt).toContain("text-generation");
    expect(items[1].publishedAt).toBeNull();
  });
});

describe("npm connector", () => {
  const payload = JSON.stringify({
    objects: [
      {
        package: {
          name: "orbit-agent",
          description: "agent toolkit",
          date: "2026-12-22T00:00:00.000Z",
          links: { repository: "https://github.com/owner/orbit-agent", npm: "https://www.npmjs.com/package/orbit-agent" },
        },
      },
      {
        package: { name: "no-repo-pkg", description: "x", links: { npm: "https://www.npmjs.com/package/no-repo-pkg" } },
      },
    ],
  });

  it("prefers the repository URL and falls back to the npm page", async () => {
    const { deps } = makeDeps(() => payload);
    const items = await byName("npm").search("agent toolkit", ctxFor(deps));
    expect(items[0].url).toBe("https://github.com/owner/orbit-agent");
    expect(items[1].url).toBe("https://www.npmjs.com/package/no-repo-pkg");
    expect(items[0].publishedAt).toBe("2026-12-22T00:00:00.000Z");
    expect(items[1].publishedAt).toBeNull();
  });
});

describe("rss connector (blogs/changelogs)", () => {
  const rss = `<?xml version="1.0"?>
<rss version="2.0"><channel>
<item>
  <title>Cloudflare changelog: Durable Objects SQL</title>
  <link>https://blog.cloudflare.com/do-sql</link>
  <pubDate>Thu, 24 Dec 2026 00:00:00 GMT</pubDate>
  <description>&lt;p&gt;New SQL storage for Durable Objects.&lt;/p&gt;</description>
</item>
</channel></rss>`;

  const atom = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<entry>
  <title>v6.0.0</title>
  <link href="https://example.com/releases/v6"/>
  <updated>2026-12-23T00:00:00Z</updated>
  <summary>Interest profile + research engine.</summary>
</entry>
</feed>`;

  it("parses RSS items with decoded descriptions", async () => {
    const { deps } = makeDeps(() => rss);
    const items = await rssConnector.search("https://blog.cloudflare.com/feed", ctxFor(deps));
    expect(items).toHaveLength(1);
    expect(items[0].url).toBe("https://blog.cloudflare.com/do-sql");
    expect(items[0].publishedAt).toBe("2026-12-24T00:00:00.000Z");
    expect(items[0].excerpt).toContain("Durable Objects");
    expect(items[0].excerpt).not.toContain("<p>");
  });

  it("parses Atom entries when there are no RSS items", async () => {
    const { deps } = makeDeps(() => atom);
    const items = await rssConnector.search("https://example.com/atom.xml", ctxFor(deps));
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("v6.0.0");
    expect(items[0].url).toBe("https://example.com/releases/v6");
    expect(items[0].publishedAt).toBe("2026-12-23T00:00:00.000Z");
  });

  it("rejects non-http feed targets before any network call", async () => {
    const { deps, calls } = makeDeps(() => rss);
    await expect(rssConnector.search("file:///etc/passwd", ctxFor(deps))).rejects.toThrow("http(s)");
    expect(calls).toHaveLength(0);
  });

  it("an empty feed returns no items (no fabrication)", async () => {
    const { deps } = makeDeps(() => "<html>not a feed</html>");
    const items = await rssConnector.search("https://example.com/feed", ctxFor(deps));
    expect(items).toEqual([]);
  });
});

describe("stripHtml", () => {
  it("strips tags and decodes entities", () => {
    expect(stripHtml("<p>Hello &amp; <b>world</b></p>")).toBe("Hello & world");
    expect(stripHtml("<script>alert(1)</script>safe")).toBe("safe");
    expect(stripHtml("")).toBe("");
  });

  it("bounds the excerpt length", () => {
    expect(stripHtml("x".repeat(5000)).length).toBeLessThanOrEqual(400);
  });
});
