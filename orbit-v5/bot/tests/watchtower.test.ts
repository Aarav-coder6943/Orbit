// Tests for the watchtower engine (ORBIT 4.0 Phase 4) — SSRF guard (T5),
// content/price/GitHub adapters, dedup + cooldown (T12), command parsing.

import { describe, it, expect } from "vitest";
import {
  isPrivateIp,
  isBlockedHostname,
  isIpLiteral,
  validateUrl,
  fetchGuarded,
  SsrfError,
  htmlToText,
  hashText,
  extractPrice,
  fetchGithubState,
  runMonitorCheck,
  shouldAnnounceFailure,
  formatWatchAlert,
  formatWatchList,
  parseWatchCommand,
  MAX_REDIRECTS,
  type CheckDeps,
  type MonitorInput,
} from "../src/watchtower";

// ---------- Test helpers ----------

const PUBLIC_DNS: Record<string, string[]> = {
  "example.com": ["93.184.216.34"],
  "cdn.example.com": ["93.184.216.34"],
  "evil.example.com": ["127.0.0.1"], // rebinding-style answer
  "v6.example.com": ["2606:4700:4700::1111"],
};

function deps(
  handler: (url: string) => Response | Promise<Response>,
  dns: Record<string, string[]> = PUBLIC_DNS,
): CheckDeps {
  return {
    fetchFn: (async (input: RequestInfo | URL) => handler(String(input))) as typeof fetch,
    dohResolve: async (host) => dns[host] ?? ["93.184.216.34"],
  };
}

function monitor(over: Partial<MonitorInput> = {}): MonitorInput {
  return {
    type: "url",
    target: "https://example.com",
    config: {},
    last_hash: null,
    last_alert_at: null,
    now: Date.parse("2026-12-07T12:00:00Z"),
    ...over,
  };
}

// ---------- SSRF (T5) ----------

describe("isPrivateIp", () => {
  it("flags private/loopback/link-local/CGNAT/reserved IPv4", () => {
    for (const ip of [
      "127.0.0.1",
      "127.1.2.3",
      "10.0.0.5",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254", // cloud metadata
      "100.64.0.1", // CGNAT
      "0.0.0.0",
      "224.0.0.1", // multicast
      "255.255.255.255",
      "192.0.2.1", // documentation
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  it("allows public IPv4", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.32.0.1", "100.128.0.1"]) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it("flags loopback/link-local/ULA/mapped IPv6", () => {
    for (const ip of ["::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:192.168.0.1"]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  it("allows public IPv6", () => {
    expect(isPrivateIp("2606:4700:4700::1111")).toBe(false);
    expect(isPrivateIp("2001:4860:4860::8888")).toBe(false);
  });
});

describe("hostname + URL validation", () => {
  it("blocks internal hostnames", () => {
    expect(isBlockedHostname("localhost")).toBe(true);
    expect(isBlockedHostname("db.local")).toBe(true);
    expect(isBlockedHostname("metadata.google.internal")).toBe(true);
    expect(isBlockedHostname("router.lan")).toBe(true);
    expect(isBlockedHostname("example.com")).toBe(false);
  });

  it("recognizes IP literals", () => {
    expect(isIpLiteral("127.0.0.1")).toBe(true);
    expect(isIpLiteral("::1")).toBe(true);
    expect(isIpLiteral("[::1]")).toBe(true);
    expect(isIpLiteral("example.com")).toBe(false);
  });

  it("rejects non-http(s) schemes", () => {
    expect(validateUrl("ftp://example.com").ok).toBe(false);
    expect(validateUrl("file:///etc/passwd").ok).toBe(false);
    expect(validateUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateUrl("gopher://x").ok).toBe(false);
  });

  it("rejects credentials in URLs", () => {
    expect(validateUrl("https://user:pass@example.com/").ok).toBe(false);
  });

  it("rejects private IP literals in every form", () => {
    for (const u of [
      "http://127.0.0.1/",
      "http://127.0.0.1:8080/admin",
      "http://10.1.2.3/",
      "http://192.168.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/",
      "http://[fe80::1]/",
      "http://172.20.0.1/",
      "http://100.64.0.1/",
    ]) {
      const v = validateUrl(u);
      expect(v.ok, u).toBe(false);
    }
  });

  it("rejects blocked hostnames and odd ports", () => {
    expect(validateUrl("http://localhost/").ok).toBe(false);
    expect(validateUrl("http://nas.local/").ok).toBe(false);
    expect(validateUrl("https://example.com:22/").ok).toBe(false);
    expect(validateUrl("https://example.com:3306/").ok).toBe(false);
  });

  it("accepts normal public URLs (and allowed alt ports)", () => {
    expect(validateUrl("https://example.com/page?q=1").ok).toBe(true);
    expect(validateUrl("http://example.com:8080/").ok).toBe(true);
    expect(validateUrl("https://api.github.com/repos/a/b").ok).toBe(true);
  });
});

describe("fetchGuarded — validation before AND after every redirect", () => {
  it("fetches a valid URL directly", async () => {
    const d = deps(() => new Response("hi", { status: 200 }));
    const { res, finalUrl } = await fetchGuarded("https://example.com/a", d);
    expect(res.status).toBe(200);
    expect(finalUrl).toBe("https://example.com/a");
  });

  it("follows a safe redirect to another public URL", async () => {
    const d = deps((url) =>
      url === "https://example.com/a"
        ? new Response(null, { status: 302, headers: { location: "https://example.com/b" } })
        : new Response("landed", { status: 200 }),
    );
    const { res, finalUrl } = await fetchGuarded("https://example.com/a", d);
    expect(res.status).toBe(200);
    expect(finalUrl).toBe("https://example.com/b");
  });

  it("resolves relative redirects against the current URL", async () => {
    const d = deps((url) =>
      url === "https://example.com/a"
        ? new Response(null, { status: 301, headers: { location: "/next" } })
        : new Response("ok", { status: 200 }),
    );
    const { finalUrl } = await fetchGuarded("https://example.com/a", d);
    expect(finalUrl).toBe("https://example.com/next");
  });

  it("BLOCKS a redirect to a private IP (rebind via redirect)", async () => {
    const d = deps(() => new Response(null, { status: 302, headers: { location: "http://127.0.0.1:8080/" } }));
    await expect(fetchGuarded("https://example.com/a", d)).rejects.toThrow(SsrfError);
    await expect(fetchGuarded("https://example.com/a", d)).rejects.toThrow(/private/);
  });

  it("BLOCKS a redirect to a blocked hostname", async () => {
    const d = deps(() => new Response(null, { status: 302, headers: { location: "http://metadata.google.internal/" } }));
    await expect(fetchGuarded("https://example.com/a", d)).rejects.toThrow(/blocked/);
  });

  it("BLOCKS a redirect to a non-http scheme", async () => {
    const d = deps(() => new Response(null, { status: 302, headers: { location: "file:///etc/passwd" } }));
    await expect(fetchGuarded("https://example.com/a", d)).rejects.toThrow(/http\/https/);
  });

  it("BLOCKS a hostname whose DNS answer is private (rebinding)", async () => {
    const d = deps(() => new Response("x", { status: 200 }), PUBLIC_DNS);
    await expect(fetchGuarded("https://evil.example.com/", d)).rejects.toThrow(/private address/);
  });

  it("fails closed when DNS has no records", async () => {
    const d = deps(() => new Response("x", { status: 200 }), { "example.com": [] });
    await expect(fetchGuarded("https://example.com/", d)).rejects.toThrow(/no DNS records/);
  });

  it("accepts public IPv6 answers", async () => {
    const d = deps(() => new Response("x", { status: 200 }), PUBLIC_DNS);
    const { res } = await fetchGuarded("https://v6.example.com/", d);
    expect(res.status).toBe(200);
  });

  it("stops redirect loops at MAX_REDIRECTS", async () => {
    let n = 0;
    const d = deps(() => {
      n++;
      return new Response(null, { status: 302, headers: { location: `https://example.com/r${n}` } });
    });
    await expect(fetchGuarded("https://example.com/start", d)).rejects.toThrow(new RegExp(`> ${MAX_REDIRECTS}`));
    expect(n).toBe(MAX_REDIRECTS + 1);
  });

  it("rejects redirects without a Location header", async () => {
    const d = deps(() => new Response(null, { status: 302 }));
    await expect(fetchGuarded("https://example.com/a", d)).rejects.toThrow(/without Location/);
  });
});

// ---------- Content ----------

describe("htmlToText / hashText", () => {
  it("strips scripts, styles and tags into stable text", () => {
    const a = htmlToText("<html><head><style>.x{}</style></head><body><h1>Hi</h1><script>evil()</script><p>there</p></body></html>");
    expect(a).toBe("Hi there");
  });

  it("decodes common entities and collapses whitespace", () => {
    expect(htmlToText("<p>a&nbsp;&amp;&nbsp;b</p>")).toBe("a & b");
  });

  it("hashes content deterministically; changes change the hash", async () => {
    const h1 = await hashText("hello");
    const h2 = await hashText("hello");
    const h3 = await hashText("hello!");
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });
});

// ---------- Price (e-commerce) ----------

describe("extractPrice (structured data only)", () => {
  it("reads JSON-LD Product with nested Offer", () => {
    const html = `<script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Product","name":"X","offers":{"@type":"Offer","price":"24.99","priceCurrency":"USD"}}
    </script>`;
    expect(extractPrice(html)).toEqual({ price: 24.99, currency: "USD" });
  });

  it("reads JSON-LD inside an @graph array", () => {
    const html = `<script type="application/ld+json">
      {"@context":"https://schema.org","@graph":[{"@type":"Breadcrumb"},{"@type":"Product","offers":{"price":"10","priceCurrency":"EUR"}}]}
    </script>`;
    expect(extractPrice(html)).toEqual({ price: 10, currency: "EUR" });
  });

  it("reads direct price on an Offer node", () => {
    const html = `<script type="application/ld+json">{"@type":"Offer","price":"5.50","priceCurrency":"GBP"}</script>`;
    expect(extractPrice(html)).toEqual({ price: 5.5, currency: "GBP" });
  });

  it("falls back to og:price meta", () => {
    const html = `<meta property="og:price:amount" content="₹1,299.00"/><meta property="og:price:currency" content="INR"/>`;
    expect(extractPrice(html)).toEqual({ price: 1299, currency: "INR" });
  });

  it("falls back to itemprop=price", () => {
    const html = `<span itemprop="price" content="79.00"></span><meta itemprop="priceCurrency" content="USD"/>`;
    expect(extractPrice(html)).toEqual({ price: 79, currency: "USD" });
  });

  it("returns null when no structured data exists", () => {
    expect(extractPrice("<html><body><p>Call for price</p></body></html>")).toBeNull();
  });

  it("survives malformed JSON-LD and falls through", () => {
    const html = `<script type="application/ld+json">{not json</script>
      <meta property="og:price:amount" content="9.99"/>`;
    expect(extractPrice(html)).toEqual({ price: 9.99, currency: "" });
  });
});

// ---------- GitHub ----------

describe("fetchGithubState", () => {
  it("parses the latest release", async () => {
    const d = deps(() =>
      new Response(
        JSON.stringify({ tag_name: "v2.4.4", name: "v2.4.4", html_url: "https://github.com/x/y/releases/tag/v2.4.4", published_at: "2026-12-01T00:00:00Z" }),
        { status: 200 },
      ),
    );
    const r = await fetchGithubState("x/y", "release", d);
    expect(r.hash).toBe("v2.4.4");
    expect(r.state.url).toContain("releases/tag/v2.4.4");
  });

  it("parses the latest commit", async () => {
    const d = deps(() =>
      new Response(
        JSON.stringify([{ sha: "abc123", html_url: "https://github.com/x/y/commit/abc123", commit: { message: "fix stuff\nmore body", author: { date: "2026-12-07T00:00:00Z" } } }]),
        { status: 200 },
      ),
    );
    const r = await fetchGithubState("x/y", "commit", d);
    expect(r.hash).toBe("abc123");
    expect(r.state.label).toBe("fix stuff");
  });

  it("rejects invalid slugs before any network call", async () => {
    const d = deps(() => new Response("never", { status: 200 }));
    await expect(fetchGithubState("../etc/passwd", "release", d)).rejects.toThrow(/invalid repo slug/);
    await expect(fetchGithubState("no-slash", "release", d)).rejects.toThrow(/invalid repo slug/);
  });

  it("maps 404 to a clear error", async () => {
    const d = deps(() => new Response("{}", { status: 404 }));
    await expect(fetchGithubState("x/y", "release", d)).rejects.toThrow(/no releases/);
  });
});

// ---------- Check decisions (dedup + cooldown, T12) ----------

describe("runMonitorCheck — url content", () => {
  const page = (body: string) => deps(() => new Response(body, { status: 200 }));

  it("first check = baseline (silent, no alert)", async () => {
    const out = await runMonitorCheck(monitor(), page("<p>hello</p>"));
    expect(out.kind).toBe("baseline");
    if (out.kind === "baseline") expect(out.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("same content = unchanged", async () => {
    const first = await runMonitorCheck(monitor(), page("<p>hello</p>"));
    if (first.kind !== "baseline") throw new Error("expected baseline");
    const second = await runMonitorCheck(monitor({ last_hash: first.hash }), page("<p>hello</p>"));
    expect(second.kind).toBe("unchanged");
  });

  it("changed content = changed with announce (no prior alert)", async () => {
    const out = await runMonitorCheck(monitor({ last_hash: "old" }), page("<p>new content</p>"));
    expect(out.kind).toBe("changed");
    if (out.kind === "changed") expect(out.announce).toBe(true);
  });

  it("changed within cooldown = changed but NOT announced (T12)", async () => {
    const now = Date.parse("2026-12-07T12:00:00Z");
    const out = await runMonitorCheck(
      monitor({ last_hash: "old", last_alert_at: "2026-12-07T11:55:00Z", now }),
      page("<p>new</p>"),
    );
    expect(out.kind).toBe("changed");
    if (out.kind === "changed") expect(out.announce).toBe(false);
  });

  it("changed after cooldown = announced", async () => {
    const now = Date.parse("2026-12-07T12:00:00Z");
    const out = await runMonitorCheck(
      monitor({ last_hash: "old", last_alert_at: "2026-12-07T10:00:00Z", now }),
      page("<p>new</p>"),
    );
    expect(out.kind).toBe("changed");
    if (out.kind === "changed") expect(out.announce).toBe(true);
  });

  it("custom cooldown_m is honored", async () => {
    const now = Date.parse("2026-12-07T12:00:00Z");
    const out = await runMonitorCheck(
      monitor({ last_hash: "old", last_alert_at: "2026-12-07T11:59:00Z", now, config: { cooldown_m: 5 } }),
      page("<p>new</p>"),
    );
    expect(out.kind).toBe("changed");
    if (out.kind === "changed") expect(out.announce).toBe(false); // 1m < 5m
  });

  it("HTTP error → error outcome", async () => {
    const out = await runMonitorCheck(monitor(), deps(() => new Response("nope", { status: 503 })));
    expect(out.kind).toBe("error");
    if (out.kind === "error") expect(out.detail).toContain("503");
  });

  it("SSRF-blocked target → error outcome (never fetched)", async () => {
    let hit = false;
    const d = deps(() => {
      hit = true;
      return new Response("x", { status: 200 });
    });
    const out = await runMonitorCheck(monitor({ target: "http://127.0.0.1/" }), d);
    expect(out.kind).toBe("error");
    expect(hit).toBe(false); // the guard refused before any fetch
  });
});

describe("runMonitorCheck — price with threshold", () => {
  const priced = (amount: string) =>
    deps(() => new Response(`<script type="application/ld+json">{"@type":"Product","offers":{"price":"${amount}","priceCurrency":"USD"}}</script>`, { status: 200 }));

  it("baseline on first sight", async () => {
    const out = await runMonitorCheck(monitor({ type: "price", target: "https://example.com/p" }), priced("10.00"));
    expect(out.kind).toBe("baseline");
  });

  it("price drop below threshold announces", async () => {
    const out = await runMonitorCheck(
      monitor({ type: "price", target: "https://example.com/p", last_hash: "price:20.00:USD", config: { threshold: 15 } }),
      priced("12.00"),
    );
    expect(out.kind).toBe("changed");
    if (out.kind === "changed") {
      expect(out.hash).toBe("price:12:USD");
      expect(out.announce).toBe(true);
    }
  });

  it("price change ABOVE threshold does not announce (T12)", async () => {
    const out = await runMonitorCheck(
      monitor({ type: "price", target: "https://example.com/p", last_hash: "price:10.00:USD", config: { threshold: 15 } }),
      priced("18.00"),
    );
    expect(out.kind).toBe("changed");
    if (out.kind === "changed") expect(out.announce).toBe(false);
  });

  it("no structured price → error", async () => {
    const d = deps(() => new Response("<html><body>call us</body></html>", { status: 200 }));
    const out = await runMonitorCheck(monitor({ type: "price", target: "https://example.com/p" }), d);
    expect(out.kind).toBe("error");
    if (out.kind === "error") expect(out.detail).toContain("no structured price");
  });
});

describe("runMonitorCheck — github", () => {
  const gh = (tag: string) =>
    deps(() => new Response(JSON.stringify({ tag_name: tag, name: tag, html_url: `https://github.com/x/y/releases/tag/${tag}`, published_at: "2026-12-01T00:00:00Z" }), { status: 200 }));

  it("detects a new release exactly once", async () => {
    const first = await runMonitorCheck(monitor({ type: "github", target: "x/y" }), gh("v1"));
    expect(first.kind).toBe("baseline");
    const same = await runMonitorCheck(monitor({ type: "github", target: "x/y", last_hash: "v1" }), gh("v1"));
    expect(same.kind).toBe("unchanged");
    const next = await runMonitorCheck(monitor({ type: "github", target: "x/y", last_hash: "v1" }), gh("v2"));
    expect(next.kind).toBe("changed");
    if (next.kind === "changed") expect(next.announce).toBe(true);
  });
});

describe("failure announcements (T12 — no spam)", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");

  it("first consecutive failure is silent", () => {
    expect(shouldAnnounceFailure({ last_alert_at: null, now, fail_streak: 0 }, 0)).toBe(false);
  });

  it("second consecutive failure alerts", () => {
    expect(shouldAnnounceFailure({ last_alert_at: null, now, fail_streak: 1 }, 0)).toBe(true);
  });

  it("reminders respect the 6h window", () => {
    expect(
      shouldAnnounceFailure({ last_alert_at: "2026-12-07T11:00:00Z", now, fail_streak: 5 }, 0),
    ).toBe(false); // 1h ago < 6h
    expect(
      shouldAnnounceFailure({ last_alert_at: "2026-12-07T05:00:00Z", now, fail_streak: 5 }, 0),
    ).toBe(true); // 7h ago
  });

  it("errors reported through runMonitorCheck follow the rule", async () => {
    const d = deps(() => new Response("x", { status: 500 }));
    const first = await runMonitorCheck(monitor(), d);
    expect(first.kind === "error" && first.announce).toBe(false);
    const second = await runMonitorCheck(monitor({ fail_streak: 1 }), d);
    expect(second.kind === "error" && second.announce).toBe(true);
  });
});

// ---------- Formatting ----------

describe("formatting", () => {
  it("changed alert names id, target and change", () => {
    const t = formatWatchAlert({ id: "orbit-mon-0001", type: "url", target: "https://x.com" }, "changed", "content hash abc");
    expect(t).toContain("orbit-mon-0001");
    expect(t).toContain("https://x.com");
    expect(t).toContain("content hash abc");
    expect(t).toContain("/watch pause orbit-mon-0001");
  });

  it("error alert includes failure count", () => {
    const t = formatWatchAlert({ id: "orbit-mon-0002", type: "github", target: "a/b" }, "error", "HTTP 500", 3);
    expect(t).toContain("failed 3×");
  });

  it("empty list teaches the create commands", () => {
    const t = formatWatchList([], Date.now());
    expect(t).toContain("/watch url");
    expect(t).toContain("/watch gh");
    expect(t).toContain("/watch price");
  });

  it("list shows status, interval and failure streak", () => {
    const now = Date.now();
    const t = formatWatchList(
      [
        { id: "orbit-mon-0001", type: "url", target: "https://x.com", status: "active", interval_m: 30, last_check_at: new Date(now - 5 * 60_000).toISOString(), last_alert_at: null, fail_streak: 2 },
      ],
      now,
    );
    expect(t).toContain("orbit-mon-0001");
    expect(t).toContain("every 30m");
    expect(t).toContain("2 fail(s)");
  });
});

// ---------- Command parsing ----------

describe("parseWatchCommand", () => {
  it("bare /watch and /watch help → help", () => {
    expect(parseWatchCommand("/watch")).toEqual({ cmd: "help" });
    expect(parseWatchCommand("/watch help")).toEqual({ cmd: "help" });
  });

  it("list", () => {
    expect(parseWatchCommand("/watch list")).toEqual({ cmd: "list" });
  });

  it("url create with optional interval (floored at 15m)", () => {
    expect(parseWatchCommand("/watch url https://example.com")).toEqual({
      cmd: "create", mtype: "url", target: "https://example.com", opts: {},
    });
    expect(parseWatchCommand("/watch url https://example.com 30")).toEqual({
      cmd: "create", mtype: "url", target: "https://example.com", opts: { every: 30 },
    });
    expect(parseWatchCommand("/watch url https://example.com 5")).toEqual({
      cmd: "create", mtype: "url", target: "https://example.com", opts: { every: 15 },
    });
  });

  it("price create with optional threshold", () => {
    expect(parseWatchCommand("/watch price https://shop.com/p 49.99")).toEqual({
      cmd: "create", mtype: "price", target: "https://shop.com/p", opts: { threshold: 49.99 },
    });
  });

  it("gh create with slug + mode", () => {
    expect(parseWatchCommand("/watch gh cloudflare/workerd commit")).toEqual({
      cmd: "create", mtype: "github", target: "cloudflare/workerd", opts: { mode: "commit" },
    });
    expect(parseWatchCommand("/watch gh a/b")).toEqual({
      cmd: "create", mtype: "github", target: "a/b", opts: { mode: "release" },
    });
  });

  it("rejects bad slugs and missing targets", () => {
    expect(parseWatchCommand("/watch gh not-a-slug").cmd).toBe("error");
    expect(parseWatchCommand("/watch url").cmd).toBe("error");
  });

  it("test/pause/resume/del require a monitor id", () => {
    expect(parseWatchCommand("/watch test orbit-mon-0001")).toEqual({ cmd: "test", id: "orbit-mon-0001" });
    expect(parseWatchCommand("/watch pause orbit-mon-0001")).toEqual({ cmd: "pause", id: "orbit-mon-0001" });
    expect(parseWatchCommand("/watch resume orbit-mon-0001")).toEqual({ cmd: "resume", id: "orbit-mon-0001" });
    expect(parseWatchCommand("/watch del orbit-mon-0001")).toEqual({ cmd: "del", id: "orbit-mon-0001" });
    expect(parseWatchCommand("/watch test").cmd).toBe("error");
    expect(parseWatchCommand("/watch del ../../etc").cmd).toBe("error");
  });

  it("set parses cooldown/every key=value, clamps, rejects junk", () => {
    expect(parseWatchCommand("/watch set orbit-mon-0001 cooldown=0 every=15")).toEqual({
      cmd: "set", id: "orbit-mon-0001", cooldown_m: 0, every: 15,
    });
    expect(parseWatchCommand("/watch set orbit-mon-0001 every=5")).toEqual({
      cmd: "set", id: "orbit-mon-0001", every: 15,
    });
    expect(parseWatchCommand("/watch set orbit-mon-0001 bogus=1").cmd).toBe("error");
    expect(parseWatchCommand("/watch set orbit-mon-0001").cmd).toBe("error");
  });

  it("unknown subcommand → error", () => {
    expect(parseWatchCommand("/watch nuke").cmd).toBe("error");
  });
});
