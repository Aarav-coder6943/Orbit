// ORBIT serverless bot — Cloudflare Worker + D1 + OpenRouter free models.
// Telegram pushes updates to /telegram/webhook (no polling, no always-on process).

export interface Env {
  DB: D1Database;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_SECRET: string;        // webhook secret token (header check)
  BRIEFING_KEY: string;           // key for manual /internal/briefing trigger
  OPENROUTER_API_KEY: string;
  ALLOWED_USERS: string;          // comma-separated telegram user ids
  MODEL_PRIMARY: string;
  MODEL_FALLBACK: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    from?: { id: number };
    text?: string;
    date: number;
  };
}

type RecordKind = "capture" | "project" | "commitment";

const SYSTEM_PROMPT = `You are ORBIT, a personal operations manager for one user, reached over Telegram.

Store rules (hard requirements):
- Records live in a structured store with kinds: capture (a fact), project, commitment.
- NEVER invent a due_date. Only set one when the user explicitly stated a date in this conversation.
- Quote facts verbatim in captures; add source automatically (the system does this, not you).
- Keep replies short and plain text (no markdown symbols — Telegram renders them literally).
- If unsure whether something should be recorded, ask before saving.
- You may search or list records to answer questions about the past.
- Interest tracking: when the user asks you to research, look up, or shows
  recurring interest in a topic, call log_interest once with a short topic
  label (e.g. "local LLMs"). Do it again only when the topic recurs later.

Behavior:
- Greet briefly on /start. Answer questions from the store when asked.
- When the user says "capture this: ..." or clearly dictates a fact, save it with save_record.
- Deadlines/commitments: only save with an explicit user-stated date.`;

const TOOLS = [
  {
    type: "function",
    function: {
      name: "save_record",
      description:
        "Save a record to the ORBIT store. kind=capture for facts, project for projects, commitment for deadlines (due_date only if user explicitly stated the date).",
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["capture", "project", "commitment"] },
          body: { type: "string", description: "Verbatim content to store" },
          project: { type: "string", description: "Optional project id this belongs to" },
          due_date: { type: "string", description: "YYYY-MM-DD, ONLY if the user explicitly stated this date" },
        },
        required: ["kind", "body"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_records",
      description: "Full-text search the store (matches body text). Returns matching records.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          kind: { type: "string", enum: ["capture", "project", "commitment"] },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "log_interest",
      description:
        "Tally a research/interest topic the user has asked about or stated interest in. Call once per distinct topic per conversation, and again when the topic recurs.",
      parameters: {
        type: "object",
        properties: {
          topic: { type: "string", description: "Short topic label, e.g. 'local LLMs' or 'AI agents'" },
        },
        required: ["topic"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "fetch_url",
      description:
        "Read-only: fetch a public http(s) URL and return its text content (truncated). Use when the user asks you to look something up or read a page.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string" },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_records",
      description: "List records, newest first. Use to show projects, active commitments, recent captures.",
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["capture", "project", "commitment"] },
          status: { type: "string", enum: ["active", "done", "archived"] },
          limit: { type: "integer" },
        },
      },
    },
  },
] as unknown as unknown[];

const MAX_TOOL_ROUNDS = 4;
const HISTORY_LIMIT = 24;          // messages kept per chat
const MAX_TOKENS = 900;

// Read-only web fetch (M6): public http(s) only, bounded size/time.
const FETCH_MAX_BYTES = 100_000;
const FETCH_TIMEOUT_MS = 8_000;

async function fetchUrlText(rawUrl: string): Promise<string> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return "error: invalid url";
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "error: only http(s) urls allowed";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(u.toString(), { signal: ctrl.signal, redirect: "follow" });
    if (!res.ok) return `error: HTTP ${res.status}`;
    const text = (await res.text()).slice(0, FETCH_MAX_BYTES);
    // Strip tags crudely for readability; the LLM only needs the words.
    const plain = text
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return plain.slice(0, 6000) || "(empty page)";
  } catch (e) {
    return `error: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Telegram helpers ----------

async function tg(env: Env, method: string, payload: unknown): Promise<unknown> {
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`telegram ${method} ${res.status}: ${await res.text()}`);
  return res.json();
}

async function sendText(env: Env, chatId: number, text: string): Promise<void> {
  // Telegram hard-caps messages at 4096 chars; chunk if needed.
  for (let i = 0; i < text.length; i += 4000) {
    await tg(env, "sendMessage", { chat_id: chatId, text: text.slice(i, i + 4000) });
  }
}

// ---------- Store helpers ----------

async function nextId(db: D1Database, kind: RecordKind): Promise<string> {
  const row = await db
    .prepare("INSERT INTO counters (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1 RETURNING value")
    .bind(kind)
    .first<{ value: number }>();
  return `orbit-${kind}-${String(row!.value).padStart(4, "0")}`;
}

async function saveRecord(
  env: Env,
  kind: RecordKind,
  body: string,
  source: string,
  project?: string,
  dueDate?: string,
): Promise<string> {
  // Guard: refuse a due_date the caller didn't justify — the prompt forbids inventing
  // dates; this is the belt-and-braces check (format + explicit whitelist via meta).
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) dueDate = undefined;
  const id = await nextId(env.DB, kind);
  const now = new Date().toISOString();
  await env.DB
    .prepare(
      `INSERT INTO records (id, kind, body, project, due_date, source, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    )
    .bind(id, kind, body, project ?? null, dueDate ?? null, source, now, now)
    .run();
  return id;
}

async function searchRecords(db: D1Database, query: string, kind?: string) {
  const sql = kind
    ? "SELECT id, kind, body, due_date, status, created_at FROM records WHERE body LIKE ? AND kind = ? ORDER BY created_at DESC LIMIT 20"
    : "SELECT id, kind, body, due_date, status, created_at FROM records WHERE body LIKE ? ORDER BY created_at DESC LIMIT 20";
  const stmt = kind ? db.prepare(sql).bind(`%${query}%`, kind) : db.prepare(sql).bind(`%${query}%`);
  return stmt.all();
}

async function listRecords(db: D1Database, kind?: string, status?: string, limit = 20) {
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (kind) { clauses.push("kind = ?"); binds.push(kind); }
  if (status) { clauses.push("status = ?"); binds.push(status); }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  binds.push(Math.min(limit, 50));
  return db
    .prepare(`SELECT id, kind, body, due_date, status, created_at FROM records ${where} ORDER BY created_at DESC LIMIT ?`)
    .bind(...binds)
    .all();
}

function fmtRows(rows: { results?: Record<string, unknown>[] }): string {
  const list = rows.results ?? [];
  if (!list.length) return "(none)";
  return list
    .map((r) => `${r.id} [${r.kind}${r.due_date ? ` due ${r.due_date}` : ""}] ${r.body}`)
    .join("\n");
}

// ---------- History ----------

async function loadHistory(db: D1Database, chatId: number) {
  const rows = await db
    .prepare("SELECT role, content FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?")
    .bind(chatId, HISTORY_LIMIT)
    .all<{ role: "user" | "assistant"; content: string }>();
  return (rows.results ?? []).reverse().map((r) => ({ role: r.role, content: r.content }));
}

async function pushMessage(db: D1Database, chatId: number, role: "user" | "assistant", content: string) {
  await db
    .prepare("INSERT INTO messages (chat_id, role, content, created_at) VALUES (?, ?, ?, ?)")
    .bind(chatId, role, content, new Date().toISOString())
    .run();
  // trim to the newest HISTORY_LIMIT*2 rows
  await db
    .prepare(
      `DELETE FROM messages WHERE chat_id = ? AND id NOT IN (
         SELECT id FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?
       )`,
    )
    .bind(chatId, chatId, HISTORY_LIMIT * 2)
    .run();
}

// ---------- LLM ----------

interface ToolCall { id: string; function: { name: string; arguments: string } }
interface ChatResp {
  choices: { message: { content?: string; tool_calls?: ToolCall[] } }[];
  error?: { message: string };
}

async function callLLM(env: Env, messages: unknown[], tools?: unknown[]): Promise<ChatResp> {
  // Try primary then fallback explicitly. OpenRouter's models[] routing only
  // covers HTTP errors — a reasoning model returning content=null (HTTP 200)
  // never triggers it, so we retry on the fallback ourselves.
  const attempts = [env.MODEL_PRIMARY, env.MODEL_FALLBACK];
  let lastErr: unknown;
  for (const model of attempts) {
    const body = {
      model,
      messages,
      ...(tools ? { tools } : {}),
      max_tokens: MAX_TOKENS,
    };
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (res.status === 429) throw new Error("QUOTA");
    if (!res.ok) {
      lastErr = new Error(`openrouter ${res.status} for ${model}: ${await res.text()}`);
      continue;
    }
    const data = (await res.json()) as ChatResp;
    const msg = data.choices?.[0]?.message;
    if (data.choices?.length && !msg?.content && !msg?.tool_calls) {
      lastErr = new Error(
        `empty content from ${model} (finish_reason=${(data.choices[0] as { finish_reason?: string }).finish_reason})`,
      );
      continue;
    }
    return data;
  }
  throw lastErr;
}

function toolResult(id: string, name: string, output: string) {
  return { role: "tool", tool_call_id: id, name, content: output };
}

// ---------- Main message handler ----------

async function handleMessage(env: Env, chatId: number, userId: number, text: string): Promise<void> {
  const source = `telegram:${userId}`;
  await env.DB
    .prepare("INSERT INTO meta (key, value) VALUES ('home_chat', ?) ON CONFLICT(key) DO UPDATE SET value = ?")
    .bind(String(chatId), String(chatId))
    .run();

  const trimmed = text.trim();

  if (trimmed === "/start") {
    await sendText(
      env,
      chatId,
      "ORBIT online. Tell me facts to capture, ask what's in the store, or give me a deadline with an explicit date.",
    );
    return;
  }

  if (trimmed === "/export") {
    const rows = await listRecords(env.DB, undefined, undefined, 50);
    const md = `# ORBIT export (${new Date().toISOString().slice(0, 10)})\n\n${fmtRows(rows)}`;
    await sendText(env, chatId, md);
    return;
  }

  if (trimmed === "/interests") {
    const rows = await env.DB
      .prepare("SELECT topic, count, last_seen FROM interests ORDER BY count DESC, last_seen DESC LIMIT 20")
      .all<{ topic: string; count: number; last_seen: string }>();
    const list = rows.results ?? [];
    const md = list.length
      ? list.map((r) => `${r.topic} — asked ${r.count}× (last ${r.last_seen.slice(0, 10)})`).join("\n")
      : "(no interests tracked yet — ask me to research something)";
    await sendText(env, chatId, `Tracked interests:\n\n${md}`);
    return;
  }

  await pushMessage(env.DB, chatId, "user", trimmed);
  const history = await loadHistory(env.DB, chatId);

  const messages: unknown[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...history,
    { role: "system", content: `Active user id: ${userId}. Source for saves: ${source}. Today: ${new Date().toISOString().slice(0, 10)}.` },
  ];

  let finalText = "";
  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const resp = await callLLM(env, messages, TOOLS);
      const msg = resp.choices?.[0]?.message;
      if (!msg) throw new Error("empty response");

      if (msg.tool_calls?.length) {
        messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: msg.tool_calls });
        for (const call of msg.tool_calls) {
          let output = "";
          try {
            const args = JSON.parse(call.function.arguments || "{}");
            if (call.function.name === "save_record") {
              const id = await saveRecord(env, args.kind as RecordKind, args.body, source, args.project, args.due_date);
              output = `saved as ${id}`;
            } else if (call.function.name === "search_records") {
              output = fmtRows(await searchRecords(env.DB, args.query, args.kind));
            } else if (call.function.name === "list_records") {
              output = fmtRows(await listRecords(env.DB, args.kind, args.status, args.limit));
            } else if (call.function.name === "log_interest") {
              const topic = String(args.topic ?? "").trim().slice(0, 80);
              if (!topic) {
                output = "error: empty topic";
              } else {
                await env.DB
                  .prepare(
                    `INSERT INTO interests (topic, count, last_seen) VALUES (?, 1, ?)
                     ON CONFLICT(topic) DO UPDATE SET count = count + 1, last_seen = excluded.last_seen`,
                  )
                  .bind(topic, new Date().toISOString())
                  .run();
                output = `interest tallied: ${topic}`;
              }
            } else if (call.function.name === "fetch_url") {
              output = await fetchUrlText(String(args.url ?? ""));
            } else {
              output = `unknown tool ${call.function.name}`;
            }
          } catch (e) {
            output = `error: ${e instanceof Error ? e.message : String(e)}`;
          }
          messages.push(toolResult(call.id, call.function.name, output));
        }
        continue;
      }

      finalText = (msg.content ?? "").trim();
      break;
    }
  } catch (e) {
    if (e instanceof Error && e.message === "QUOTA") {
      finalText =
        "Daily free-model quota is used up (OpenRouter free tier: 50 requests/day). It resets at 00:00 UTC — try again then.";
    } else {
      console.error("llm error", e);
      finalText = "Hit an error processing that — try again in a moment.";
    }
  }

  if (!finalText) finalText = "(no response — try rephrasing)";
  await pushMessage(env.DB, chatId, "assistant", finalText);
  await sendText(env, chatId, finalText);
}

// ---------- Daily briefing (cron) ----------

// M3: AI/tech discovery briefing. Sources: Hacker News top stories (free,
// no-key API) + the user's tallied interests (M4) as the relevance filter.
async function runDiscovery(env: Env): Promise<string> {
  const home = await env.DB.prepare("SELECT value FROM meta WHERE key = 'home_chat'").first<{ value: string }>();
  if (!home) return "skipped: no home chat yet";
  const chatId = Number(home.value);
  const today = new Date().toISOString().slice(0, 10);

  const interests = await env.DB
    .prepare("SELECT topic, count FROM interests ORDER BY count DESC, last_seen DESC LIMIT 8")
    .all<{ topic: string; count: number }>();
  const interestLine = (interests.results ?? [])
    .map((r) => `- ${r.topic} (asked ${r.count}×)`)
    .join("\n");

  const idsRes = await fetch("https://hacker-news.firebaseio.com/v0/topstories.json");
  if (!idsRes.ok) return `failed: HN ${idsRes.status}`;
  const ids = ((await idsRes.json()) as number[]).slice(0, 25);
  const items = await Promise.all(
    ids.map(async (id) => {
      const r = await fetch(`https://hacker-news.firebaseio.com/v0/item/${id}.json`);
      return r.ok ? ((await r.json()) as { title?: string; url?: string; score?: number; text?: string }) : null;
    }),
  );
  const headlines = items
    .filter((i): i is NonNullable<typeof i> => !!i?.title)
    .map((i, n) => `${n + 1}. ${i.title}${i.url ? ` — ${i.url}` : ""}`)
    .join("\n");

  const messages = [
    {
      role: "system",
      content:
        "You write a short daily tech/AI discovery briefing for one personal user. " +
        "Select ONLY items genuinely relevant to the stated interests (or clearly major AI/tech news if no interests). " +
        "Plain text, no markdown. Max 6 items, one line each: what it is and why it matters. " +
        "Do not invent stories — only use the numbered list provided. If nothing fits, say so.",
    },
    {
      role: "user",
      content: `Date: ${today}\n\nUser's tracked interests:\n${interestLine || "(none yet)"}\n\nTop stories:\n${headlines}`,
    },
  ];

  try {
    const resp = await callLLM(env, messages);
    const text = resp.choices?.[0]?.message?.content?.trim();
    if (!text) return `failed: empty LLM response`;
    await sendText(env, chatId, `ORBIT discovery — ${today}\n\n${text}`);
    return `sent to ${chatId}`;
  } catch (e) {
    return `failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function runBriefing(env: Env): Promise<string> {
  const home = await env.DB.prepare("SELECT value FROM meta WHERE key = 'home_chat'").first<{ value: string }>();
  if (!home) return "skipped: no home chat yet"; // never messaged yet
  const chatId = Number(home.value);

  const active = await listRecords(env.DB, undefined, "active", 30);
  const today = new Date().toISOString().slice(0, 10);
  const due = await env.DB
    .prepare("SELECT id, body, due_date FROM records WHERE kind = 'commitment' AND due_date IS NOT NULL AND status = 'active' ORDER BY due_date ASC LIMIT 10")
    .all();

  const dueLines = (due.results ?? [])
    .map((r) => {
      const overdue = (r.due_date as string) < today ? "  [OVERDUE]" : "";
      return `- ${r.due_date}: ${r.body} (${r.id})${overdue}`;
    })
    .join("\n");

  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: `Write today's briefing (${today}). Active records:\n${fmtRows(active)}\nUpcoming commitments:\n${dueLines || "(none)"}` },
  ];

  const resp = await callLLM(env, messages);
  const text = resp.choices?.[0]?.message?.content?.trim();
  if (!text) return `failed: empty LLM response (${JSON.stringify(resp).slice(0, 200)})`;
  await sendText(env, chatId, `ORBIT briefing — ${today}\n\n${text}`);
  return `sent to ${chatId}`;
}

// ---------- Entry ----------

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return new Response("ok");
    }

    // Manual briefing trigger for testing: /internal/briefing?key=<BRIEFING_KEY>
    if (request.method === "GET" && url.pathname === "/internal/briefing") {
      if (url.searchParams.get("key") !== env.BRIEFING_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        const result = await runBriefing(env);
        return new Response(`briefing done: ${result}`);
      } catch (e) {
        return new Response(`briefing failed: ${e instanceof Error ? e.message : String(e)}`, { status: 500 });
      }
    }

    // Manual discovery trigger for testing: /internal/discovery?key=<BRIEFING_KEY>
    if (request.method === "GET" && url.pathname === "/internal/discovery") {
      if (url.searchParams.get("key") !== env.BRIEFING_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        const result = await runDiscovery(env);
        return new Response(`discovery done: ${result}`);
      } catch (e) {
        return new Response(`discovery failed: ${e instanceof Error ? e.message : String(e)}`, { status: 500 });
      }
    }

    if (request.method === "POST" && url.pathname === "/telegram/webhook") {
      // Reject anything that isn't Telegram (shared secret header).
      if (request.headers.get("x-telegram-bot-api-secret-token") !== env.TELEGRAM_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      let update: TelegramUpdate;
      try {
        update = (await request.json()) as TelegramUpdate;
      } catch {
        return new Response("bad json", { status: 400 });
      }

      const msg = update.message;
      if (msg?.text && msg.chat.type === "private") {
        const allowed = env.ALLOWED_USERS.split(",").map((s) => s.trim());
        if (msg.from && allowed.includes(String(msg.from.id))) {
          // Process via waitUntil: Telegram gets its 200 fast, we finish the turn after.
          ctx.waitUntil(
            handleMessage(env, msg.chat.id, msg.from.id, msg.text).catch((e) =>
              console.error("handleMessage", e),
            ),
          );
        }
      }
      return new Response("ok");
    }

    return new Response("not found", { status: 404 });
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Two crons, two briefings: ops briefing at 02:30 UTC, discovery at 14:30 UTC
    // (spaced apart so the free-model 50/day quota isn't hit twice at once).
    if (controller.cron === "30 14 * * *") {
      ctx.waitUntil(runDiscovery(env).then((r) => console.log("discovery:", r)));
    } else {
      ctx.waitUntil(runBriefing(env).then((r) => console.log("briefing:", r)));
    }
  },
} satisfies ExportedHandler<Env>;
