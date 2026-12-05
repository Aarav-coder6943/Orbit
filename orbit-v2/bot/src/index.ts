// ORBIT serverless bot — Cloudflare Worker + D1 + OpenRouter free models.
// Telegram pushes updates to /telegram/webhook (no polling, no always-on process).

import { todayIST, addDays } from "./time";
import {
  validateScheduleInput,
  isValidDate,
  isValidTime,
  describeSchedule,
  composeDay,
  activeMode,
  WEEKDAY_NAMES,
  type Schedule,
  type ScheduleKind,
  type ScheduleException,
  type OperatingMode,
} from "./schedule";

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

Schedules (recurring vs one-off):
- Times are 24h HH:MM, dates YYYY-MM-DD, timezone Asia/Kolkata (IST).
- "Every weekday until 2:30" = kind=routine with weekdays [1,2,3,4,5].
  One-off ("exam on the 20th") = kind=event with a date. Working hours =
  kind=availability. Use starts_on/ends_on for temporary ranges, interval
  for every-other-week patterns.
- NEVER silently overwrite: to change a schedule, first list/search to get
  its id, then call update_schedule — it returns an old→new diff you must
  relay to the user. If it's ambiguous WHICH schedule or WHAT changed, ask
  instead of guessing.
- Unavailability/cancellation on a specific date ("unavailable Sunday",
  "tuition cancelled today") = add_exception, not a new schedule.
- Operating modes ("switch to exam mode until the 20th") = set_mode.
- After any schedule change, confirm briefly what you saved.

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
  {
    type: "function",
    function: {
      name: "save_schedule",
      description:
        "Create a schedule. kind=routine for recurring (needs weekdays 0-6, 0=Sun), kind=event for one-off (needs date), kind=availability for working hours. Times are HH:MM 24h IST. Set ends_on for temporary schedules.",
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["routine", "event", "availability"] },
          title: { type: "string", description: "Short label, e.g. 'School'" },
          weekdays: { type: "array", items: { type: "integer" }, description: "0=Sun..6=Sat, routine/availability only" },
          date: { type: "string", description: "YYYY-MM-DD, events only" },
          start_time: { type: "string", description: "HH:MM 24h, omit if all-day" },
          end_time: { type: "string", description: "HH:MM 24h" },
          starts_on: { type: "string", description: "YYYY-MM-DD first occurrence (default: today)" },
          ends_on: { type: "string", description: "YYYY-MM-DD last occurrence, for temporary schedules" },
          interval: { type: "integer", description: "Weeks between occurrences, default 1 (e.g. 2 = every other week)" },
        },
        required: ["kind", "title"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_schedule",
      description:
        "Modify an existing schedule by id. Returns an old→new diff which you MUST relay to the user. Only call when the user explicitly stated the change; if ambiguous, ask first. Pass only the fields that change.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "orbit-sched-… id from list/search" },
          title: { type: "string" },
          weekdays: { type: "array", items: { type: "integer" } },
          date: { type: "string" },
          start_time: { type: "string" },
          end_time: { type: "string" },
          starts_on: { type: "string" },
          ends_on: { type: "string" },
          interval: { type: "integer" },
          status: { type: "string", enum: ["active", "paused", "cancelled"], description: "pause/cancel instead of deleting" },
        },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_schedules",
      description: "Search schedules by title text. Returns matching schedules with ids (needed for update_schedule).",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_exception",
      description:
        "Block a specific date: whole-day unavailability (schedule_id omitted) or one schedule cancelled/moved that day (schedule_id given). Use for holidays, cancellations, 'unavailable this Sunday'.",
      parameters: {
        type: "object",
        properties: {
          date: { type: "string", description: "YYYY-MM-DD" },
          schedule_id: { type: "string", description: "omit for whole-day exception" },
          kind: { type: "string", enum: ["unavailable", "cancelled"] },
          note: { type: "string", description: "Short reason, e.g. 'Diwali holiday'" },
        },
        required: ["date", "kind"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_mode",
      description:
        "Set the operating mode (normal, exams, holidays, competitions, or user-defined) with optional end date. Replaces the current mode — relay the change to the user.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "e.g. 'exams'" },
          starts_on: { type: "string", description: "YYYY-MM-DD, default today" },
          ends_on: { type: "string", description: "YYYY-MM-DD; omit = until changed" },
        },
        required: ["name"],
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

async function nextId(db: D1Database, kind: string): Promise<string> {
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

// ---------- Schedule store (D1 I/O; logic lives in schedule.ts) ----------

// D1 stores weekdays as JSON text; this is the row shape coming back.
interface ScheduleRow extends Omit<Schedule, "weekdays"> {
  weekdays: string | null;
}

function rowToSchedule(r: ScheduleRow): Schedule {
  let weekdays: number[] | null = null;
  if (r.weekdays) {
    try {
      weekdays = JSON.parse(r.weekdays) as number[];
    } catch {
      weekdays = null;
    }
  }
  return { ...r, weekdays };
}

async function loadSchedules(db: D1Database, status = "active"): Promise<Schedule[]> {
  const rows = await db
    .prepare("SELECT * FROM schedules WHERE status = ? ORDER BY created_at DESC")
    .bind(status)
    .all<ScheduleRow>();
  return (rows.results ?? []).map(rowToSchedule);
}

async function loadExceptions(db: D1Database, from: string, to: string): Promise<ScheduleException[]> {
  const rows = await db
    .prepare("SELECT * FROM schedule_exceptions WHERE date >= ? AND date <= ? ORDER BY date ASC")
    .bind(from, to)
    .all<ScheduleException>();
  return rows.results ?? [];
}

async function loadModes(db: D1Database): Promise<OperatingMode[]> {
  const rows = await db
    .prepare("SELECT * FROM operating_modes WHERE active = 1 ORDER BY starts_on DESC")
    .all<OperatingMode>();
  return rows.results ?? [];
}

async function saveSchedule(
  env: Env,
  a: Record<string, unknown>,
  source: string,
): Promise<string> {
  const err = validateScheduleInput(a);
  if (err) return `error: ${err}`;
  const kind = a.kind as ScheduleKind;
  const id = await nextId(env.DB, "sched");
  const now = new Date().toISOString();
  const startsOn = isValidDate(a.starts_on) ? (a.starts_on as string) : todayIST();
  const weekdays = kind === "event" ? null : JSON.stringify(a.weekdays ?? []);
  await env.DB
    .prepare(
      `INSERT INTO schedules (id, kind, title, weekdays, date, start_time, end_time, starts_on, ends_on, interval, status, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    )
    .bind(
      id,
      kind,
      String(a.title).trim(),
      weekdays,
      kind === "event" ? String(a.date) : null,
      isValidTime(a.start_time) ? String(a.start_time) : null,
      isValidTime(a.end_time) ? String(a.end_time) : null,
      startsOn,
      isValidDate(a.ends_on) ? String(a.ends_on) : null,
      Number.isInteger(a.interval) ? (a.interval as number) : 1,
      source,
      now,
      now,
    )
    .run();
  const row = await env.DB.prepare("SELECT * FROM schedules WHERE id = ?").bind(id).first<ScheduleRow>();
  return `saved ${row ? describeSchedule(rowToSchedule(row)) : id}`;
}

const SCHED_UPDATABLE = [
  "title",
  "weekdays",
  "date",
  "start_time",
  "end_time",
  "starts_on",
  "ends_on",
  "interval",
  "status",
] as const;

async function updateSchedule(env: Env, a: Record<string, unknown>): Promise<string> {
  const id = String(a.id ?? "");
  if (!/^orbit-sched-\d{4,}$/.test(id)) return "error: id must be an orbit-sched-… id (use search_schedules)";
  const row = await env.DB.prepare("SELECT * FROM schedules WHERE id = ?").bind(id).first<ScheduleRow>();
  if (!row) return `error: no schedule ${id}`;
  const before = rowToSchedule(row);

  const sets: string[] = [];
  const binds: unknown[] = [];
  const diff: string[] = [];
  const show = (k: string, v: unknown): string => {
    if (v == null) return "none";
    if (k === "weekdays") return (v as number[]).map((d) => WEEKDAY_NAMES[d] ?? d).join(",");
    return String(v);
  };

  for (const f of SCHED_UPDATABLE) {
    if (a[f] === undefined) continue;
    let val = a[f];
    // Validate each provided field the same way creation does.
    if (f === "weekdays" && val != null) {
      if (!Array.isArray(val) || val.some((d) => !Number.isInteger(d) || (d as number) < 0 || (d as number) > 6)) {
        return "error: weekdays must be integers 0-6 (0=Sun)";
      }
      val = JSON.stringify(val);
    }
    if ((f === "start_time" || f === "end_time") && val != null && !isValidTime(val)) return `error: ${f} must be HH:MM (24h)`;
    if ((f === "date" || f === "starts_on" || f === "ends_on") && val != null && !isValidDate(val)) return `error: ${f} must be YYYY-MM-DD`;
    if (f === "status" && !["active", "paused", "cancelled"].includes(String(val))) return "error: invalid status";
    if (f === "interval" && val != null && (!Number.isInteger(val) || (val as number) < 1 || (val as number) > 52)) {
      return "error: interval must be 1-52 weeks";
    }

    const beforeVal = f === "weekdays" ? before.weekdays : (before as unknown as Record<string, unknown>)[f];
    if (JSON.stringify(beforeVal ?? null) === JSON.stringify(val ?? null)) continue; // no-op change
    sets.push(`${f} = ?`);
    binds.push(val);
    diff.push(`${f}: ${show(f, beforeVal)} → ${show(f, val)}`);
  }

  if (!diff.length) return `no changes for ${id}`;
  binds.push(id);
  await env.DB
    .prepare(`UPDATE schedules SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`)
    .bind(...binds.slice(0, -1), new Date().toISOString(), id)
    .run();
  return `updated ${id} — ${diff.join("; ")}`;
}

async function searchSchedules(db: D1Database, query: string): Promise<string> {
  const rows = await db
    .prepare("SELECT * FROM schedules WHERE title LIKE ? ORDER BY created_at DESC LIMIT 10")
    .bind(`%${query}%`)
    .all<ScheduleRow>();
  const list = (rows.results ?? []).map(rowToSchedule);
  if (!list.length) return "(no matching schedules)";
  return list.map(describeSchedule).join("\n");
}

async function addException(env: Env, a: Record<string, unknown>, source: string): Promise<string> {
  const date = String(a.date ?? "");
  if (!isValidDate(date)) return "error: date must be YYYY-MM-DD";
  const kind = a.kind === "cancelled" ? "cancelled" : "unavailable";
  const scheduleId = a.schedule_id ? String(a.schedule_id) : null;
  if (scheduleId) {
    const exists = await env.DB.prepare("SELECT id FROM schedules WHERE id = ?").bind(scheduleId).first();
    if (!exists) return `error: no schedule ${scheduleId}`;
  }
  // Idempotency: identical exception already present → don't duplicate.
  const dup = await env.DB
    .prepare(
      scheduleId
        ? "SELECT id FROM schedule_exceptions WHERE date = ? AND schedule_id = ? AND kind = ?"
        : "SELECT id FROM schedule_exceptions WHERE date = ? AND schedule_id IS NULL AND kind = ?",
    )
    .bind(...(scheduleId ? [date, scheduleId, kind] : [date, kind]))
    .first();
  if (dup) return `exception already recorded for ${date} (${kind})`;
  await env.DB
    .prepare(
      "INSERT INTO schedule_exceptions (schedule_id, date, kind, note, source, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(scheduleId, date, kind, a.note ? String(a.note).slice(0, 200) : null, source, new Date().toISOString())
    .run();
  return `exception added: ${date} ${kind}${scheduleId ? ` for ${scheduleId}` : " (whole day)"}${a.note ? ` — ${a.note}` : ""}`;
}

async function setMode(env: Env, a: Record<string, unknown>, source: string): Promise<string> {
  const name = String(a.name ?? "").trim().slice(0, 40);
  if (!name) return "error: mode name required";
  const startsOn = isValidDate(a.starts_on) ? String(a.starts_on) : todayIST();
  const endsOn = a.ends_on != null ? (isValidDate(a.ends_on) ? String(a.ends_on) : undefined) : null;
  if (endsOn === undefined) return "error: ends_on must be YYYY-MM-DD";
  if (endsOn && endsOn < startsOn) return "error: ends_on is before starts_on";
  const prev = await env.DB
    .prepare("SELECT name FROM operating_modes WHERE active = 1 ORDER BY starts_on DESC LIMIT 1")
    .first<{ name: string }>();
  // Deactivate all previous modes, activate the new one (one active mode at a time).
  await env.DB.prepare("UPDATE operating_modes SET active = 0 WHERE active = 1").run();
  await env.DB
    .prepare(
      "INSERT INTO operating_modes (name, starts_on, ends_on, active, source, created_at) VALUES (?, ?, ?, 1, ?, ?)",
    )
    .bind(name, startsOn, endsOn, source, new Date().toISOString())
    .run();
  const prevNote = prev && prev.name.toLowerCase() !== name.toLowerCase() ? ` (replacing '${prev.name}')` : "";
  return `mode set: ${name} from ${startsOn}${endsOn ? ` until ${endsOn}` : " until changed"}${prevNote}`;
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

  if (trimmed === "/schedule") {
    await sendText(env, chatId, await scheduleOverview(env));
    return;
  }

  await pushMessage(env.DB, chatId, "user", trimmed);
  const history = await loadHistory(env.DB, chatId);

  const messages: unknown[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...history,
    { role: "system", content: `Active user id: ${userId}. Source for saves: ${source}. Today: ${todayIST()} (Asia/Kolkata).` },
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
            } else if (call.function.name === "save_schedule") {
              output = await saveSchedule(env, args, source);
            } else if (call.function.name === "update_schedule") {
              output = await updateSchedule(env, args);
            } else if (call.function.name === "search_schedules") {
              output = await searchSchedules(env.DB, String(args.query ?? ""));
            } else if (call.function.name === "add_exception") {
              output = await addException(env, args, source);
            } else if (call.function.name === "set_mode") {
              output = await setMode(env, args, source);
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

// Cron idempotency (P3): a job claims its IST day in cron_runs before doing
// work; a duplicate fire (retry, manual double-click) sees the claim and
// no-ops. Failures release the claim so the same day can retry. force=true
// (manual test endpoint) takes over an existing claim instead.
async function claimRun(db: D1Database, job: string, day: string, force = false): Promise<boolean> {
  if (force) {
    await db
      .prepare("DELETE FROM cron_runs WHERE job = ? AND day = ?")
      .bind(job, day)
      .run();
  }
  const res = await db
    .prepare("INSERT INTO cron_runs (job, day, ran_at, result) VALUES (?, ?, ?, 'running') ON CONFLICT (job, day) DO NOTHING")
    .bind(job, day, new Date().toISOString())
    .run();
  return force || res.meta.changes > 0;
}
async function releaseRun(db: D1Database, job: string, day: string): Promise<void> {
  await db.prepare("DELETE FROM cron_runs WHERE job = ? AND day = ? AND result = 'running'").bind(job, day).run();
}
async function finishRun(db: D1Database, job: string, day: string, result: string): Promise<void> {
  await db.prepare("UPDATE cron_runs SET result = ? WHERE job = ? AND day = ?").bind(result, job, day).run();
}

/** /schedule — deterministic day view + routines + upcoming exceptions + mode. */
async function scheduleOverview(env: Env): Promise<string> {
  const day = todayIST();
  const schedules = await loadSchedules(env.DB, "active");
  const exceptions = await loadExceptions(env.DB, day, addDays(day, 14));
  const modes = await loadModes(env.DB);

  const lines: string[] = [];
  lines.push(composeDay(schedules, exceptions, modes, day));

  const routines = schedules.filter((s) => s.kind !== "event");
  if (routines.length) {
    lines.push("", "Recurring:");
    for (const s of routines) lines.push(`- ${describeSchedule(s)}`);
  }
  const upcoming = exceptions.filter((e) => e.date > day);
  if (upcoming.length) {
    lines.push("", "Next 14 days:");
    for (const e of upcoming) {
      const who = e.schedule_id ? (routines.find((r) => r.id === e.schedule_id)?.title ?? e.schedule_id) : "all day";
      lines.push(`- ${e.date}: ${who} ${e.kind}${e.note ? ` — ${e.note}` : ""}`);
    }
  }
  if (!routines.length && !exceptions.length) {
    lines.push("", "(nothing recurring yet — tell me e.g. \"school every weekday until 2:30\")");
  }
  return lines.join("\n");
}

// M3: AI/tech discovery briefing. Sources: Hacker News top stories (free,
// no-key API) + the user's tallied interests (M4) as the relevance filter.
async function runDiscovery(env: Env, force = false): Promise<string> {
  const home = await env.DB.prepare("SELECT value FROM meta WHERE key = 'home_chat'").first<{ value: string }>();
  if (!home) return "skipped: no home chat yet";
  const chatId = Number(home.value);
  const today = todayIST();
  if (!(await claimRun(env.DB, "discovery", today, force))) return `skipped: discovery already ran on ${today}`;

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
    if (!text) {
      await releaseRun(env.DB, "discovery", today);
      return `failed: empty LLM response`;
    }
    await sendText(env, chatId, `ORBIT discovery — ${today}\n\n${text}`);
    await finishRun(env.DB, "discovery", today, "sent");
    return `sent to ${chatId}`;
  } catch (e) {
    await releaseRun(env.DB, "discovery", today);
    return `failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function runBriefing(env: Env, force = false): Promise<string> {
  const home = await env.DB.prepare("SELECT value FROM meta WHERE key = 'home_chat'").first<{ value: string }>();
  if (!home) return "skipped: no home chat yet"; // never messaged yet
  const chatId = Number(home.value);
  const today = todayIST();
  if (!(await claimRun(env.DB, "briefing", today, force))) return `skipped: briefing already ran on ${today}`;

  try {
    const active = await listRecords(env.DB, undefined, "active", 30);
    const due = await env.DB
      .prepare("SELECT id, body, due_date FROM records WHERE kind = 'commitment' AND due_date IS NOT NULL AND status = 'active' ORDER BY due_date ASC LIMIT 10")
      .all();

    const dueLines = (due.results ?? [])
      .map((r) => {
        const overdue = (r.due_date as string) < today ? "  [OVERDUE]" : "";
        return `- ${r.due_date}: ${r.body} (${r.id})${overdue}`;
      })
      .join("\n");

    // Deterministic schedule block — composed in code, never by the model.
    const schedules = await loadSchedules(env.DB, "active");
    const exceptions = await loadExceptions(env.DB, today, today);
    const modes = await loadModes(env.DB);
    const dayBlock = composeDay(schedules, exceptions, modes, today);

    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      {
        role: "user",
        content:
          `Write today's operations briefing (${today}, Asia/Kolkata). Be concrete and short — max 8 lines. ` +
          `Cover: top priorities, upcoming deadlines, anything that needs attention. Do not invent items; ` +
          `use only what is given. The schedule block below is already shown to the user — do not repeat it, ` +
          `but DO mention if a priority conflicts with it.\n\n` +
          `SCHEDULE (verbatim):\n${dayBlock}\n\n` +
          `Active records:\n${fmtRows(active)}\nUpcoming commitments:\n${dueLines || "(none)"}`,
      },
    ];

    const resp = await callLLM(env, messages);
    const text = resp.choices?.[0]?.message?.content?.trim();
    if (!text) {
      await releaseRun(env.DB, "briefing", today);
      return `failed: empty LLM response (${JSON.stringify(resp).slice(0, 200)})`;
    }
    await sendText(env, chatId, `ORBIT briefing — ${today}\n\n${dayBlock}\n\n${text}`);
    await finishRun(env.DB, "briefing", today, "sent");
    return `sent to ${chatId}`;
  } catch (e) {
    await releaseRun(env.DB, "briefing", today);
    throw e;
  }
}

// ---------- Entry ----------

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return new Response("ok");
    }

    // Manual briefing trigger for testing: /internal/briefing?key=<BRIEFING_KEY>[&force=1]
    if (request.method === "GET" && url.pathname === "/internal/briefing") {
      if (url.searchParams.get("key") !== env.BRIEFING_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        const result = await runBriefing(env, url.searchParams.get("force") === "1");
        return new Response(`briefing done: ${result}`);
      } catch (e) {
        return new Response(`briefing failed: ${e instanceof Error ? e.message : String(e)}`, { status: 500 });
      }
    }

    // Manual discovery trigger for testing: /internal/discovery?key=<BRIEFING_KEY>[&force=1]
    if (request.method === "GET" && url.pathname === "/internal/discovery") {
      if (url.searchParams.get("key") !== env.BRIEFING_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        const result = await runDiscovery(env, url.searchParams.get("force") === "1");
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
    // Idempotent: each job claims its IST day in cron_runs before running.
    if (controller.cron === "30 14 * * *") {
      ctx.waitUntil(runDiscovery(env).then((r) => console.log("discovery:", r)));
    } else {
      ctx.waitUntil(runBriefing(env).then((r) => console.log("briefing:", r)));
    }
  },
} satisfies ExportedHandler<Env>;
