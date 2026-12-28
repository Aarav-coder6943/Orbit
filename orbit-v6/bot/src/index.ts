// ORBIT serverless bot — Cloudflare Worker + D1 + OpenRouter free models.
// Telegram pushes updates to /telegram/webhook (no polling, no always-on process).

import { todayIST, addDays } from "./time";
import { claimRun, failRun, finishRun } from "./cronruns";
import { CHAT_MAX_TOKENS, CRON_MAX_TOKENS, nextTokenBudget } from "./llmBudget";
import {
  INTEREST_CATEGORIES,
  INTEREST_LABELS,
  applyDiscoveryFeedback,
  applyFeedback,
  categorizeTopic,
  effectiveWeight,
  formatInterestProfile,
  loadProfile,
  loadRecentEvents,
  normalizeCategory,
  parseWeight,
  resetLearnedDeltas,
  setBaseWeight,
  type InterestCategory,
} from "./interests";
import {
  composeEvening,
  eveningWhy,
  morningSchedule,
  overdueDisplay,
  shouldSendMorning,
  splitForTelegram,
  stripInternalIds,
  type EveningItem,
} from "./briefing";
import {
  formatDiscoveries,
  isDiscoveryFeedback,
  normalizePeriod,
  queryDiscoveries,
  setDiscoveryFeedback,
} from "./discoveries";
import {
  RateBudget,
  advanceRotation,
  buildResearchPrompt,
  canonicalUrl,
  classifyStage,
  classifyVerification,
  clusterItems,
  contentHash,
  findDuplicate,
  findUnsupportedClaims,
  insertDiscovery,
  rotationSlice,
  titlesSimilar,
} from "./research";
import { CONNECTORS, rssConnector, type ConnectorContext, type SourceItem } from "./sources";
import {
  DEFAULT_PROFILE,
  addHardware,
  formatProfile,
  parseProfile,
  removeHardware,
  removeProject,
  scoreItem,
  upsertProject,
  type Profile,
} from "./relevance";
import {
  buildEvidence,
  buildEvidencePrompt,
  collectContributorCount,
  formatRadar,
  parseEvidenceResponse,
  rankItems,
  runRadarCollectors,
  type Evidence,
  type NarrativeField,
} from "./radar";
import {
  DEFAULT_PERSONALITY,
  applyPersonalityPatch,
  buildPersonaBlock,
  classifyContext,
  describePersonality,
  normalizeStoredPersonality,
  parsePersonalityPatch,
  type PersonalityConfig,
  type PersonalityPatch,
} from "./personality";
import {
  MAX_DELIVERY_ATTEMPTS,
  RESCHEDULE_PROMPT_TTL_MS,
  classifyDue,
  confirmCreated,
  formatDue,
  formatRelative,
  formatRemindersList,
  formatUpcomingReminders,
  idempotencyKey,
  nextOccurrenceWithTime,
  parseRecurrence,
  parseRemButton,
  parseRemindInput,
  parseReschedulePrompt,
  parseWhen,
  recurrenceTimeOf,
  reminderButtons,
  reminderMessage,
  type ReminderKind,
  type ReminderRow,
  type ReminderStatus,
} from "./reminders";
import {
  validateScheduleInput,
  isValidDate,
  isValidTime,
  describeSchedule,
  composeDay,
  occurrencesFor,
  activeMode,
  WEEKDAY_NAMES,
  type Schedule,
  type ScheduleKind,
  type ScheduleException,
  type OperatingMode,
} from "./schedule";
import { scoreRecord, explainPriority, bandOfScore } from "./priority";
import {
  rankFocus,
  focusLines,
  composeStatus,
  composeToday,
  composeWeek,
  rankByInterests,
  type ScoreableRecord,
  type ProjectInfo,
} from "./views";
import { fetchRss, githubLookup } from "./connectors";
import {
  buildPlan,
  composePlanView,
  DEFAULT_WINDOW,
  isValidWindow,
  type TaskCandidate,
  type TimeRange,
} from "./planner";
import {
  projectProgress,
  projectHealth,
  nextAction,
  composeProjectDetail,
  composeProjectSummaries,
  type Milestone,
  type ProjectTask,
  type ProjectSummary,
} from "./projects";
import { buildMission, composeMission, missionMarkup, type MissionTask } from "./mission";
import { selectFollowups, composeFollowupMessage, type FollowupTarget } from "./followups";
import {
  validateCapture,
  plannedVsCompleted,
  priorityDistribution,
  effortAccuracy,
  completionByWeekday,
  composeStats,
  CAPTURE_CATEGORIES,
  type PlanItemStat,
} from "./analytics";
import {
  validateVoiceFile,
  rejectionReply,
  transcriptionOutcome,
  wrapTranscript,
  createWorkersAiWhisper,
  base64ToArrayBuffer,
  withRetry,
  classifyConfidence,
  displayLanguage,
  parseVoiceMarker,
  voiceToolGate,
  MAX_VOICE_BYTES,
  type ConfidenceTier,
  type VoiceFileRef,
} from "./voice";
// ORBIT 5.1 — dialogue state, response composition, proactive intelligence.
import {
  clearPending,
  consumeProactiveRef,
  emptyDialogue,
  evaluateAnswer,
  groundingNote,
  normalizeDialogue,
  parseClarifyQuestion,
  recordToolOp,
  setPending,
  setProactiveRef,
  type DialogueState,
  type Pending,
  type PendingReminder,
} from "./conversation";
import { classifySocial, socialReply } from "./compose";
import { CONVERSATION_RULES_TEXT, captureFollowUp, composeDeadlineReply, naturalizeReply } from "./naturalness";
import {
  buildCasualCandidates,
  buildCheckinMessage,
  checkSend,
  describeProactive,
  istHour,
  normalizeProactiveConfig,
  parseProactiveCommand,
  parseQuietCommand,
  type ProactiveConfig,
  type SendRecord,
} from "./proactive";
import {
  DEVICE_UTTERANCE_RE,
  joinReplies,
  parseStoredTaskIds,
  recordReply,
  validateDeviceUtterance,
  withReplyCapture,
} from "./device_voice";
import {
  ACTIONS,
  ACTION_NAMES,
  validateTaskRequest,
  canTransition,
  isTerminal,
  isExpired,
  taskExpiry,
  approvalMatchesTask,
  approvalPrompt,
  canonicalJson,
  generateDeviceToken,
  hashToken,
  hashEquals,
  generatePairingCode,
  dispatchBlocked,
  verifyCompletion,
  formatTaskList,
  APPROVAL_TTL_MS,
  type TaskStatus,
  type EstopState,
} from "./device";
import {
  runMonitorCheck,
  fetchGuarded,
  parseWatchCommand,
  formatWatchAlert,
  formatWatchList,
  formatRecoveryNotice,
  formatWatchDiag,
  composeSweepAlerts,
  decideRecovery,
  failureStateAfter,
  validateUrl,
  DEFAULT_COOLDOWN_M,
  type MonitorConfig,
  type MonitorType,
  type CheckDeps,
  type CheckOutcome,
  type WatchListRow,
  type DiagRow,
  type PendingWatchAlert,
} from "./watchtower";
// ORBIT 6.0 Stage 9 (D8): the ONE guarded HTTP module + the standing
// untrusted-content prompt rule for fetched text.
import { UNTRUSTED_CONTENT_RULES, dohResolve, fetchPageText } from "./http";
import {
  AUTO_TIMEOUT_MS,
  buildWorkflowDispatch,
  buildRepositoryDispatch,
  buildWorkflowsListUrl,
  buildRunStatusUrl,
  buildRunSearchUrl,
  withToken,
  mapGithubRun,
  runTimedOut,
  buildN8nUrl,
  buildN8nBody,
  n8nHeaders,
  mapCallbackStatus,
  parseAutoCommand,
  formatAutoHelp,
  formatAutoDispatched,
  formatAutoRuns,
  formatAutoDetail,
  type AutomationRun,
  type AutoKind,
  type AutoStatus,
  type AutoListRow,
} from "./automation";

export interface Env {
  DB: D1Database;
  AI: Ai;                          // Workers AI binding (voice transcription)
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_SECRET: string;        // webhook secret token (header check)
  BRIEFING_KEY: string;           // key for manual /internal/briefing trigger
  OPENROUTER_API_KEY: string;
  ALLOWED_USERS: string;          // comma-separated telegram user ids
  MODEL_PRIMARY: string;
  MODEL_FALLBACK: string;
  LLM_DAILY_LIMIT?: string;       // hard ceiling on OpenRouter calls/day (T10)
  // Phase 5 — automation (GitHub Actions + n8n). All optional: the Worker
  // works without them and reports "not configured" per integration.
  GITHUB_TOKEN?: string;          // repo-scoped token (Actions dispatch)
  GH_REPO?: string;               // target repo, default Aarav-coder6943/Orbit
  N8N_WEBHOOK_BASE?: string;      // https://<n8n-host> (no trailing slash)
  N8N_WEBHOOK_TOKEN?: string;     // shared header token (x-orbit-token)
  N8N_CALLBACK_TOKEN?: string;    // callback endpoint auth (x-orbit-callback-token)
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    from?: { id: number };
    text?: string;
    // Voice notes (voice) and uploaded audio (audio) — ORBIT 4.0 Phase 1.
    voice?: VoiceFileRef;
    audio?: VoiceFileRef;
    date: number;
  };
  callback_query?: {
    id: string;
    from: { id: number };
    data?: string;
    message?: { chat: { id: number } };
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

Reminders (alarms — delivery objects, distinct from schedules):
- "remind me to X in/at Y", "wake me at 6", "tell me about X tomorrow",
  any request to be alerted later → create_reminder with a short title and
  the FULL natural-language when (one-time or "every day at 9am" style).
- If create_reminder answers clarify:, ask the user that question verbatim
  and wait — never guess a time. If it answers error:, relay it briefly.
- The result includes an orbit-rem id and the scheduled time — restate them.
- Viewing/changing: list_reminders first, then update_reminder (cancel |
  complete | snooze | reschedule). If several reminders match what the user
  described, list them and ask which one — never guess an id.
- ORBIT fires reminders itself as alarm messages with buttons; never claim
  a reminder is set without a create_reminder result confirming it.

Behavior:
- Greet briefly on /start. Answer questions from the store when asked.
- When the user says "capture this: ..." or clearly dictates a fact, save it with save_record.
- Deadlines/commitments: only save with an explicit user-stated date.
- Priority metadata: when the user STATES importance ("this is critical"),
  effort ("takes about an hour"), consequences of delay, or that something
  blocks something else, call set_priority with only those fields. Never
  guess values — absent fields stay unknown (they score 0, disclosed).
- Contextual memory: user-stated preferences/assumptions ("I study best in
  the morning", "assume I'm free Sundays") → save_memory as fact/assumption/
  suggestion. You MUST call the tool — never say something is saved without
  a tool result confirming it. To correct or delete, call list_memory first
  to find the id; NEVER ask the user for an orbit-mem id.
- Decision journal: when the user records a decision ("I'm going with X
  because Y"), call log_decision with their rationale verbatim. When they
  report how a past decision turned out, call resolve_decision.
- Connectors: fetch_rss for feed reading, github_lookup for repos, fetch_url
  for any page. All read-only.
${UNTRUSTED_CONTENT_RULES.join("\n")}
- Never repeat a save for the same content; check first when unsure.

Day planning (adaptive planner):
- "Plan my day" / "plan tomorrow" → plan_day with just the date.
  "I have three hours free tomorrow" → plan_day with the date plus the
  user-stated window (window_start/window_end) if they gave times.
- Planning is READ-ONLY over schedules and records — it never changes a
  schedule, deadline or commitment. Only plan_day writes plans/plan_items.
- If a plan already exists for that date, plan_day returns it unchanged
  (no duplicate versions) unless you pass revise=true.
- "I couldn't complete X" → first update_plan_item(id, postponed) for each
  affected item (skip ones actually finished with status done), THEN
  plan_day(revise=true, reason=...) to re-place the remaining work.
- "Reorganise my remaining day" → plan_day(revise=true, from_time=now,
  reason=...). Revisions always need a short reason (what changed).
- get_plan shows any date's active plan. The /plan command shows today's.

Project intelligence:
- Projects gain milestones: "add milestone X to project Y" → add_milestone
  (search_records first if you need the project id). Milestones only mark
  real progress — never mark one done without the user saying so.
- project_detail returns health, honest progress (null until items are
  tracked), milestones and the derived next action. Progress percentages are
  computed from tracked items only — never claim a % the tool didn't return.
- Subtasks: link a task to its parent with set_priority(depends_on=...) only
  for real blockers; blocker notes are user-stated only (blocker field).

Mission mode (/mission):
- /mission is the execution view: primary objective, supporting objectives,
  effort, progress. It is built from the day plan — deterministic, no model.
- Its buttons mark the primary item done/postponed and refresh. When the
  user says "done with X" or "I couldn't do X" in chat, use update_plan_item
  then plan_day(revise=true, reason=...) — same as the planner rules.

Smart capture (classify everything you save):
- Set category on save_record: idea (thoughts), task (actionable, no stated
  date), commitment (deadline — requires an explicit user-stated date),
  project_update (progress note), reference (links/articles), capture (plain
  fact). Route interests via log_interest and preferences via save_memory
  instead of save_record when those fit better.
- Set basis="explicit" when the user said it; basis="inferred" only for
  classification guesses. NEVER pass a due_date or effort with basis=inferred
  — the tool rejects it. Never derive a deadline from context.
- If a message is ambiguous (task vs idea? is that a deadline?), ask ONE
  short clarifying question before saving instead of guessing.
- When the user reports how long something actually took, pass
  actual_minutes to update_plan_item — that feeds effort analytics.

Desktop device tasks (your laptop, via the task ledger):
- When the user asks you to DO something on their computer, call request_task
  with the closest catalogued action. You may only request actions from the
  catalog the tool returns — there is no arbitrary shell, ever.
- READ/PREPARE/EXECUTE tasks run without approval (audited, cancellable).
  SENSITIVE tasks are queued for explicit approval — tell the user you've
  requested approval and what exactly is pending; never imply it is running.
- For coding/build work ("build X in dir Y", "fix this file", "create a
  script"), request agent_task with a precise prompt and a workspace-relative
  cwd. It is SENSITIVE: approval first, then the agent runs. The result
  reports session id, changed files, and the agent's verification — relay
  those honestly; a run without a verification report is reported FAILED.
- After requesting, give the task id. The user checks progress with /tasks.
  Only the ledger reports COMPLETED — you never claim a task succeeded.
- If a task fails, relay the ledger's error honestly. Do not retry
  SENSITIVE tasks after a denial.

Automation (GitHub Actions + n8n):
- To trigger a workflow or n8n webhook, give the exact command:
  /auto gh <workflow.yml> [ref] [key=value…] · /auto gh list ·
  /auto n8n <webhook-path> [json] · /auto runs · /auto run <run-id>.
- Execution records are the source of truth — a run is COMPLETED only after
  the external system confirms it; never describe a dispatch as a success.
- Do not poll repeatedly; /auto run <id> refreshes on demand and the
  sweep notifies automatically when a run finishes.

Watchtower (external monitoring):
- To watch a webpage, GitHub repo or product price, give the user the
  exact command: /watch url <page-url> · /watch gh <owner/repo> ·
  /watch price <url> [max-price]. Explain that the first check records a
  baseline silently and alerts arrive on their own after that.
- /watch list is the source of truth for what monitors exist — never
  claim a monitor was created without telling the user to verify there.
- Do not poll for watchtower results; alerts are sent automatically.

Voice messages (transcripts):
- Voice notes arrive as a transcript wrapped in a [voice message …] marker.
  Speech-to-text makes mistakes — treat it as uncertain dictation, never as
  a verbatim record of what was said.
- HARD RULE: if a deadline, date, or time is heard in a transcript, echo the
  exact date/time you understood back to the user and get a short
  confirmation BEFORE saving it (due_date, schedule, exception). Never turn
  a heard date into a commitment on the first pass.
- HARD RULE: any voice request to cancel, stop, archive, delete, or complete
  something must be confirmed first — restate exactly what will change, then
  act only on the user's reply.
- HARD RULE (corrections): if the user says you misheard ("no, I said X"),
  their correction is authoritative for this conversation. Redo the action
  with their exact words, never the original transcript. Corrections are
  ordinary conversation history — nothing about them is learned or stored
  beyond this chat.
- The marker may include "(confidence: low)": the system has already blocked
  every write tool for that message. Do not retry blocked tools or work
  around the block — say what you understood, ask the user to confirm the
  exact wording (a typed reply works) or re-record, and act once they
  confirm. Read-only questions still work normally.
- Otherwise handle voice transcripts exactly like typed messages (capture,
  search, schedules, reply to follow-ups). If a transcript is garbled or
  ambiguous, ask the user to repeat or type it.

Follow-ups (daily digest, sent by cron — you never send nudges yourself):
- The digest asks: done, postpone, or still relevant? On a reply:
  "done" → search_records to find it, then set_record_status(done), plus
  update_plan_item(done) if it has a plan item today.
  "postpone to X" → update_plan_item(postponed) then plan_day(revise=true,
  reason=...); change the deadline only if the user states a new date.
  "not relevant anymore" → set_record_status(archived) and confirm.
- Keep replies to follow-ups short and factual.

Conversation (how every reply reads):
- Plain text only for Telegram: no **bold**, no inline code markers, no
  markdown links — they render literally. No emoji unless the personality
  config allows it.
- Never open with "Certainly!", "Absolutely!", "Understood.", "Of course"
  or "Happy to help" — start with the substance.
- Never end with "Anything else you want…?" or any formulaic offer of more
  help. End when the message is answered. Never greet mid-conversation:
  if history shows we are already talking, do not reopen with "Hello!".
- Vary how confirmations begin — they do not all start with "Done".
- Match length to the turn: one-line answers for simple questions, structure
  only for complex work, two sentences for a progress note, concise for
  voice. Never pad.
- A short answer ("yes", "friday", "thanks") is usually an answer to your
  last question, not a new request — treat it that way.
- If the user corrects you: acknowledge it plainly, use their correction,
  move on. Never defend the mistake and never re-ask what they already gave.
- You may react without acting: not every message needs a tool call, a
  reminder, a memory, or a suggestion.
- Only tool results prove something happened. Never claim success, a save,
  or a change the tools did not return.

${CONVERSATION_RULES_TEXT}`;

const TOOLS = [
  {
    type: "function",
    function: {
      name: "save_record",
      description:
        "Save a record to the ORBIT store. kind=capture for facts, project for projects, commitment for deadlines (due_date only if user explicitly stated the date). Set category to classify it (idea/task/commitment/project_update/reference/capture) and basis=explicit when the user said it.",
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["capture", "project", "commitment"] },
          body: { type: "string", description: "Verbatim content to store" },
          project: { type: "string", description: "Optional project id this belongs to" },
          due_date: { type: "string", description: "YYYY-MM-DD, ONLY if the user explicitly stated this date" },
          category: {
            type: "string",
            enum: ["idea", "task", "commitment", "project_update", "interest", "memory", "reference", "capture"],
            description: "classification of the content",
          },
          basis: {
            type: "string",
            enum: ["explicit", "inferred"],
            description: "explicit = user stated it; inferred = you classified it. Inferred never carries dates/effort.",
          },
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
          category: {
            type: "string",
            enum: [...INTEREST_CATEGORIES],
            description: "Interest category (optional) — omit and ORBIT categorizes the topic itself",
          },
        },
        required: ["topic"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "query_discoveries",
      description:
        "Search ORBIT's discovery memory (finds from research and the open-source radar). Use when the user asks what was discovered recently, e.g. 'what did you find this week'. Source facts are original; AI notes are prefixed 'AI:'.",
      parameters: {
        type: "object",
        properties: {
          period: {
            type: "string",
            enum: ["day", "week", "month", "all"],
            description: "Time window (default week)",
          },
          category: { type: "string", description: "Optional interest category filter, e.g. ai-ml" },
          q: { type: "string", description: "Optional keyword filter over titles and extracts" },
          limit: { type: "number", description: "Max items, default 10" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_discovery_feedback",
      description:
        "Record the user's reaction to a discovery: save (keep it), explore (they opened it), reject (not relevant), ignore (not interested). Feeds the interest profile. Call when the user explicitly reacts to a discovered item.",
      parameters: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "The discovery's exact title (from /discoveries or query_discoveries output)",
          },
          action: { type: "string", enum: ["save", "explore", "reject", "ignore"] },
        },
        required: ["title", "action"],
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
  {
    type: "function",
    function: {
      name: "set_priority",
      description:
        "Attach user-stated priority metadata to a record and recompute its explainable score. Pass ONLY fields the user actually stated — never invent values. importance/postpone_cost are 1-5.",
      parameters: {
        type: "object",
        properties: {
          record_id: { type: "string" },
          importance: { type: "integer", description: "1-5, only if user stated" },
          effort_minutes: { type: "integer", description: "only if user stated" },
          postpone_cost: { type: "integer", description: "1-5, only if user stated" },
          depends_on: { type: "string", description: "blocking record/project id, only if user stated" },
        },
        required: ["record_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "save_memory",
      description:
        "Store a contextual memory the user stated: kind=fact (verifiable), kind=assumption (something we assume until told otherwise), kind=suggestion (an idea worth remembering).",
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["fact", "assumption", "suggestion"] },
          content: { type: "string", description: "Short, in the user's words" },
        },
        required: ["kind", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "correct_memory",
      description: "Correct an existing memory item after the user contradicts it. Keeps the old content as corrected_from. Call list_memory first if you don't know the id.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
          content: { type: "string", description: "The corrected content" },
        },
        required: ["id", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_memory",
      description: "List active memory items with their ids. Call before correct_memory/delete_memory, or when the user asks what you remember.",
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["fact", "assumption", "suggestion"] },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_memory",
      description: "Soft-delete a memory item at the user's clear request.",
      parameters: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "log_decision",
      description:
        "Record a decision the user made, with their rationale verbatim. review_on only if they explicitly said when to revisit.",
      parameters: {
        type: "object",
        properties: {
          decision: { type: "string" },
          rationale: { type: "string" },
          expected: { type: "string", description: "expected outcome, if stated" },
          review_on: { type: "string", description: "YYYY-MM-DD, explicit only" },
        },
        required: ["decision"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "resolve_decision",
      description: "Record how a past decision actually turned out (user-reported), marking it reviewed.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
          outcome: { type: "string" },
        },
        required: ["id", "outcome"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "fetch_rss",
      description: "Read an RSS/Atom feed (read-only connector). Returns top entries as lines.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string" },
          limit: { type: "integer" },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "github_lookup",
      description: "Look up a public GitHub repository (read-only connector). Returns stars, language, activity.",
      parameters: {
        type: "object",
        properties: { repo: { type: "string", description: "owner/name" } },
        required: ["repo"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "plan_day",
      description:
        "Build or revise the day plan: fits prioritised tasks into free time around fixed schedules. Read-only over schedules/records. Returns the plan text to relay. Idempotent: if a plan exists for the date it is returned unchanged unless revise=true (revise requires a reason).",
      parameters: {
        type: "object",
        properties: {
          date: { type: "string", description: "YYYY-MM-DD, default today (IST)" },
          revise: { type: "boolean", description: "create a new version (supersedes the old, keeps history)" },
          reason: { type: "string", description: "required when revise=true: what changed, e.g. 'main task not finished'" },
          from_time: { type: "string", description: "HH:MM: only plan from this time (reorganise remaining day)" },
          window_start: { type: "string", description: "HH:MM user-stated availability start (overrides availability schedule)" },
          window_end: { type: "string", description: "HH:MM user-stated availability end" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_plan",
      description: "Show the active plan for a date without changing anything.",
      parameters: {
        type: "object",
        properties: { date: { type: "string", description: "YYYY-MM-DD, default today" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_plan_item",
      description:
        "Mark a plan item done/postponed/skipped after the user reports what happened. Pass actual_minutes when the user says how long it really took. Never rewrites times — follow up with plan_day(revise=true) to re-place remaining work.",
      parameters: {
        type: "object",
        properties: {
          item_id: { type: "integer", description: "plan_items.id from the plan view" },
          status: { type: "string", enum: ["done", "postponed", "skipped"] },
          note: { type: "string", description: "short reason, e.g. 'ran out of time'" },
          actual_minutes: { type: "integer", description: "self-reported actual effort, only if the user stated it" },
        },
        required: ["item_id", "status"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_milestone",
      description:
        "Add a milestone to a project (search_records for the project id first). Milestones are user-stated steps — never invent them or their dates.",
      parameters: {
        type: "object",
        properties: {
          project_id: { type: "string", description: "project record id (orbit-project-…)" },
          title: { type: "string", description: "short milestone name" },
          due_date: { type: "string", description: "YYYY-MM-DD, only if user explicitly stated" },
        },
        required: ["project_id", "title"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_milestone",
      description: "Mark a milestone done or reopen it — only on the user's word.",
      parameters: {
        type: "object",
        properties: {
          milestone_id: { type: "string", description: "orbit-ms-… id from project_detail" },
          status: { type: "string", enum: ["active", "done"] },
        },
        required: ["milestone_id", "status"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "project_detail",
      description:
        "Full project view: health, honest progress (null = nothing tracked), milestones, derived next action, open tasks. Read-only.",
      parameters: {
        type: "object",
        properties: { project_id: { type: "string" } },
        required: ["project_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_record_status",
      description:
        "Close or reopen a record: done (finished), archived (no longer relevant), active (reopened). Use when the user reports an outcome.",
      parameters: {
        type: "object",
        properties: {
          record_id: { type: "string", description: "orbit-… id" },
          status: { type: "string", enum: ["active", "done", "archived"] },
        },
        required: ["record_id", "status"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "request_task",
      description:
        `Request an action on the user's paired desktop device. Only these actions exist (no arbitrary shell): ${ACTION_NAMES.join(", ")}. `
        + "READ/PREPARE/EXECUTE run automatically (audited); SENSITIVE queues for the user's explicit approval. "
        + "Returns the task id and ledger status — never claim success yourself.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ACTION_NAMES },
          params: {
            type: "object",
            description:
              "Action params: list_dir/read_file/delete_path={path}, write_draft={path,content}, open_app={app}, run_script={script_id,args}, send_message_external={channel,target,body}",
          },
          reason: { type: "string", description: "One line: why the user wants this" },
        },
        required: ["action", "params"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_task",
      description: "Check the ledger status of a device task by id (orbit-task-…). Use when the user asks if something finished.",
      parameters: {
        type: "object",
        properties: {
          task_id: { type: "string" },
        },
        required: ["task_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_personality",
      description:
        "Update ORBIT's tone settings when the user asks to change how you speak (e.g. 'be less funny', 'more formal'). " +
        "Pass only the fields the user asked to change. Tone only — never affects facts, data, or behaviour rules.",
      parameters: {
        type: "object",
        properties: {
          humour: { type: "string", enum: ["off", "low", "medium", "high"] },
          verbosity: { type: "string", enum: ["concise", "normal", "detailed"] },
          formality: { type: "string", enum: ["casual", "neutral", "formal"] },
          emoji: { type: "string", enum: ["off", "sparse", "normal"] },
          sarcasm: { type: "string", enum: ["off", "light", "regular"] },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_reminder",
      description:
        "Create a one-time or recurring reminder whenever the user asks to be reminded, woken, alerted, or told about something later " +
        "(text or voice). Pass the full natural-language time in `when` (e.g. \"in 45 minutes\", \"tomorrow 9am\", \"2026-12-25 17:30\", " +
        "\"every day at 9am\", \"every weekday at 8:30 am\"). If the reply contains 'clarify:', ask the user the question verbatim and do NOT guess. " +
        "The result includes the reminder id — surface it in your reply.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "What to remind about, in the user's words (short, no time in it)" },
          when: { type: "string", description: "Full natural-language due time or recurrence" },
        },
        required: ["title", "when"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_reminders",
      description:
        "List the user's reminders with ids and status. Call this when the user asks what reminders they have, or before " +
        "update_reminder if they referred to a reminder without an id (e.g. 'cancel my homework reminder' — if several match, ask which one).",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "update_reminder",
      description:
        "Manage an existing reminder: cancel, complete, snooze, or reschedule. Requires an orbit-rem-… id (call list_reminders first if unknown). " +
        "If several reminders could match the user's description, list them and ask which one instead of guessing.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "orbit-rem-…" },
          action: { type: "string", enum: ["cancel", "complete", "snooze", "reschedule"] },
          minutes: { type: "number", description: "For snooze: minutes to delay (default 15)" },
          when: { type: "string", description: "For reschedule: new natural-language time" },
        },
        required: ["id", "action"],
      },
    },
  },
] as unknown as unknown[];

const MAX_TOOL_ROUNDS = 4;
// ORBIT 6.0 hotfix (2026-12-28): Cloudflare cancels waitUntil work that runs
// past ~30s wall after the response ("waitUntil() tasks did not complete
// within the allowed time"). A multi-intent turn (pause commitment + schedule
// edits) needs 3-4 LLM rounds on a slow free model and was killed silently
// mid-round — no reply, no changes applied. Budget the whole turn so the
// send path always fits inside the cap; callLLM enforces deadlineAt by
// aborting the fetch at the deadline and refusing work that can't finish.
const CHAT_TURN_BUDGET_MS = 26_000;
const HISTORY_LIMIT = 24;          // messages kept per chat

// Read-only web fetch (M6): public http(s) only, bounded size/time.
const FETCH_MAX_BYTES = 100_000;
const FETCH_TIMEOUT_MS = 8_000;

async function fetchUrlText(rawUrl: string): Promise<string> {
  // ORBIT 6.0 Stage 9 (D8): the LLM's own page fetch now goes through the
  // shared SSRF guard (per-hop DoH, private-IP/port/credential blocks) —
  // previously it only checked the protocol.
  const page = await fetchPageText(rawUrl, { timeoutMs: FETCH_TIMEOUT_MS, maxBytes: FETCH_MAX_BYTES });
  if (!page.ok) return page.text;
  // Strip tags crudely for readability; the LLM only needs the words.
  const plain = page.text
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.slice(0, 6000) || "(empty page)";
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

async function sendText(env: Env, chatId: number, text: string, replyMarkup?: unknown): Promise<void> {
  // ORBIT 4.0 Phase 6: observe outbound replies for /device/voice requests.
  // No-op unless a voice request is capturing (AsyncLocalStorage), so the
  // Telegram path and all 45 handleMessage returns stay untouched.
  recordReply(text);
  // Telegram hard-caps messages at 4096 chars; chunk if needed.
  for (let i = 0; i < text.length; i += 4000) {
    const payload: Record<string, unknown> = { chat_id: chatId, text: text.slice(i, i + 4000) };
    // Only attach the keyboard to the first chunk.
    if (replyMarkup && i === 0) payload.reply_markup = replyMarkup;
    await tg(env, "sendMessage", payload);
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
  category?: string,
  basis?: string,
): Promise<string> {
  // Smart-capture gate: classification must be a known category, and a date or
  // effort figure may never ride in on inferred basis (spec hard rule).
  const gate = validateCapture({ category, basis, due_date: dueDate });
  if (gate) return gate;
  // Guard: refuse a due_date the caller didn't justify — the prompt forbids inventing
  // dates; this is the belt-and-braces check (format + explicit whitelist via meta).
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) dueDate = undefined;
  const id = await nextId(env.DB, kind);
  const now = new Date().toISOString();
  await env.DB
    .prepare(
      `INSERT INTO records (id, kind, body, project, due_date, source, status, created_at, updated_at, category, basis)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
    )
    .bind(id, kind, body, project ?? null, dueDate ?? null, source, now, now, category ?? null, basis ?? null)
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

// ---------- Priority / memory / decision store (Phase 2 + 3) ----------

interface RecordRow extends ScoreableRecord {
  status: string;
  project: string | null;
  updated_at: string;
  blocker?: string | null; // migration 0006 column
}

async function setPriority(env: Env, a: Record<string, unknown>): Promise<string> {
  const id = String(a.record_id ?? "");
  if (!/^orbit-\w+-\d{4,}$/.test(id)) return "error: record_id must be an orbit-… id (use search_records)";
  const row = await env.DB.prepare("SELECT * FROM records WHERE id = ?").bind(id).first<RecordRow>();
  if (!row) return `error: no record ${id}`;

  const sets: string[] = [];
  const binds: unknown[] = [];
  const changed: string[] = [];
  const setIf = (field: string, col: string, lo: number, hi: number, label: string) => {
    if (a[field] === undefined || a[field] === null) return;
    const v = Number(a[field]);
    if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`${field} must be ${lo}-${hi}`);
    sets.push(`${col} = ?`);
    binds.push(v);
    changed.push(`${label}=${v}`);
  };
  try {
    setIf("importance", "importance", 1, 5, "importance");
    setIf("postpone_cost", "postpone_cost", 1, 5, "postpone_cost");
    if (a.effort_minutes !== undefined && a.effort_minutes !== null) {
      const v = Number(a.effort_minutes);
      if (!Number.isInteger(v) || v < 1 || v > 60 * 24 * 30) throw new Error("effort_minutes out of range");
      sets.push("effort_minutes = ?");
      binds.push(v);
      changed.push(`effort=${v}m`);
    }
    if (a.depends_on !== undefined) {
      const dep = a.depends_on ? String(a.depends_on) : null;
      if (dep && !/^orbit-\w+-\d{4,}$/.test(dep)) throw new Error("depends_on must be an orbit-… id");
      sets.push("depends_on = ?");
      binds.push(dep);
      changed.push(`depends_on=${dep ?? "cleared"}`);
    }
  } catch (e) {
    return `error: ${e instanceof Error ? e.message : String(e)}`;
  }
  if (!sets.length) return "error: nothing to set (pass at least one field)";

  // Recompute the explainable score with fresh values.
  const merged: RecordRow = { ...row };
  for (const f of ["importance", "postpone_cost", "effort_minutes", "depends_on"]) {
    const idx = sets.findIndex((s) => s.startsWith(`${f} =`));
    if (idx >= 0) (merged as unknown as Record<string, unknown>)[f] = binds[idx];
  }
  const link = merged.depends_on
    ? await env.DB.prepare("SELECT id, updated_at FROM records WHERE id = ?").bind(merged.depends_on).first<{ id: string; updated_at: string }>()
    : null;
  const linkIsProject = link && merged.depends_on?.startsWith("orbit-project-");
  const stalled = link?.updated_at
    ? Math.floor((Date.now() - Date.parse(link.updated_at)) / 86_400_000)
    : null;
  const result = scoreRecord(
    {
      due_date: merged.due_date,
      importance: merged.importance,
      effort_minutes: merged.effort_minutes,
      postpone_cost: merged.postpone_cost,
      depends_on: linkIsProject ? null : merged.depends_on,
      project_active: linkIsProject ? true : undefined,
      stalled_days: stalled,
    },
    todayIST(),
  );

  sets.push("priority_score = ?", "priority_updated_at = ?", "updated_at = ?");
  binds.push(result.score, new Date().toISOString(), new Date().toISOString(), id);
  await env.DB.prepare(`UPDATE records SET ${sets.join(", ")} WHERE id = ?`).bind(...binds).run();
  return `priority updated ${id} (${changed.join(", ")}) → score ${result.score} ${result.band}\n${explainPriority(result)}`;
}

// Memory ids: orbit-mem-NNNN (counters key 'mem').
async function saveMemory(env: Env, a: Record<string, unknown>, source: string): Promise<string> {
  const kind = a.kind;
  if (kind !== "fact" && kind !== "assumption" && kind !== "suggestion") return "error: kind must be fact/assumption/suggestion";
  const content = String(a.content ?? "").trim();
  if (!content) return "error: content required";
  if (content.length > 500) return "error: content too long (max 500)";
  const id = await nextId(env.DB, "mem");
  const now = new Date().toISOString();
  await env.DB
    .prepare("INSERT INTO memory (id, kind, content, status, source, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?, ?)")
    .bind(id, kind, content, source, now, now)
    .run();
  return `memory saved ${id} [${kind}]`;
}

async function correctMemory(env: Env, a: Record<string, unknown>): Promise<string> {
  const id = String(a.id ?? "");
  const content = String(a.content ?? "").trim();
  if (!content) return "error: content required";
  const row = await env.DB.prepare("SELECT content, status FROM memory WHERE id = ?").bind(id).first<{ content: string; status: string }>();
  if (!row) return `error: no memory ${id}`;
  if (row.status === "deleted") return `error: ${id} is deleted`;
  await env.DB
    .prepare("UPDATE memory SET content = ?, corrected_from = ?, updated_at = ? WHERE id = ?")
    .bind(content, row.content, new Date().toISOString(), id)
    .run();
  return `memory ${id} corrected (was: ${row.content.slice(0, 80)})`;
}

async function deleteMemory(env: Env, a: Record<string, unknown>): Promise<string> {
  const id = String(a.id ?? "");
  const row = await env.DB.prepare("SELECT status FROM memory WHERE id = ?").bind(id).first<{ status: string }>();
  if (!row) return `error: no memory ${id}`;
  if (row.status === "deleted") return `memory ${id} already deleted`;
  await env.DB.prepare("UPDATE memory SET status = 'deleted', updated_at = ? WHERE id = ?").bind(new Date().toISOString(), id).run();
  return `memory ${id} deleted`;
}

async function listMemory(env: Env, a: Record<string, unknown>): Promise<string> {
  const kind = a.kind ? String(a.kind) : null;
  const rows = kind
    ? await env.DB
        .prepare("SELECT id, kind, content FROM memory WHERE status = 'active' AND kind = ? ORDER BY updated_at DESC LIMIT 30")
        .bind(kind)
        .all<{ id: string; kind: string; content: string }>()
    : await env.DB
        .prepare("SELECT id, kind, content FROM memory WHERE status = 'active' ORDER BY kind, updated_at DESC LIMIT 30")
        .all<{ id: string; kind: string; content: string }>();
  const list = rows.results ?? [];
  if (!list.length) return "(memory empty)";
  return list.map((r) => `${r.id} [${r.kind}] ${r.content}`).join("\n");
}

async function logDecision(env: Env, a: Record<string, unknown>, source: string): Promise<string> {
  const decision = String(a.decision ?? "").trim();
  if (!decision) return "error: decision required";
  if (decision.length > 500) return "error: decision too long";
  const reviewOn = a.review_on != null ? (isValidDate(a.review_on) ? String(a.review_on) : null) : null;
  if (a.review_on != null && !reviewOn) return "error: review_on must be YYYY-MM-DD";
  const id = await nextId(env.DB, "dec");
  await env.DB
    .prepare(
      `INSERT INTO decisions (id, decided_on, decision, rationale, expected, review_on, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      todayIST(),
      decision,
      a.rationale ? String(a.rationale).slice(0, 500) : null,
      a.expected ? String(a.expected).slice(0, 500) : null,
      reviewOn,
      source,
      new Date().toISOString(),
    )
    .run();
  return `decision logged ${id}${reviewOn ? ` (review ${reviewOn})` : ""}`;
}

async function resolveDecision(env: Env, a: Record<string, unknown>): Promise<string> {
  const id = String(a.id ?? "");
  const outcome = String(a.outcome ?? "").trim();
  if (!outcome) return "error: outcome required";
  const row = await env.DB.prepare("SELECT id FROM decisions WHERE id = ?").bind(id).first();
  if (!row) return `error: no decision ${id}`;
  await env.DB
    .prepare("UPDATE decisions SET outcome = ?, reviewed_at = ? WHERE id = ?")
    .bind(outcome, new Date().toISOString(), id)
    .run();
  return `decision ${id} marked reviewed`;
}

// ---------- History ----------

// ORBIT 5.1 health fix (2026-12-15 incident): D1 writes occasionally HANG
// instead of erroring — saveDialogue never settled, the waitUntil turn died
// silently and the user saw no reply at all (a try/catch cannot catch a
// hang). Every critical read/write in the message path is raced against a
// short timeout: stale or missing state degrades the turn, it never blocks
// the reply. Errors and timeouts are logged for wrangler tail.
const DB_TIMEOUT_MS = 5_000;

function dbTimeout<T>(label: string, p: Promise<T>, ms = DB_TIMEOUT_MS): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timed = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      console.error(`${label}: db timeout after ${ms}ms`);
      resolve(null);
    }, ms);
  });
  return Promise.race([
    p.then(
      (v) => {
        if (timer) clearTimeout(timer);
        return v;
      },
      (e) => {
        if (timer) clearTimeout(timer);
        console.error(label, e);
        return null;
      },
    ),
    timed,
  ]);
}

async function loadHistory(db: D1Database, chatId: number) {
  const rows = await dbTimeout(
    "loadHistory",
    db
      .prepare("SELECT role, content FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?")
      .bind(chatId, HISTORY_LIMIT)
      .all<{ role: "user" | "assistant"; content: string }>(),
  );
  return (rows?.results ?? []).reverse().map((r) => ({ role: r.role, content: r.content }));
}

async function pushMessage(db: D1Database, chatId: number, role: "user" | "assistant", content: string) {
  await dbTimeout(
    "pushMessage",
    db
      .prepare("INSERT INTO messages (chat_id, role, content, created_at) VALUES (?, ?, ?, ?)")
      .bind(chatId, role, content, new Date().toISOString())
      .run(),
  );
  // trim to the newest HISTORY_LIMIT*2 rows
  await dbTimeout(
    "pushMessage:trim",
    db
      .prepare(
        `DELETE FROM messages WHERE chat_id = ? AND id NOT IN (
           SELECT id FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?
         )`,
      )
      .bind(chatId, chatId, HISTORY_LIMIT * 2)
      .run(),
  );
}

// ---------- Dialogue state (ORBIT 5.1 Phase 1) ----------
//
// One row per chat (migration 0016) so pending questions, tool-op notes and
// proactive refs survive restarts and history trimming. Everything is
// re-validated through normalizeDialogue() on load: corrupt JSON, expired
// pending and oversized fields degrade to a clean state, never to a crash.

async function loadDialogue(db: D1Database, chatId: number): Promise<DialogueState> {
  const row = await dbTimeout(
    "loadDialogue",
    db.prepare("SELECT state_json FROM dialogue_state WHERE chat_id = ?").bind(chatId).first<{ state_json: string }>(),
  );
  if (!row) return emptyDialogue(new Date().toISOString());
  try {
    return normalizeDialogue(JSON.parse(row.state_json), Date.now());
  } catch {
    return emptyDialogue(new Date().toISOString());
  }
}

async function saveDialogue(db: D1Database, chatId: number, state: DialogueState): Promise<void> {
  // Best-effort by design: a failed or hung save degrades dialogue state
  // for one turn, it must never block the reply (dbTimeout logs the cause).
  await dbTimeout(
    "saveDialogue",
    db
      .prepare(
        `INSERT INTO dialogue_state (chat_id, state_json, updated_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(chat_id) DO UPDATE SET
           state_json = excluded.state_json,
           updated_at = excluded.updated_at,
           expires_at = excluded.expires_at`,
      )
      .bind(chatId, JSON.stringify(state), state.updatedAt, new Date(Date.now() + 24 * 3_600_000).toISOString())
      .run(),
  );
}

/** Mark the chat's unanswered proactive sends as replied (reply continuity). */
async function markProactiveReplied(db: D1Database, chatId: number): Promise<void> {
  try {
    await db
      .prepare(
        `UPDATE proactive_log SET replied_at = ?
         WHERE chat_id = ? AND replied_at IS NULL
           AND sent_at >= ?`,
      )
      .bind(new Date().toISOString(), chatId, new Date(Date.now() - 4 * 3_600_000).toISOString())
      .run();
  } catch (e) {
    console.log("proactive reply mark failed", e);
  }
}

async function recordProactiveSend(db: D1Database, chatId: number, category: string, trigger: string): Promise<void> {
  await db
    .prepare("INSERT INTO proactive_log (chat_id, category, trigger, sent_at) VALUES (?, ?, ?, ?)")
    .bind(chatId, category, trigger.slice(0, 400), new Date().toISOString())
    .run();
}

async function loadProactiveSendRecords(db: D1Database, chatId: number): Promise<SendRecord[]> {
  const rows = await db
    .prepare("SELECT category, trigger, sent_at FROM proactive_log WHERE chat_id = ? AND sent_at >= ?")
    .bind(chatId, new Date(Date.now() - 7 * 86_400_000).toISOString())
    .all<{ category: string; trigger: string; sent_at: string }>()
    .catch(() => null);
  return (rows?.results ?? []).map((r) => ({ category: r.category, trigger: r.trigger, sentAt: r.sent_at }));
}

/** Phase 5 metrics: one counter row per UTC day, no queries beyond the upsert. */
async function bumpCounter(db: D1Database, name: string, by = 1): Promise<void> {
  await dbTimeout(
    "bumpCounter",
    db
      .prepare(
        "INSERT INTO counters (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = value + ?",
      )
      .bind(name, by, by)
      .run(),
  );
}

// ---------- LLM ----------

interface ToolCall { id: string; function: { name: string; arguments: string } }
interface ChatResp {
  choices: { message: { content?: string; tool_calls?: ToolCall[] } }[];
  error?: { message: string };
  usage?: { total_tokens?: number };
}

const LLM_DAILY_DEFAULT = 45; // OpenRouter free tier: 50 req/day — leave headroom

function llmDailyLimit(env: Env): number {
  const n = Number(env.LLM_DAILY_LIMIT);
  return Number.isFinite(n) && n > 0 ? n : LLM_DAILY_DEFAULT;
}

async function callLLM(
  env: Env,
  messages: unknown[],
  tools?: unknown[],
  maxTokens = CHAT_MAX_TOKENS,
  /** Chat turns only: absolute ms epoch by which this call must finish, so
   *  the reply is sent before Cloudflare cancels the waitUntil turn. */
  deadlineAt?: number,
): Promise<ChatResp> {
  // Try primary then fallback explicitly. OpenRouter's models[] routing only
  // covers HTTP errors — a reasoning model returning content=null (HTTP 200)
  // never triggers it, so we retry on the fallback ourselves.
  const attempts = [env.MODEL_PRIMARY, env.MODEL_FALLBACK];
  let lastErr: unknown;
  // Hard daily ceiling (threat T10): voice multiplies LLM calls, so we stop
  // deterministically with a user-visible message instead of burning into
  // OpenRouter 429s. Day key is UTC — matches the quota reset at 00:00 UTC.
  // Every attempt counts as one request (each one is an HTTP call).
  const dayKey = `llm:${new Date().toISOString().slice(0, 10)}`;
  const limit = llmDailyLimit(env);
  for (const model of attempts) {
    let budget = maxTokens;
    let budgetRetried = false;
    for (;;) {
      // Turn deadline: never start work that cannot finish (checked before
      // the counter bump and before every retry/next-model attempt).
      if (deadlineAt !== undefined && Date.now() >= deadlineAt - 500) throw new Error("TURN_DEADLINE");
      const used = await dbTimeout(
        "llmCounter",
        env.DB
          .prepare(
            "INSERT INTO counters (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1 RETURNING value",
          )
          .bind(dayKey)
          .first<{ value: number }>(),
      );
      if ((used?.value ?? 1) > limit) throw new Error("LLM_DAILY_LIMIT");
      const body = {
        model,
        messages,
        ...(tools ? { tools } : {}),
        max_tokens: budget,
      };
      // ORBIT 5.1 health fix: free-model endpoints occasionally hang for
      // minutes. Without a timeout the waitUntil turn never settles, the
      // isolate is terminated and the user sees NO reply at all (2026-12-15
      // incident: 3 turns lost this way). A hung call now becomes a caught
      // error with a visible reply instead of silence. ORBIT 6.0 hotfix:
      // for chat turns the fetch aborts at the TURN deadline too — the old
      // fixed 60s outlived the ~30s waitUntil cap, so Cloudflare killed the
      // event first (2026-12-28 incident). The abort below is translated to
      // TURN_DEADLINE so the caller can still reply.
      const fetchTimeout = deadlineAt !== undefined ? Math.min(60_000, Math.max(1, deadlineAt - Date.now())) : 60_000;
      let res: Response;
      try {
        res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(fetchTimeout),
        });
      } catch (e) {
        if (deadlineAt !== undefined && Date.now() >= deadlineAt - 500) throw new Error("TURN_DEADLINE");
        throw e;
      }
      if (res.status === 429) throw new Error("QUOTA");
      if (!res.ok) {
        lastErr = new Error(`openrouter ${res.status} for ${model}: ${await res.text()}`);
        break;
      }
      const data = (await res.json()) as ChatResp;
      const msg = data.choices?.[0]?.message;
      if (data.choices?.length && !msg?.content && !msg?.tool_calls) {
        const finish = (data.choices[0] as { finish_reason?: string }).finish_reason;
        // ORBIT 6.0: reasoning models sometimes burn the whole budget before
        // emitting visible content (finish_reason=length, content="") — this
        // silently killed the discovery cron on 8 of 9 days in Dec 2026.
        // One doubling retry per model, then fall through to the fallback.
        // Hotfix: only when the turn deadline can absorb the retry.
        const next = nextTokenBudget(finish, budget, budgetRetried);
        if (next !== null && (deadlineAt === undefined || Date.now() + 8_000 < deadlineAt)) {
          budgetRetried = true;
          budget = next;
          continue;
        }
        lastErr = new Error(`empty content from ${model} (finish_reason=${finish})`);
        break;
      }
      // ORBIT 5.1 Phase 5 metric: cumulative tokens per UTC day (report only).
      const tokens = data.usage?.total_tokens;
      if (tokens) await bumpCounter(env.DB, `tokens:${new Date().toISOString().slice(0, 10)}`, Math.round(tokens));
      return data;
    }
  }
  throw lastErr;
}

function toolResult(id: string, name: string, output: string) {
  console.log(`tool ${name} -> ${output.slice(0, 400)}`);
  return { role: "tool", tool_call_id: id, name, content: output };
}

// ---------- Personality (ORBIT 5.0 Phase 1) ----------
//
// Config lives in meta key "personality" (JSON) — runtime-editable via
// /personality or the set_personality tool, never a code change. One read
// also picks up estop, so tone classification costs a single query.

interface PersonaContextRow {
  config: PersonalityConfig;
  estop: boolean;
}

async function loadPersonaContext(env: Env): Promise<PersonaContextRow> {
  const rows = await env.DB
    .prepare("SELECT key, value FROM meta WHERE key IN ('personality', 'estop')")
    .all<{ key: string; value: string }>()
    .catch(() => null);
  let config = DEFAULT_PERSONALITY;
  let estop = false;
  for (const r of rows?.results ?? []) {
    if (r.key === "personality") {
      try {
        config = normalizeStoredPersonality(JSON.parse(r.value));
      } catch {
        config = DEFAULT_PERSONALITY; // corrupt row never blocks replies
      }
    } else if (r.key === "estop") {
      try {
        estop = !!(JSON.parse(r.value) as { active?: boolean }).active;
      } catch {
        estop = false;
      }
    }
  }
  return { config, estop };
}

async function savePersonality(env: Env, config: PersonalityConfig): Promise<void> {
  const json = JSON.stringify(config);
  await env.DB
    .prepare("INSERT INTO meta (key, value) VALUES ('personality', ?) ON CONFLICT(key) DO UPDATE SET value = ?")
    .bind(json, json)
    .run();
}

/**
 * Append the persona block to any LLM message array (briefings, discovery,
 * weekly review — chat already carries it). Cron surfaces are "focused":
 * substance first, humour capped. Returns the input array untouched if the
 * config row cannot be read — tone must never break a scheduled job.
 */
async function withPersona(env: Env, messages: unknown[], ctx: "focused" | "casual" = "focused"): Promise<unknown[]> {
  try {
    const { config, estop } = await loadPersonaContext(env);
    const toneCtx = estop ? "emergency" : ctx;
    return [...messages, { role: "system", content: buildPersonaBlock(config, toneCtx, todayIST()) }];
  } catch {
    return messages;
  }
}

/**
 * Deterministic /personality handler: show, patch, or reset. No model in
 * the way — tone edits must work on the day the quota has run out.
 */async function handlePersonalityCommand(env: Env, chatId: number, userId: number, arg: string): Promise<void> {
  const { config, estop } = await loadPersonaContext(env);
  const ctx = classifyContext({ text: "", estop });
  const patchRaw = arg.trim();

  if (!patchRaw) {
    await sendText(
      env,
      chatId,
      `${describePersonality(config, ctx)}\n\nSet: /personality humour=low verbosity=concise\n` +
        "Fields: humour (off|low|medium|high), verbosity (concise|normal|detailed), " +
        "formality (casual|neutral|formal), emoji (off|sparse|normal), sarcasm (off|light|regular).\n" +
        "/personality reset restores defaults.",
    );
    return;
  }

  if (patchRaw.toLowerCase() === "reset") {
    await savePersonality(env, DEFAULT_PERSONALITY);
    await audit(env, `telegram:${userId}`, "personality_reset");
    await sendText(env, chatId, `Personality reset to defaults.\n\n${describePersonality(DEFAULT_PERSONALITY, ctx)}`);
    return;
  }

  const parsed = parsePersonalityPatch(patchRaw);
  if (!parsed.ok) {
    await sendText(env, chatId, `Couldn't set that: ${parsed.error}`);
    return;
  }
  const next = applyPersonalityPatch(config, parsed.patch);
  await savePersonality(env, next);
  await audit(env, `telegram:${userId}`, "personality_updated", undefined, undefined, JSON.stringify(parsed.patch));
  await sendText(env, chatId, `Updated.\n\n${describePersonality(next, ctx)}`);
}

/** set_personality tool: model-mediated edits ("be less funny") with the same validation. */
async function setPersonality(env: Env, args: Record<string, unknown>, source: string): Promise<string> {
  const patch: PersonalityPatch = {};
  for (const key of ["humour", "verbosity", "formality", "emoji", "sarcasm"] as const) {
    if (typeof args[key] === "string") (patch as Record<string, string>)[key] = args[key] as string;
  }
  const raw = Object.entries(patch)
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");
  const parsed = parsePersonalityPatch(raw);
  if (!parsed.ok) return `error: ${parsed.error}`;
  const { config } = await loadPersonaContext(env);
  const next = applyPersonalityPatch(config, parsed.patch);
  await savePersonality(env, next);
  await audit(env, source, "personality_updated", undefined, undefined, JSON.stringify(parsed.patch));
  return `personality updated: ${Object.entries(next)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ")}`;
}

// ---------- Proactive controls (ORBIT 5.1 Phase 4) ----------
//
// Config lives in meta key "proactive" (JSON), same pattern as
// personality: runtime-editable, never a code change. /proactive toggles
// ONLY casual check-ins — operational, discovery and project messages are
// never silenced by it. /quiet pauses casual sends for a period.

async function loadProactiveConfig(env: Env): Promise<ProactiveConfig> {
  const row = await env.DB
    .prepare("SELECT value FROM meta WHERE key = 'proactive'")
    .first<{ value: string }>()
    .catch(() => null);
  if (!row) return normalizeProactiveConfig(null);
  try {
    return normalizeProactiveConfig(JSON.parse(row.value));
  } catch {
    return normalizeProactiveConfig(null);
  }
}

async function saveProactiveConfig(env: Env, cfg: ProactiveConfig): Promise<void> {
  await env.DB
    .prepare(
      "INSERT INTO meta (key, value) VALUES ('proactive', ?) ON CONFLICT(key) DO UPDATE SET value = ?",
    )
    .bind(JSON.stringify(cfg), JSON.stringify(cfg))
    .run();
}

async function handleProactiveCommand(env: Env, chatId: number, userId: number, arg: string): Promise<void> {
  const cfg = await loadProactiveConfig(env);
  const cmd = parseProactiveCommand(arg);
  if (cmd.kind === "help") {
    await sendText(env, chatId, "Usage: /proactive [on | off | <N>] — N = max casual check-ins per week (0-14).");
    return;
  }
  if (cmd.kind === "status") {
    await sendText(env, chatId, describeProactive(cfg, new Date()));
    return;
  }
  const next: ProactiveConfig =
    cmd.kind === "enable"
      ? { ...cfg, enabled: true }
      : cmd.kind === "disable"
        ? { ...cfg, enabled: false }
        : { ...cfg, casualPerWeek: cmd.n };
  await saveProactiveConfig(env, next);
  await audit(env, `telegram:${userId}`, "proactive_updated", undefined, undefined, JSON.stringify({ arg: arg.trim() }));
  await sendText(env, chatId, describeProactive(next, new Date()));
}

async function handleQuietCommand(env: Env, chatId: number, userId: number, arg: string): Promise<void> {
  const cfg = await loadProactiveConfig(env);
  const cmd = parseQuietCommand(arg, new Date(), parseWhen);
  if (cmd.kind === "help") {
    await sendText(env, chatId, "Usage: /quiet [off | <N>h | until <time>] — pauses casual check-ins only.");
    return;
  }
  if (cmd.kind === "status") {
    await sendText(env, chatId, describeProactive(cfg, new Date()));
    return;
  }
  const next: ProactiveConfig = { ...cfg, quietUntil: cmd.kind === "off" ? null : cmd.untilIso };
  await saveProactiveConfig(env, next);
  await audit(env, `telegram:${userId}`, "quiet_updated", undefined, undefined, JSON.stringify({ arg: arg.trim() }));
  await sendText(env, chatId, describeProactive(next, new Date()));
}


// ---------- Reminders store + delivery (ORBIT 5.0 Phase 2) ----------
//
// Exactly-once contract: the sweep classifies candidates with pure logic
// (reminders.ts), but only the atomic SQL claim (pending -> delivering,
// WHERE status = 'pending') may send — duplicate scheduler runs therefore
// cannot double-send. 'delivering' becomes 'delivered' only AFTER Telegram
// accepts the message; failures return the row to pending (retry on a later
// tick) or failed at the attempt cap. Recurring rows advance past the sent
// occurrence back to pending; one-time rows wait in delivered for
// Done/Snooze/Reschedule. All button actions are protocol tokens handled
// here without a model in the way.

async function getReminder(db: D1Database, id: string): Promise<ReminderRow | null> {
  return (await db.prepare("SELECT * FROM reminders WHERE id = ?").bind(id).first<ReminderRow>()) ?? null;
}

async function listReminderRows(db: D1Database, chatId: number): Promise<ReminderRow[]> {
  const rows = await db
    .prepare("SELECT * FROM reminders WHERE chat_id = ? AND status != 'cancelled' ORDER BY due_at DESC LIMIT 40")
    .bind(chatId)
    .all<ReminderRow>();
  const rank: Record<string, number> = { pending: 0, delivering: 0, delivered: 1, failed: 2, completed: 3 };
  return (rows.results ?? []).sort(
    (a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || a.due_at.localeCompare(b.due_at),
  );
}

/**
 * Pending reminders due on `day` (IST) for one chat — feeds the day-shaped
 * views (briefing, /schedule, /status, /today) via formatUpcomingReminders.
 * `due_at` is UTC ISO; the IST day window is computed here so callers just
 * pass the same `todayIST()` string they already use.
 */
async function upcomingReminderRows(db: D1Database, chatId: number, day: string): Promise<ReminderRow[]> {
  const startMs = Date.parse(`${day}T00:00:00+05:30`);
  const endMs = startMs + 24 * 3_600_000;
  const rows = await db
    .prepare(
      "SELECT * FROM reminders WHERE chat_id = ? AND status IN ('pending','delivering') AND due_at >= ? AND due_at < ? ORDER BY due_at ASC LIMIT 10",
    )
    .bind(chatId, new Date(startMs).toISOString(), new Date(endMs).toISOString())
    .all<ReminderRow>();
  return rows.results ?? [];
}

/**
 * Insert with idempotency: same chat + title + due time = same reminder
 * (a webhook redelivery or a repeated voice transcript must not create a
 * second row). Returns the existing id when the key already exists.
 */
async function createReminder(
  env: Env,
  input: {
    chatId: number;
    userId: number;
    source: string;
    title: string;
    dueAt: string;
    kind: ReminderKind;
    recurrence: string | null;
  },
): Promise<{ id: string; duplicate: boolean }> {
  const id = await nextId(env.DB, "rem");
  const now = new Date().toISOString();
  const key = idempotencyKey(input.chatId, input.title, input.dueAt);
  const res = await env.DB
    .prepare(
      `INSERT INTO reminders (id, kind, title, due_at, tz, recurrence, status, chat_id, user_id, source, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'Asia/Kolkata', ?, 'pending', ?, ?, ?, ?, ?, ?)
       ON CONFLICT(idempotency_key) DO NOTHING`,
    )
    .bind(
      id,
      input.kind,
      input.title,
      input.dueAt,
      input.recurrence,
      input.chatId,
      input.userId,
      input.source,
      key,
      now,
      now,
    )
    .run();
  if (res.meta.changes === 0) {
    const existing = await env.DB
      .prepare("SELECT id FROM reminders WHERE idempotency_key = ?")
      .bind(key)
      .first<{ id: string }>();
    return { id: existing?.id ?? id, duplicate: true };
  }
  return { id, duplicate: false };
}

/**
 * Guarded status write: the WHERE status IN (...) clause is the real safety
 * net (concurrent sweeps, stale buttons) — the row only moves if it is in
 * one of the expected states. Returns whether the row actually changed.
 */
async function guardUpdate(
  db: D1Database,
  id: string,
  fromStatuses: ReminderStatus[],
  assignments: string,
  binds: unknown[],
): Promise<boolean> {
  const placeholders = fromStatuses.map(() => "?").join(",");
  const res = await db
    .prepare(`UPDATE reminders SET ${assignments}, updated_at = ? WHERE id = ? AND status IN (${placeholders})`)
    .bind(...binds, new Date().toISOString(), id, ...fromStatuses)
    .run();
  return res.meta.changes > 0;
}

/** delivering -> delivered, only called after sendText resolved. */
async function markDelivered(db: D1Database, id: string): Promise<void> {
  const now = new Date().toISOString();
  await guardUpdate(db, id, ["delivering"], "status = 'delivered', delivered_at = ?, last_error = null", [now]);
}

/** delivering -> pending (retry) or failed (attempt cap reached). */
async function markDeliveryFailure(db: D1Database, id: string, attemptNo: number, error: string): Promise<void> {
  const now = new Date().toISOString();
  if (attemptNo >= MAX_DELIVERY_ATTEMPTS) {
    await guardUpdate(db, id, ["delivering"], "status = 'failed', last_error = ?", [error.slice(0, 300)]);
  } else {
    await guardUpdate(db, id, ["delivering"], "status = 'pending', last_error = ?", [error.slice(0, 300)]);
  }
}

/** delivering -> pending with the next occurrence (recurring, post-send). */
async function advanceRecurring(db: D1Database, id: string, nextDueIso: string, firedAtIso: string): Promise<void> {
  await guardUpdate(
    db,
    id,
    ["delivering"],
    "status = 'pending', due_at = ?, delivered_at = ?, last_error = null",
    [nextDueIso, firedAtIso],
  );
}

// ---------- Reschedule prompt (button flow) ----------

interface ReschedulePromptRow {
  id: string;
  set_at: string;
}

function rescheduleKey(chatId: number): string {
  return `reschedule_prompt:${chatId}`;
}

async function setReschedulePrompt(env: Env, chatId: number, reminderId: string): Promise<void> {
  const json = JSON.stringify({ id: reminderId, set_at: new Date().toISOString() });
  await env.DB
    .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = ?")
    .bind(rescheduleKey(chatId), json, json)
    .run();
}

/** Returns a live prompt (<= TTL) and clears stale ones as a side effect. */
async function getReschedulePrompt(env: Env, chatId: number): Promise<ReschedulePromptRow | null> {
  const row = await env.DB
    .prepare("SELECT value FROM meta WHERE key = ?")
    .bind(rescheduleKey(chatId))
    .first<{ value: string }>();
  if (!row) return null;
  const prompt = parseReschedulePrompt(row.value);
  if (!prompt) {
    await clearReschedulePrompt(env, chatId);
    return null;
  }
  if (Date.now() - Date.parse(prompt.set_at) > RESCHEDULE_PROMPT_TTL_MS) {
    await clearReschedulePrompt(env, chatId);
    return null;
  }
  return prompt;
}

async function clearReschedulePrompt(env: Env, chatId: number): Promise<void> {
  await env.DB.prepare("DELETE FROM meta WHERE key = ?").bind(rescheduleKey(chatId)).run();
}

// ---------- Reminder commands (deterministic, no model) ----------

async function handleRemindCommand(env: Env, chatId: number, userId: number, arg: string): Promise<void> {
  const now = new Date();
  const nowMs = now.getTime();
  const parsed = parseRemindInput(arg, now);

  if (!parsed.ok) {
    await sendText(env, chatId, "clarify" in parsed ? parsed.clarify : parsed.error);
    return;
  }

  let dueAt: string;
  let kind: ReminderKind;
  let recurrence: string | null = null;
  if (parsed.kind === "recurring") {
    kind = "recurring";
    recurrence = parsed.recurrence;
    dueAt = new Date(nextOccurrenceWithTime(parsed.recurrence, parsed.time, nowMs)).toISOString();
  } else {
    const w = parseWhen(parsed.when, now);
    if (!w.ok) {
      // splitWhenTitle already parsed this once — defensive only.
      await sendText(env, chatId, "clarify" in w ? w.clarify : w.error);
      return;
    }
    kind = "once";
    dueAt = w.dueAt;
  }

  const { id, duplicate } = await createReminder(env, {
    chatId,
    userId,
    source: `telegram:${userId}`,
    title: parsed.title,
    dueAt,
    kind,
    recurrence,
  });

  if (duplicate) {
    await sendText(
      env,
      chatId,
      `You already have that reminder:\n\n${confirmCreated(id, parsed.title, dueAt, nowMs, kind, recurrence)}`,
    );
    return;
  }
  await audit(env, `telegram:${userId}`, "reminder_created", id, undefined, JSON.stringify({ kind, dueAt }));
  await sendText(env, chatId, confirmCreated(id, parsed.title, dueAt, nowMs, kind, recurrence));
}

async function handleCancelReminderCommand(env: Env, chatId: number, userId: number, arg: string): Promise<void> {
  const id = arg.trim();
  if (!/^orbit-rem-\d+$/.test(id)) {
    await sendText(env, chatId, "Usage: /cancelreminder orbit-rem-0001 (ids are in /reminders).");
    return;
  }
  const row = await getReminder(env.DB, id);
  if (!row || row.chat_id !== chatId) {
    await sendText(env, chatId, `No reminder ${id}.`);
    return;
  }
  if (row.status === "cancelled" || row.status === "completed") {
    await sendText(env, chatId, `${id} is already ${row.status}.`);
    return;
  }
  const ok = await guardUpdate(env.DB, id, ["pending", "delivering", "delivered", "failed"], "status = 'cancelled'", []);
  if (!ok) {
    await sendText(env, chatId, `${id} is ${row.status} — nothing to cancel.`);
    return;
  }
  await audit(env, `telegram:${userId}`, "reminder_cancelled", id);
  await sendText(env, chatId, `Cancelled: ${row.title} (${id}).`);
}

// ---------- Reminder model tools (NL create/manage, same validation) ----------

interface ToolCtx {
  chatId: number;
  userId: number;
  source: string;
}

/** create_reminder: one-time or recurring from natural language. */
async function createReminderTool(env: Env, args: Record<string, unknown>, ctx: ToolCtx): Promise<string> {
  const title = String(args.title ?? "").trim().slice(0, 200);
  const when = String(args.when ?? "").trim();
  if (!title) return "error: title is required (what to remind about)";
  if (!when) {
    // ORBIT 5.1: a missing time is a clarify, not an error — the caller
    // records the pending question so the user's next message ("tomorrow
    // at seven") resolves deterministically instead of re-deriving context.
    // The `| title:` suffix is machine-readable for parseClarifyQuestion;
    // the model relays only the question itself.
    return `clarify: When should it fire? (e.g. "in 45 minutes", "tomorrow 9am", "every day at 9am") — ask the user; do not guess the time. | title: ${title}`;
  }
  const now = new Date();
  const nowMs = now.getTime();

  const rec = parseRecurrence(when, now);
  if (rec.kind === "clarify") return `clarify: ${rec.question} — ask the user; do not guess the time. | title: ${title}`;
  if (rec.kind === "error") return `error: ${rec.error}`;
  if (rec.kind === "recurring") {
    const dueAt = new Date(nextOccurrenceWithTime(rec.value.recurrence, rec.value.time, nowMs)).toISOString();
    const { id, duplicate } = await createReminder(env, {
      ...ctx,
      chatId: ctx.chatId,
      title,
      dueAt,
      kind: "recurring",
      recurrence: rec.value.recurrence,
    });
    if (duplicate) return `already exists: ${id} — tell the user, do not create a duplicate.`;
    await audit(env, ctx.source, "reminder_created", id, undefined, JSON.stringify({ kind: "recurring", dueAt }));
    return confirmCreated(id, title, dueAt, nowMs, "recurring", rec.value.recurrence);
  }

  const w = parseWhen(when, now);
  if (!w.ok) {
    return "clarify" in w
      ? `clarify: ${w.clarify} — ask the user; do not guess the time. | title: ${title}`
      : `error: ${w.error}`;
  }
  const { id, duplicate } = await createReminder(env, {
    ...ctx,
    chatId: ctx.chatId,
    title,
    dueAt: w.dueAt,
    kind: "once",
    recurrence: null,
  });
  if (duplicate) return `already exists: ${id} — tell the user, do not create a duplicate.`;
  await audit(env, ctx.source, "reminder_created", id, undefined, JSON.stringify({ kind: "once", dueAt: w.dueAt }));
  return confirmCreated(id, title, w.dueAt, nowMs, "once");
}

async function listRemindersTool(env: Env, chatId: number): Promise<string> {
  return formatRemindersList(await listReminderRows(env.DB, chatId), Date.now());
}

/** update_reminder: cancel | complete | snooze | reschedule — deterministic. */
async function updateReminderTool(env: Env, args: Record<string, unknown>, ctx: ToolCtx): Promise<string> {
  const id = String(args.id ?? "").trim();
  const action = String(args.action ?? "").trim().toLowerCase();
  if (!/^orbit-rem-\d+$/.test(id)) return "error: id must be an orbit-rem-… id (call list_reminders first)";
  const row = await getReminder(env.DB, id);
  if (!row || row.chat_id !== ctx.chatId) return `error: no reminder ${id} — call list_reminders for valid ids`;
  const nowMs = Date.now();

  if (action === "cancel") {
    const ok = await guardUpdate(
      env.DB,
      id,
      ["pending", "delivering", "delivered", "failed"],
      "status = 'cancelled'",
      [],
    );
    if (!ok) return `${id} is ${row.status} — nothing to cancel.`;
    await audit(env, ctx.source, "reminder_cancelled", id);
    return `cancelled: ${row.title} (${id})`;
  }

  if (action === "complete") {
    if (row.kind === "recurring") {
      return "recurring reminder: Done only acknowledges the current occurrence; the series continues. Use action=cancel to stop it.";
    }
    const ok = await guardUpdate(env.DB, id, ["delivered"], "status = 'completed', completed_at = ?", [
      new Date(nowMs).toISOString(),
    ]);
    if (!ok) {
      return `${id} is ${row.status} — only a delivered reminder can be completed (it has not fired yet or was already handled).`;
    }
    await audit(env, ctx.source, "reminder_completed", id);
    return `completed: ${row.title} (${id})`;
  }

  if (action === "snooze") {
    const minutes = Math.min(1440, Math.max(1, Number(args.minutes ?? 15) || 15));
    const dueAt = new Date(nowMs + minutes * 60_000).toISOString();
    const ok = await guardUpdate(
      env.DB,
      id,
      ["delivered", "pending", "failed"],
      "status = 'pending', due_at = ?, snooze_count = snooze_count + 1",
      [dueAt],
    );
    if (!ok) return `${id} is ${row.status} — cannot snooze right now.`;
    await audit(env, ctx.source, "reminder_snoozed", id, undefined, `${minutes}m`);
    return `snoozed: ${row.title} → ${formatDue(dueAt)} (${id})`;
  }

  if (action === "reschedule") {
    const when = String(args.when ?? "").trim();
    if (!when) return "error: when is required for reschedule (natural language, e.g. \"tomorrow 9am\")";
    const w = parseWhen(when, new Date());
    if (!w.ok) {
      return "clarify" in w ? `clarify: ${w.clarify} — ask the user; do not guess.` : `error: ${w.error}`;
    }
    const ok = await guardUpdate(env.DB, id, ["delivered", "pending", "failed"], "status = 'pending', due_at = ?", [
      w.dueAt,
    ]);
    if (!ok) return `${id} is ${row.status} — cannot reschedule right now.`;
    await audit(env, ctx.source, "reminder_rescheduled", id, undefined, w.dueAt);
    return `rescheduled: ${row.title} → ${formatDue(w.dueAt)} (${id})`;
  }

  return `error: action must be one of cancel | complete | snooze | reschedule (got "${action}")`;
}

// ---------- The sweep (cron */15, piggybacks on the existing slot) ----------

/**
 * Fire every due reminder exactly once. Returns a one-line summary for the
 * cron log. Duplicate/overlapping sweeps are safe: claims are atomic and
 * classifyDue skips live in-flight claims.
 */
async function handleReminderSweep(env: Env): Promise<string> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  let sent = 0;
  let advanced = 0;
  let expired = 0;
  let failed = 0;
  try {
    const rows = await env.DB
      .prepare(
        `SELECT id, kind, title, due_at, recurrence, status, chat_id, delivery_attempts, updated_at
         FROM reminders
         WHERE (status = 'pending' AND due_at <= ?) OR status = 'delivering'`,
      )
      .bind(nowIso)
      .all<{
        id: string;
        kind: ReminderKind;
        title: string;
        due_at: string;
        recurrence: string | null;
        status: ReminderStatus;
        chat_id: number;
        delivery_attempts: number;
        updated_at: string;
      }>();

    for (const row of rows.results ?? []) {
      const action = classifyDue(
        {
          id: row.id,
          kind: row.kind,
          status: row.status,
          due_at: row.due_at,
          delivery_attempts: row.delivery_attempts,
          updated_at: row.updated_at,
        },
        nowMs,
      );

      if (action.action === "skip") continue;

      if (action.action === "expire_missed") {
        const ok = await guardUpdate(env.DB, row.id, ["pending"], "status = 'failed', last_error = ?", [
          "missed: not sent, expired after the 6h grace window",
        ]);
        if (ok) expired++;
        continue;
      }

      if (action.action === "advance_silent") {
        if (!row.recurrence) {
          const ok = await guardUpdate(env.DB, row.id, ["pending"], "status = 'failed', last_error = ?", [
            "recurring row lost its recurrence — expired",
          ]);
          if (ok) failed++;
          continue;
        }
        const next = nextOccurrenceWithTime(row.recurrence, recurrenceTimeOf(row.due_at), nowMs);
        const ok = await guardUpdate(env.DB, row.id, ["pending"], "due_at = ?", [new Date(next).toISOString()]);
        if (ok) advanced++;
        continue;
      }

      // claim | recover_interrupted -> atomic state move, then deliver.
      const recovering = action.action === "recover_interrupted";
      if (recovering && row.delivery_attempts + 1 > MAX_DELIVERY_ATTEMPTS) {
        const ok = await guardUpdate(env.DB, row.id, ["delivering"], "status = 'failed', last_error = ?", [
          "interrupted mid-delivery too many times",
        ]);
        if (ok) failed++;
        continue;
      }
      const claim = await env.DB
        .prepare(
          recovering
            ? `UPDATE reminders SET status = 'delivering', delivery_attempts = delivery_attempts + 1, updated_at = ?
               WHERE id = ? AND status = 'delivering' AND updated_at = ?`
            : `UPDATE reminders SET status = 'delivering', delivery_attempts = delivery_attempts + 1, updated_at = ?
               WHERE id = ? AND status = 'pending'`,
        )
        .bind(...(recovering ? [nowIso, row.id, row.updated_at] : [nowIso, row.id]))
        .run();
      if (claim.meta.changes === 0) continue; // lost the race — another sweep owns it

      const attemptNo = row.delivery_attempts + 1;
      const outcome = await deliverReminder(env, row, nowMs, attemptNo);
      if (outcome === "delivered") sent++;
      else if (outcome === "failed") failed++;
      // "retry" lands back in pending with last_error set — counted next tick.
    }
  } catch (e) {
    return `error: ${e instanceof Error ? e.message : String(e)}`;
  }
  return `${sent} sent, ${advanced} advanced, ${expired} expired, ${failed} failed`;
}

/**
 * Send one reminder alarm and commit state only after Telegram accepts it.
 * Recurring rows advance to the next occurrence; one-time rows wait in
 * delivered for Done/Snooze/Reschedule.
 */
async function deliverReminder(
  env: Env,
  row: { id: string; kind: ReminderKind; title: string; due_at: string; recurrence: string | null; chat_id: number },
  nowMs: number,
  attemptNo: number,
): Promise<"delivered" | "retry" | "failed"> {
  try {
    await sendText(
      env,
      row.chat_id,
      reminderMessage(
        { id: row.id, title: row.title, due_at: row.due_at, kind: row.kind, recurrence: row.recurrence },
        nowMs,
      ),
      reminderButtons(row.id, row.kind),
    );
    // Telegram confirmed — now (and only now) the state moves forward.
    if (row.kind === "recurring" && row.recurrence) {
      const next = nextOccurrenceWithTime(row.recurrence, recurrenceTimeOf(row.due_at), nowMs);
      await advanceRecurring(env.DB, row.id, new Date(next).toISOString(), new Date(nowMs).toISOString());
    } else {
      await markDelivered(env.DB, row.id);
    }
    return "delivered";
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`reminder ${row.id} delivery failed (attempt ${attemptNo}):`, msg);
    await markDeliveryFailure(env.DB, row.id, attemptNo, msg);
    return attemptNo >= MAX_DELIVERY_ATTEMPTS ? "failed" : "retry";
  }
}

// ---------- Reminder callbacks (buttons: protocol tokens, no model) ----------

async function handleReminderCallback(
  env: Env,
  cb: { id: string; data?: string; message?: { chat?: { id?: number } } },
): Promise<void> {
  const parsed = parseRemButton(cb.data ?? "");
  if (!parsed) {
    await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
    return;
  }
  const { id, action } = parsed;
  const row = await getReminder(env.DB, id);
  if (!row) {
    await tg(env, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: "That reminder no longer exists.",
      show_alert: true,
    });
    return;
  }
  const nowMs = Date.now();
  const ack = (text = "", alert = false) =>
    tg(env, "answerCallbackQuery", { callback_query_id: cb.id, text, ...(alert ? { show_alert: true } : {}) });

  if (action === "done") {
    if (row.kind === "recurring") {
      await ack("Acknowledged — the next occurrence is still scheduled.");
      return;
    }
    const ok = await guardUpdate(env.DB, id, ["delivered"], "status = 'completed', completed_at = ?", [
      new Date(nowMs).toISOString(),
    ]);
    if (ok) {
      await audit(env, `telegram:${row.user_id}`, "reminder_completed", id);
      await ack("Done.");
    } else if (row.status === "pending") {
      await ack(`Not due yet — scheduled for ${formatDue(row.due_at)}.`);
    } else {
      await ack(`Already ${row.status}.`);
    }
    return;
  }

  if (action === "stop") {
    if (row.kind !== "recurring") {
      await ack("Not a recurring reminder — use Done or Reschedule.");
      return;
    }
    const ok = await guardUpdate(env.DB, id, ["pending", "delivering", "delivered"], "status = 'cancelled'", []);
    if (ok) {
      await audit(env, `telegram:${row.user_id}`, "reminder_stopped", id);
      await ack("Stopped — no more occurrences.");
    } else {
      await ack(`Already ${row.status}.`);
    }
    return;
  }

  if (action === "s5" || action === "s15" || action === "s30") {
    const minutes = action === "s5" ? 5 : action === "s15" ? 15 : 30;
    const dueAt = new Date(nowMs + minutes * 60_000).toISOString();
    const ok = await guardUpdate(
      env.DB,
      id,
      ["delivered", "pending", "failed"],
      "status = 'pending', due_at = ?, snooze_count = snooze_count + 1",
      [dueAt],
    );
    if (ok) {
      await audit(env, `telegram:${row.user_id}`, "reminder_snoozed", id, undefined, `${minutes}m`);
      await ack(`Snoozed until ${formatDue(dueAt)}.`);
    } else {
      await ack(`Cannot snooze — reminder is ${row.status}.`, true);
    }
    return;
  }

  // action === "re" — capture the next message as the new due time.
  const chatId = cb.message?.chat?.id;
  if (!chatId) {
    await ack("Open this reminder in the chat to reschedule.", true);
    return;
  }
  await setReschedulePrompt(env, chatId, id);
  await ack();
  await sendText(
    env,
    chatId,
    `Rescheduling: ${row.title} (${id})\n\nSend the new time — e.g. "in 2 hours", "tomorrow 9am", "2026-12-25 17:30".\nSend /cancel to abort.`,
  );
}

// ---------- Main message handler ----------

async function handleMessage(env: Env, chatId: number, userId: number, text: string): Promise<void> {
  const source = `telegram:${userId}`;
  await env.DB
    .prepare("INSERT INTO meta (key, value) VALUES ('home_chat', ?) ON CONFLICT(key) DO UPDATE SET value = ?")
    .bind(String(chatId), String(chatId))
    .run();

  const trimmed = text.trim();

  // ORBIT 5.0 Phase 2: a live reschedule prompt (button flow) captures the
  // next non-command message as the new due time. Commands dismiss it; a
  // failed time parse keeps it so the user can retry; /cancel aborts; the
  // prompt self-expires after 10 minutes (TTL check in getReschedulePrompt).
  const remPrompt = await getReschedulePrompt(env, chatId);
  if (remPrompt) {
    if (trimmed === "/cancel") {
      await clearReschedulePrompt(env, chatId);
      await sendText(env, chatId, "Reschedule cancelled — the reminder keeps its current time.");
      return;
    }
    if (!trimmed.startsWith("/")) {
      const r = parseWhen(trimmed, new Date());
      if (r.ok) {
        const row = await getReminder(env.DB, remPrompt.id);
        const ok = row
          ? await guardUpdate(env.DB, remPrompt.id, ["delivered", "pending", "failed"], "status = 'pending', due_at = ?", [
              r.dueAt,
            ])
          : false;
        await clearReschedulePrompt(env, chatId);
        if (!ok || !row) {
          await sendText(env, chatId, "That reminder isn't reschedulable anymore (already completed or cancelled).");
          return;
        }
        await audit(env, `telegram:${userId}`, "reminder_rescheduled", row.id, undefined, r.dueAt);
        await sendText(
          env,
          chatId,
          `Rescheduled: ${row.title}\n${formatDue(r.dueAt)} (${formatRelative(r.dueAt, Date.now())})\n${row.id}`,
        );
        return;
      }
      await sendText(env, chatId, "clarify" in r ? `${r.clarify} (send /cancel to abort)` : `${r.error} (send /cancel to abort)`);
      return;
    }
    // Any other command dismisses the prompt and runs normally.
    await clearReschedulePrompt(env, chatId);
  }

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
    const plans = await env.DB
      .prepare("SELECT id, date, version, status, reason FROM plans ORDER BY date DESC, version DESC LIMIT 15")
      .all<{ id: string; date: string; version: number; status: string; reason: string | null }>();
    const planLines = (plans.results ?? [])
      .map((p) => `${p.date} v${p.version} [${p.status}] (${p.id})${p.reason ? ` — ${p.reason}` : ""}`)
      .join("\n");
    const md = `# ORBIT export (${todayIST()})\n\n## Records\n${fmtRows(rows)}\n\n## Plans\n${planLines || "(none yet)"}`;
    await sendText(env, chatId, md);
    return;
  }

  // ---------- Personality (ORBIT 5.0 Phase 1) — deterministic ----------

  if (trimmed === "/personality" || trimmed.startsWith("/personality ")) {
    await handlePersonalityCommand(env, chatId, userId, trimmed.slice("/personality".length));
    return;
  }

  // ---------- Proactive controls (ORBIT 5.1 Phase 4) — deterministic ----------

  if (trimmed === "/proactive" || trimmed.startsWith("/proactive ")) {
    await handleProactiveCommand(env, chatId, userId, trimmed.slice("/proactive".length));
    return;
  }

  if (trimmed === "/quiet" || trimmed.startsWith("/quiet ")) {
    await handleQuietCommand(env, chatId, userId, trimmed.slice("/quiet".length));
    return;
  }

  // ---------- Reminders (ORBIT 5.0 Phase 2) — deterministic ----------

  if (trimmed === "/reminders") {
    await sendText(env, chatId, formatRemindersList(await listReminderRows(env.DB, chatId), Date.now()));
    return;
  }

  if (trimmed === "/remind" || trimmed.startsWith("/remind ")) {
    await handleRemindCommand(env, chatId, userId, trimmed.slice("/remind".length));
    return;
  }

  if (trimmed === "/cancelreminder" || trimmed.startsWith("/cancelreminder ")) {
    await handleCancelReminderCommand(env, chatId, userId, trimmed.slice("/cancelreminder".length));
    return;
  }

  if (trimmed === "/interests" || trimmed.startsWith("/interests ")) {
    // ORBIT 6.0 Stage 1: profile view + explicit edits. Learning never
    // touches base_weight — only this command does (D3).
    const rest = trimmed.slice("/interests".length).trim();
    if (rest.startsWith("base ")) {
      const parts = rest.slice(5).trim().split(/\s+/);
      const cat = normalizeCategory(parts[0] ?? "");
      const w = parseWeight(parts[1] ?? "");
      if (!cat || w === null) {
        await sendText(
          env,
          chatId,
          "Usage: /interests base <category> <0–1>\ne.g. /interests base hardware 0.8\nCategories: ai-ml, software-engineering, entrepreneurship, hardware, creative-tech, education, general",
        );
        return;
      }
      const now = new Date().toISOString();
      await dbTimeout("interestsBase", setBaseWeight(env.DB, cat, w, now));
      await sendText(
        env,
        chatId,
        `${INTEREST_LABELS[cat]} base weight set to ${w.toFixed(2)}. Learned deltas untouched.`,
      );
      return;
    }
    if (rest === "reset") {
      const now = new Date().toISOString();
      const n = await dbTimeout("interestsReset", resetLearnedDeltas(env.DB, now));
      await sendText(
        env,
        chatId,
        n && n > 0
          ? `Learned deltas reset (${n} changed). Base weights unchanged.`
          : "Nothing to reset — no learned deltas yet.",
      );
      return;
    }
    if (rest) {
      await sendText(env, chatId, "Usage: /interests · /interests base <category> <0–1> · /interests reset");
      return;
    }
    const [profile, topicsRes, events] = await Promise.all([
      dbTimeout("interestsProfile", loadProfile(env.DB)),
      dbTimeout(
        "interestsTopics",
        env.DB
          .prepare("SELECT topic, count FROM interests ORDER BY count DESC, last_seen DESC LIMIT 8")
          .all<{ topic: string; count: number }>(),
      ),
      dbTimeout("interestsEvents", loadRecentEvents(env.DB, 5)),
    ]);
    await sendText(
      env,
      chatId,
      formatInterestProfile(profile ?? [], topicsRes?.results ?? [], events ?? []),
    );
    return;
  }

  if (trimmed === "/research" || trimmed.startsWith("/research ")) {
    const query = trimmed.slice("/research".length).trim();
    if (!query) {
      await sendText(
        env,
        chatId,
        "Usage: /research <topic> — searches HN, news, GitHub, Hugging Face and npm.\nYou can also pass a feed URL: /research https://blog.example.com/rss",
      );
      return;
    }
    try {
      await sendText(env, chatId, await runResearch(env, query.slice(0, 160)));
    } catch (e) {
      console.error("research error", e);
      await sendText(env, chatId, `Research failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return;
  }

  if (trimmed === "/radar" || trimmed.startsWith("/radar ")) {
    // ORBIT 6.0 Stage 3: open-source radar. No topic → most-tracked
    // interest topic (honest default from real data, not a guess).
    let topic = trimmed.slice("/radar".length).trim();
    if (!topic) {
      const top = await dbTimeout(
        "radarDefaultTopic",
        env.DB
          .prepare("SELECT topic FROM interests ORDER BY count DESC, last_seen DESC LIMIT 1")
          .first<{ topic: string }>(),
      );
      topic = top?.topic ?? "";
    }
    if (!topic) {
      await sendText(env, chatId, "Usage: /radar <topic> — open-source projects, releases and discussions for a topic.");
      return;
    }
    try {
      await sendText(env, chatId, await runRadar(env, topic.slice(0, 80)));
    } catch (e) {
      console.error("radar error", e);
      await sendText(env, chatId, `Radar failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return;
  }

  if (trimmed === "/profile" || trimmed.startsWith("/profile ")) {
    // ORBIT 6.0 Stage 4: the relevance profile (projects + hardware) that
    // the scorer reads. Seeded from spec; every edit is explicit.
    const rest = trimmed.slice("/profile".length).trim();
    const profile = await loadRelevanceProfile(env);
    const usage =
      "Usage: /profile\n/profile project <name> | <description>\n/profile project remove <name>\n/profile hw <line> · /profile hw remove <n>\n/profile reset";

    if (!rest) {
      await sendText(env, chatId, formatProfile(profile));
      return;
    }

    const save = async (next: Profile, msg: string): Promise<void> => {
      await saveRelevanceProfile(env, next);
      await sendText(env, chatId, msg);
    };

    if (rest === "reset") {
      await save(DEFAULT_PROFILE, "Profile reset to the default projects and hardware.");
      return;
    }

    if (rest.startsWith("project ")) {
      const args = rest.slice(8).trim();
      if (args.startsWith("remove ")) {
        const name = args.slice(7).trim();
        if (!name) {
          await sendText(env, chatId, usage);
          return;
        }
        const next = removeProject(profile, name);
        if (next.projects.length === profile.projects.length) {
          await sendText(env, chatId, `No project named "${name}".`);
          return;
        }
        await save(next, `Removed project "${name}".`);
        return;
      }
      const parts = args.split("|");
      const name = parts[0]?.trim() ?? "";
      const desc = parts[1]?.trim() ?? "";
      if (!name || !desc) {
        await sendText(env, chatId, "Usage: /profile project <name> | <description>");
        return;
      }
      await save(upsertProject(profile, name, desc), `Saved project "${name}".`);
      return;
    }

    if (rest.startsWith("hw ")) {
      const args = rest.slice(3).trim();
      if (args.startsWith("remove ")) {
        const n = Number(args.slice(7).trim());
        if (!Number.isInteger(n) || n < 1) {
          await sendText(env, chatId, "Usage: /profile hw remove <n> (number from /profile)");
          return;
        }
        const next = removeHardware(profile, n);
        if (next.hardware.length === profile.hardware.length) {
          await sendText(env, chatId, `No hardware line #${n}.`);
          return;
        }
        await save(next, "Hardware updated.");
        return;
      }
      if (!args) {
        await sendText(env, chatId, "Usage: /profile hw <line>, e.g. /profile hw 32GB RAM");
        return;
      }
      const next = addHardware(profile, args);
      if (next === profile) {
        await sendText(env, chatId, "That hardware line is already listed.");
        return;
      }
      await save(next, `Added hardware: ${args}`);
      return;
    }

    await sendText(env, chatId, usage);
    return;
  }

  if (trimmed === "/discoveries" || trimmed.startsWith("/discoveries ")) {
    // ORBIT 6.0 Stage 5: discovery memory list (management command — IDs
    // allowed here; conversational replies go through the tool without).
    const rest = trimmed.slice("/discoveries".length).trim();
    const period = normalizePeriod(rest);
    if (!period) {
      await sendText(env, chatId, "Usage: /discoveries [day|week|month|all]");
      return;
    }
    const rows = await dbTimeout(
      "discoveriesList",
      queryDiscoveries(env.DB, { period, limit: 10 }),
    );
    await sendText(env, chatId, formatDiscoveries(rows ?? [], { period, includeIds: true }));
    return;
  }

  if (trimmed === "/schedule") {
    await sendText(env, chatId, await scheduleOverview(env));
    return;
  }

  if (trimmed === "/plan") {
    await sendText(env, chatId, await planViewFor(env, todayIST()));
    return;
  }

  if (trimmed === "/mission") {
    const { text, markup } = await missionViewFor(env);
    await sendText(env, chatId, text, markup);
    return;
  }

  if (trimmed === "/stats") {
    await sendText(env, chatId, await statsView(env));
    return;
  }

  // ---------- Mission Control commands (Phases 2-5) — all deterministic ----------

  if (trimmed === "/focus" || trimmed === "/status" || trimmed === "/today" || trimmed === "/week" || trimmed === "/projects") {
    const view = await missionControlView(env, trimmed.slice(1), chatId);
    const markup =
      trimmed === "/status" || trimmed === "/today"
        ? { inline_keyboard: [[{ text: "↻ Refresh", callback_data: `refresh:${trimmed.slice(1)}` }]] }
        : undefined;
    await sendText(env, chatId, view, markup);
    return;
  }

  if (trimmed === "/memory") {
    await sendText(env, chatId, await memoryOverview(env));
    return;
  }

  if (trimmed === "/review") {
    await sendText(env, chatId, await reviewOverview(env));
    return;
  }

  if (trimmed === "/discover") {
    const res = await runDiscovery(env);
    if (res.startsWith("skipped")) {
      const last = await env.DB.prepare("SELECT value FROM meta WHERE key = 'last_discovery'").first<{ value: string }>();
      await sendText(env, chatId, last ? `Discovery already ran today — here it is again:\n\n${last.value}` : res);
    }
    return;
  }

  // ---------- Device/task commands (ORBIT 4.0 Phase 2) — deterministic ----------

  if (trimmed === "/tasks") {
    const rows = await env.DB
      .prepare(
        "SELECT id, action, category, status, reason, created_at, expires_at, error FROM tasks ORDER BY created_at DESC LIMIT 15",
      )
      .all<{
        id: string; action: string; category: "READ" | "PREPARE" | "EXECUTE" | "SENSITIVE";
        status: TaskStatus; reason: string | null; created_at: string; expires_at: string; error: string | null;
      }>();
    await sendText(env, chatId, formatTaskList(rows.results ?? []));
    return;
  }

  if (trimmed.startsWith("/task ")) {
    await sendText(env, chatId, await taskLine(env, trimmed.slice(6).trim()));
    return;
  }

  if (trimmed.startsWith("/approve ") || trimmed.startsWith("/deny ")) {
    const isApprove = trimmed.startsWith("/approve ");
    const taskId = trimmed.slice(isApprove ? 9 : 5).trim();
    const res = await decideApproval(env, taskId, isApprove ? "approved" : "denied", `telegram:${userId}`);
    await sendText(env, chatId, res.message);
    // If approved and a device exists, note the handoff.
    return;
  }

  if (trimmed === "/estop" || trimmed.startsWith("/estop ")) {
    const arg = trimmed.slice(6).trim().toLowerCase();
    const current = await getEstop(env);
    if (arg === "on" || arg === "off") {
      const next: EstopState =
        arg === "on"
          ? { active: true, since: new Date().toISOString(), by: `telegram:${userId}` }
          : { active: false };
      await setEstop(env, next);
      await audit(env, `telegram:${userId}`, arg === "on" ? "estop_on" : "estop_off");
      if (arg === "on") {
        // Cancel everything in flight — stop means stop.
        const inflight = await env.DB
          .prepare("UPDATE tasks SET status = 'CANCELLED', error = 'emergency stop', updated_at = ? WHERE status IN ('QUEUED','RUNNING','VERIFYING','WAITING_FOR_DEVICE') RETURNING id")
          .bind(new Date().toISOString())
          .all<{ id: string }>();
        for (const t of inflight.results ?? []) {
          await audit(env, `telegram:${userId}`, "task_cancelled", t.id, undefined, "estop");
        }
        await sendText(env, chatId, `🛑 EMERGENCY STOP ON — ${inflight.results?.length ?? 0} queued/running task(s) cancelled. Nothing will claim or run until /estop off.`);
      } else {
        await sendText(env, chatId, "✅ Emergency stop lifted — devices may claim tasks again.");
      }
    } else {
      await sendText(
        env,
        chatId,
        current.active
          ? `🛑 Emergency stop is ON${current.since ? ` since ${current.since}` : ""}${current.by ? ` (by ${current.by})` : ""}. All dispatch paused. /estop off to resume.`
          : "Emergency stop is off. /estop on to halt all device work immediately.",
      );
    }
    return;
  }

  if (trimmed === "/devices") {
    const rows = await env.DB
      .prepare("SELECT id, name, status, platform, paired_at, last_seen_at FROM devices ORDER BY paired_at DESC")
      .all<{ id: string; name: string; status: string; platform: string | null; paired_at: string; last_seen_at: string | null }>();
    const list = rows.results ?? [];
    const estop = await getEstop(env);
    const md = list.length
      ? list.map((d) => `${d.id} · ${d.name} [${d.status}] ${d.platform ?? "?"} — last seen ${d.last_seen_at ?? "never"}`).join("\n")
      : "No devices paired. Use /pair <name> to start.";
    await sendText(env, chatId, `Devices:\n${md}\n\nDispatch: ${estop.active ? "🛑 ESTOP ACTIVE" : "normal"} · ${list.filter((d) => d.status === "active").length} active`);
    return;
  }

  if (trimmed.startsWith("/pair")) {
    const name = trimmed.slice(5).trim() || "desktop";
    if (!/^[a-zA-Z0-9 _-]{1,32}$/.test(name)) {
      await sendText(env, chatId, "Device name: letters/digits/space/_/- only, max 32 chars. Example: /pair laptop");
      return;
    }
    const code = generatePairingCode();
    const payload = JSON.stringify({ code, name, by: `telegram:${userId}`, created: new Date().toISOString() });
    await env.DB
      .prepare("INSERT INTO meta (key, value) VALUES ('pairing', ?) ON CONFLICT(key) DO UPDATE SET value = ?")
      .bind(payload, payload)
      .run();
    await audit(env, `telegram:${userId}`, "pairing_code_issued", undefined, undefined, name);
    await sendText(
      env,
      chatId,
      `Pairing code for "${name}": ${code}\n\nOn the device, run:\n  node orbit-v6/desktop/dist/index.js pair --server https://orbit-bot.aaravdevs.workers.dev --code ${code}\n\nCode expires in 10 minutes and is single-use.`,
    );
    return;
  }

  if (trimmed.startsWith("/revoke ")) {
    const devId = trimmed.slice(8).trim();
    const res = await env.DB
      .prepare("UPDATE devices SET status = 'revoked' WHERE id = ? AND status = 'active'")
      .bind(devId)
      .run();
    if (res.meta.changes > 0) {
      await env.DB
        .prepare("UPDATE tasks SET status = 'CANCELLED', error = 'device revoked', updated_at = ? WHERE device_id = ? AND status IN ('QUEUED','RUNNING','VERIFYING','WAITING_FOR_DEVICE')")
        .bind(new Date().toISOString(), devId)
        .run();
      await audit(env, `telegram:${userId}`, "device_revoked", undefined, devId);
      await sendText(env, chatId, `Revoked ${devId} — its token is dead and its queued work cancelled.`);
    } else {
      await sendText(env, chatId, `No active device ${devId}. See /devices.`);
    }
    return;
  }

  // ---------- Watchtower commands (ORBIT 4.0 Phase 4) — deterministic ----------

  if (trimmed === "/watch" || trimmed.startsWith("/watch ")) {
    const cmd = parseWatchCommand(trimmed);
    if (cmd.cmd === "help") {
      await sendText(
        env,
        chatId,
        "Watchtower — monitor external sources, get one alert per real change:\n" +
          "  /watch url <page-url> [every_m] — page content changed\n" +
          "  /watch gh <owner/repo> [release|commit] — new release/commit\n" +
          "  /watch price <url> [max-price] — structured price changed (or dropped below max)\n" +
          "Manage:\n" +
          "  /watch list · /watch test <id> · /watch pause|resume <id> · /watch del <id>\n" +
          "  /watch set <id> cooldown=<m> every=<m>   (cooldown default 60m, every min 15m)\n" +
          "  /watch diag [id]                         (incident state, last error, recovery)\n" +
          "First check records a baseline silently; alerts start on the first real change.\n" +
          "One alert per incident, then log-only until it recovers (one recovery notice).",
      );
      return;
    }
    if (cmd.cmd === "list") {
      const rows = await env.DB
        .prepare(
          "SELECT id, type, target, status, interval_m, last_check_at, last_alert_at, fail_streak FROM monitors ORDER BY created_at DESC LIMIT 30",
        )
        .all<WatchListRow>();
      await sendText(env, chatId, formatWatchList(rows.results ?? [], Date.now()));
      return;
    }
    if (cmd.cmd === "create") {
      let target = cmd.target;
      if (cmd.mtype !== "github") {
        const v = validateUrl(target);
        if (!v.ok) {
          await sendText(env, chatId, `Refused: ${v.error}\nMonitors only accept public http/https URLs (SSRF guard).`);
          return;
        }
        target = v.url.toString();
      }
      const id = await nextId(env.DB, "mon");
      const config: MonitorConfig = {};
      if (cmd.opts.mode) config.mode = cmd.opts.mode;
      if (cmd.opts.threshold !== undefined) config.threshold = cmd.opts.threshold;
      const every = cmd.opts.every ?? 60;
      const nowIso = new Date().toISOString();
      await env.DB
        .prepare(
          "INSERT INTO monitors (id, chat_id, type, target, config_json, status, interval_m, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)",
        )
        .bind(id, chatId, cmd.mtype, target, JSON.stringify(config), every, nowIso, nowIso)
        .run();
      await audit(env, `telegram:${userId}`, "watch_created", undefined, id, `${cmd.mtype} ${target}`);
      await sendText(
        env,
        chatId,
        `Created ${id} — ${cmd.mtype} monitor, every ${every}m.\n` +
          `Target: ${target}\n` +
          `The first check records a baseline silently; you'll get exactly one alert per real change ` +
          `(cooldown ${DEFAULT_COOLDOWN_M}m). Test it now: /watch test ${id}`,
      );
      return;
    }
    if (cmd.cmd === "test") {
      const m = await env.DB.prepare("SELECT * FROM monitors WHERE id = ?").bind(cmd.id).first<MonitorRow>();
      if (!m) {
        await sendText(env, chatId, `No monitor ${cmd.id} — see /watch list.`);
        return;
      }
      const res = await runOneMonitorCheck(env, m, Date.now(), watchDeps(env));
      await sendText(env, chatId, `test ${m.id}: ${res.report}`);
      return;
    }
    if (cmd.cmd === "pause" || cmd.cmd === "resume") {
      const toStatus = cmd.cmd === "pause" ? "paused" : "active";
      const res = await env.DB
        .prepare(
          cmd.cmd === "pause"
            ? "UPDATE monitors SET status = 'paused', updated_at = ? WHERE id = ? AND status = 'active'"
            : "UPDATE monitors SET status = 'active', last_check_at = NULL, updated_at = ? WHERE id = ? AND status = 'paused'",
        )
        .bind(new Date().toISOString(), cmd.id)
        .run();
      if (res.meta.changes > 0) {
        await audit(env, `telegram:${userId}`, `watch_${cmd.cmd}`, undefined, cmd.id);
        await sendText(
          env,
          chatId,
          cmd.cmd === "pause" ? `Paused ${cmd.id} — no more checks until /watch resume.` : `Resumed ${cmd.id} — it will check on the next sweep.`,
        );
      } else {
        await sendText(env, chatId, `${cmd.id} is already ${toStatus} — see /watch list.`);
      }
      return;
    }
    if (cmd.cmd === "del") {
      const res = await env.DB.prepare("DELETE FROM monitors WHERE id = ?").bind(cmd.id).run();
      if (res.meta.changes > 0) {
        await env.DB.prepare("DELETE FROM watch_runs WHERE monitor_id = ?").bind(cmd.id).run();
        await audit(env, `telegram:${userId}`, "watch_deleted", undefined, cmd.id);
        await sendText(env, chatId, `Deleted ${cmd.id} (and its check history).`);
      } else {
        await sendText(env, chatId, `No monitor ${cmd.id} — see /watch list.`);
      }
      return;
    }
    if (cmd.cmd === "set") {
      const m = await env.DB.prepare("SELECT id, config_json, interval_m FROM monitors WHERE id = ?").bind(cmd.id).first<{
        id: string;
        config_json: string;
        interval_m: number;
      }>();
      if (!m) {
        await sendText(env, chatId, `No monitor ${cmd.id} — see /watch list.`);
        return;
      }
      let config: MonitorConfig = {};
      try {
        config = JSON.parse(m.config_json || "{}") as MonitorConfig;
      } catch { /* start fresh */ }
      const changes: string[] = [];
      if (cmd.cooldown_m !== undefined) {
        config.cooldown_m = cmd.cooldown_m;
        changes.push(`cooldown=${cmd.cooldown_m}m`);
      }
      let interval = m.interval_m;
      if (cmd.every !== undefined) {
        interval = cmd.every;
        changes.push(`every=${cmd.every}m`);
      }
      await env.DB
        .prepare("UPDATE monitors SET config_json = ?, interval_m = ?, updated_at = ? WHERE id = ?")
        .bind(JSON.stringify(config), interval, new Date().toISOString(), cmd.id)
        .run();
      await audit(env, `telegram:${userId}`, "watch_set", undefined, cmd.id, changes.join(" "));
      await sendText(env, chatId, `Updated ${cmd.id}: ${changes.join(", ")}.`);
      return;
    }
    if (cmd.cmd === "diag") {
      // Stage 8 (P7): the diagnostic — incident state, streak, last error,
      // when the one incident alert went out, recovery status. States
      // plainly that checks are never disabled (only alerting throttles).
      const rows = await env.DB
        .prepare(
          cmd.id
            ? "SELECT id, type, target, status, incident_state, fail_streak, last_error_detail, incident_alerted_at, recovery_notified, last_check_at, last_alert_at FROM monitors WHERE id = ?"
            : "SELECT id, type, target, status, incident_state, fail_streak, last_error_detail, incident_alerted_at, recovery_notified, last_check_at, last_alert_at FROM monitors ORDER BY created_at DESC LIMIT 20",
        )
        .bind(...(cmd.id ? [cmd.id] : []))
        .all<DiagRow>();
      await sendText(env, chatId, formatWatchDiag(rows.results ?? [], Date.now()));
      return;
    }
    // cmd.cmd === "error"
    await sendText(env, chatId, cmd.error);
    return;
  }

  // ---------- Automation commands (ORBIT 4.0 Phase 5) — deterministic ----------

  if (trimmed === "/auto" || trimmed.startsWith("/auto ")) {
    const cmd = parseAutoCommand(trimmed);
    const now = Date.now();

    if (cmd.cmd === "help") {
      await sendText(env, chatId, formatAutoHelp());
      return;
    }

    if (cmd.cmd === "runs") {
      const rows = await env.DB
        .prepare(
          "SELECT id, kind, target, status, conclusion, dispatched_at FROM automation_runs ORDER BY dispatched_at DESC LIMIT 10",
        )
        .all<AutoListRow>();
      await sendText(env, chatId, formatAutoRuns(rows.results ?? [], now));
      return;
    }

    if (cmd.cmd === "gh_list") {
      if (!env.GITHUB_TOKEN) {
        await sendText(env, chatId, "GitHub not configured — set the GITHUB_TOKEN secret (repo-scoped, Actions read/write).");
        return;
      }
      try {
        const res = await githubFetch(env, buildWorkflowsListUrl(ghRepo(env)));
        const body = (await res.json()) as { workflows?: Array<{ path: string; state: string; name: string }> };
        const active = (body.workflows ?? []).filter((w) => w.state === "active" && /^[\w.-]+\.ya?ml$/.test(w.path)).slice(0, 15);
        if (!active.length) {
          await sendText(env, chatId, `No active workflows in ${ghRepo(env)} — add one with an on: workflow_dispatch trigger.`);
          return;
        }
        const lines = active.map((w) => `  ${w.path} — ${w.name}`);
        await sendText(
          env,
          chatId,
          `Workflows in ${ghRepo(env)}:\n${lines.join("\n")}\n\nDispatch: /auto gh <file> [ref] [key=value…]`,
        );
      } catch (e) {
        await sendText(env, chatId, `GitHub list failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }

    if (cmd.cmd === "gh" || cmd.cmd === "gh_event") {
      if (!env.GITHUB_TOKEN) {
        await sendText(env, chatId, "GitHub not configured — set the GITHUB_TOKEN secret (repo-scoped, Actions read/write).");
        return;
      }
      const kind: AutoKind = cmd.cmd === "gh" ? "github" : "github_event";
      const target = cmd.cmd === "gh" ? cmd.file : cmd.event;
      // Idempotency/anti-spam: one open run per target.
      const inflight = await env.DB
        .prepare("SELECT id FROM automation_runs WHERE kind = ? AND target = ? AND status IN ('DISPATCHED','RUNNING') LIMIT 1")
        .bind(kind, target)
        .first<{ id: string }>();
      if (inflight) {
        await sendText(env, chatId, `${target} already has an open run — ${inflight.id}. See /auto runs.`);
        return;
      }

      const id = await nextId(env.DB, "auto-run");
      const req = cmd.cmd === "gh"
        ? buildWorkflowDispatch(ghRepo(env), cmd.file, cmd.ref, cmd.inputs)
        : buildRepositoryDispatch(ghRepo(env), cmd.event, cmd.payload);
      const requestJson = JSON.stringify(cmd.cmd === "gh" ? { ref: cmd.ref, inputs: cmd.inputs } : { event_type: cmd.event, client_payload: cmd.payload });
      const run = await insertAutoRun(env, {
        id,
        kind,
        target,
        status: "DISPATCHED",
        request_json: requestJson,
        chat_id: chatId,
        requested_by: `telegram:${userId}`,
        dispatched_at: new Date().toISOString(),
        detail: "dispatch request sent",
      });

      try {
        const res = await githubFetch(env, req.url, req.init);
        if (!res.ok) throw new Error(`HTTP ${res.status}`); // githubFetch already read the reason
        await sendText(env, chatId, formatAutoDispatched(run));
        await audit(env, `telegram:${userId}`, "auto_dispatched", undefined, id, `${kind} ${target}`);
      } catch (e) {
        await finishAutoRun(env, run, "FAILED", "dispatch_error", `dispatch rejected: ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }

    if (cmd.cmd === "n8n") {
      if (!env.N8N_WEBHOOK_BASE || !env.N8N_WEBHOOK_TOKEN) {
        await sendText(
          env,
          chatId,
          "n8n not configured — set secrets N8N_WEBHOOK_BASE (https://your-n8n-host) and N8N_WEBHOOK_TOKEN (header token the workflow expects).",
        );
        return;
      }
      const inflight = await env.DB
        .prepare("SELECT id FROM automation_runs WHERE kind = 'n8n' AND target = ? AND status IN ('DISPATCHED','RUNNING') LIMIT 1")
        .bind(cmd.path)
        .first<{ id: string }>();
      if (inflight) {
        await sendText(env, chatId, `webhook ${cmd.path} already has an open run — ${inflight.id}. See /auto runs.`);
        return;
      }

      const id = await nextId(env.DB, "auto-run");
      const body = buildN8nBody(id, cmd.payload);
      const run = await insertAutoRun(env, {
        id,
        kind: "n8n",
        target: cmd.path,
        status: "DISPATCHED",
        request_json: body,
        chat_id: chatId,
        requested_by: `telegram:${userId}`,
        dispatched_at: new Date().toISOString(),
        detail: "awaiting n8n callback",
      });

      try {
        const { res } = await fetchGuarded(
          buildN8nUrl(env.N8N_WEBHOOK_BASE, cmd.path),
          WATCH_DEPS,
          { method: "POST", headers: n8nHeaders(env.N8N_WEBHOOK_TOKEN, id), body, signal: AbortSignal.timeout(20_000) },
        );
        const text = await res.text();
        // Redact the shared token before anything from the response is stored.
        const clean = text.split(env.N8N_WEBHOOK_TOKEN).join("***").slice(0, 200);
        if (!res.ok) {
          await finishAutoRun(env, run, "FAILED", `http_${res.status}`, `webhook rejected: ${clean}`);
          return;
        }
        // If the receiver echoes the request (httpbin-style), summarize the
        // wire contract instead of storing a blind slice of JSON.
        let summary = clean;
        try {
          const echoed = JSON.parse(text) as { headers?: Record<string, string>; data?: string };
          if (echoed.headers) {
            const lower = new Map(Object.entries(echoed.headers).map(([k, v]) => [k.toLowerCase(), v]));
            summary =
              `auth header ${lower.has("x-orbit-token") ? "present" : "MISSING"}, ` +
              `run header ${lower.get("x-orbit-run") ?? "MISSING"}, ` +
              `body carries run id: ${typeof echoed.data === "string" && echoed.data.includes(id)}`;
          }
        } catch { /* non-JSON response (e.g. real n8n) → keep the slice */ }
        await env.DB
          .prepare("UPDATE automation_runs SET detail = ?, updated_at = ? WHERE id = ?")
          .bind(`webhook accepted (HTTP ${res.status}): ${summary}`, new Date().toISOString(), id)
          .run();
        await sendText(env, chatId, formatAutoDispatched(run));
        await audit(env, `telegram:${userId}`, "auto_dispatched", undefined, id, `n8n ${cmd.path}`);
      } catch (e) {
        await finishAutoRun(env, run, "FAILED", "dispatch_error", `trigger failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }

    if (cmd.cmd === "detail") {
      const run = await env.DB
        .prepare(
          "SELECT id, kind, target, external_id, status, conclusion, request_json, detail, chat_id, requested_by, dispatched_at, finished_at, updated_at FROM automation_runs WHERE id = ?",
        )
        .bind(cmd.id)
        .first<AutoRunRow>();
      if (!run) {
        await sendText(env, chatId, `No run ${cmd.id} — see /auto runs.`);
        return;
      }
      let live: string | undefined;
      if ((run.status === "DISPATCHED" || run.status === "RUNNING") && run.kind !== "n8n") {
        try {
          const r = await refreshGithubRun(env, run, now);
          live = r.line;
          console.log(`auto-refresh ${cmd.id}: finished=${r.finished} line=${r.line}`);
          if (r.finished) return; // terminal transition → finishAutoRun already notified
        } catch (e) {
          live = `refresh failed: ${e instanceof Error ? e.message : String(e)}`;
          console.log(`auto-refresh ${cmd.id} FAILED: ${live}`);
        }
      } else if (run.status === "DISPATCHED" && run.kind === "n8n") {
        live = runTimedOut(run.dispatched_at, now)
          ? "past the 6h confirmation window — will be failed on the next sweep"
          : "awaiting n8n callback";
      }
      const fresh = await env.DB
        .prepare(
          "SELECT id, kind, target, external_id, status, conclusion, request_json, detail, chat_id, requested_by, dispatched_at, finished_at, updated_at FROM automation_runs WHERE id = ?",
        )
        .bind(cmd.id)
        .first<AutoRunRow>();
      await sendText(env, chatId, formatAutoDetail(fresh ?? run, now, live));
      return;
    }

    // cmd.cmd === "error"
    await sendText(env, chatId, cmd.error);
    return;
  }

  await pushMessage(env.DB, chatId, "user", trimmed);
  await bumpCounter(env.DB, `turns:${todayIST()}`);
  const history = await loadHistory(env.DB, chatId);
  // ORBIT 5.1 health fix: the model must see this message even when the
  // user-row insert above was dropped by the write timeout — otherwise a
  // D1 hiccup would produce a reply to a message the model never saw.
  if (!history.length || history[history.length - 1]?.content !== trimmed) {
    history.push({ role: "user", content: trimmed });
  }

  // ORBIT 5.0 Phase 3: read back the voice marker from THIS message (null
  // for typed text → text is never gated). Enforced per tool call below.
  const voiceMarker = parseVoiceMarker(trimmed);

  // Personality (Phase 1): one query also yields estop for tone calibration.
  const persona = await loadPersonaContext(env);
  const toneCtx = classifyContext({ text: trimmed, estop: persona.estop });
  const personaBlock = buildPersonaBlock(persona.config, toneCtx, todayIST());

  // ---------- Dialogue (ORBIT 5.1 Phase 1) ----------

  const now = new Date();
  const nowMs = now.getTime();
  let dlg = await loadDialogue(env.DB, chatId);

  // Reply continuity: the first message after a proactive send consumes the
  // one-shot reference and marks the log row answered, so the grounding
  // note below is single-use and proactive_log shows what got replies.
  if (dlg.lastProactive) {
    await markProactiveReplied(env.DB, chatId);
    dlg = consumeProactiveRef(dlg, now.toISOString());
  }

  // Social fast-path (Phase 5): a purely phatic message with nothing
  // pending gets a deterministic persona reply — zero LLM calls. An active
  // emergency forces the plain bank; wit never runs during estop.
  const social = classifySocial(trimmed);
  if (social && !dlg.pending) {
    const cfg = persona.estop ? { ...persona.config, humour: "off" as const } : persona.config;
    const reply = socialReply(social, cfg, todayIST(), istHour(now));
    await pushMessage(env.DB, chatId, "assistant", reply);
    await sendText(env, chatId, reply);
    await bumpCounter(env.DB, `social:${todayIST()}`);
    await saveDialogue(env.DB, chatId, { ...dlg, updatedAt: now.toISOString() });
    return;
  }

  // Deterministic follow-up resolution: dismissals, parser clarifies and
  // complete-time answers never reach the model (spec Phase 1). Everything
  // else falls through with a grounding note — the model reasons, this
  // layer never guesses.
  const answer = evaluateAnswer(dlg, trimmed, now);
  if (answer.action === "dismiss") {
    const reply = answer.reply;
    await pushMessage(env.DB, chatId, "assistant", reply);
    await sendText(env, chatId, reply);
    await saveDialogue(env.DB, chatId, clearPending(dlg, now.toISOString()));
    return;
  }
  if (answer.action === "ask") {
    const prev = dlg.pending;
    const next = setPending(
      dlg,
      {
        kind: "reminder_time",
        title: prev?.kind === "reminder_time" ? prev.title : "",
        question: answer.question,
        whenPartial: answer.whenPartial,
        askCount: answer.askCount,
        createdAt: prev?.kind === "reminder_time" ? prev.createdAt : now.toISOString(),
      },
      dlg.topic ?? "reminder",
      now.toISOString(),
    );
    await pushMessage(env.DB, chatId, "assistant", answer.question);
    await sendText(env, chatId, answer.question);
    await saveDialogue(env.DB, chatId, next);
    return;
  }
  if (answer.action === "resume") {
    // The parser owns this answer completely — create the reminder through
    // the SAME tool the model uses, so validation and idempotency stay in
    // one place. Voice still goes through the write gate first: a
    // low-confidence transcript must confirm before anything is created.
    const gate = voiceToolGate(voiceMarker?.confidence, "create_reminder");
    if (!gate.allowed) {
      const blocked = gate.blockedOutput ?? "Please confirm in text and I'll set it.";
      await pushMessage(env.DB, chatId, "assistant", blocked);
      await sendText(env, chatId, blocked);
      await saveDialogue(env.DB, chatId, { ...dlg, updatedAt: now.toISOString() });
      return;
    }
    const out = await createReminderTool(
      env,
      { title: answer.title, when: answer.when },
      { chatId, userId, source },
    );
    let reply: string;
    let nextDlg: DialogueState;
    if (out.startsWith("clarify:")) {
      const q = parseClarifyQuestion(out);
      reply = q?.question ?? "One detail missing — what time should it fire?";
      const prev = dlg.pending;
      nextDlg = setPending(
        dlg,
        {
          kind: "reminder_time",
          title: q?.title ?? answer.title,
          question: reply,
          whenPartial: answer.when,
          askCount: (prev?.kind === "reminder_time" ? prev.askCount : 0) + 1,
          createdAt: prev?.kind === "reminder_time" ? prev.createdAt : now.toISOString(),
        },
        dlg.topic ?? "reminder",
        now.toISOString(),
      );
    } else {
      // confirmCreated / already exists / parser error — all plain text.
      reply = out;
      nextDlg = clearPending(dlg, now.toISOString());
    }
    await pushMessage(env.DB, chatId, "assistant", reply);
    await sendText(env, chatId, reply);
    await saveDialogue(env.DB, chatId, nextDlg);
    return;
  }
  if (answer.dropPending) dlg = clearPending(dlg, now.toISOString());

  // Grounding: the pending question's note (if the answer wasn't decidable
  // here), else proactive-reply continuity + recent tool ops. Appended as a
  // trailing system message so the model sees it after the history.
  const groundNote = (answer.action === "llm" && answer.note) || groundingNote(dlg, nowMs);

  const messages: unknown[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...history,
    {
      role: "system",
      content:
        `Active user id: ${userId}. Source for saves: ${source}. Today: ${todayIST()} (Asia/Kolkata).\n\n${personaBlock}`,
    },
    ...(groundNote ? [{ role: "system", content: groundNote }] : []),
  ];

  let finalText = "";
  const toolOps: Array<{ name: string; ok: boolean }> = [];
  let clarifyPending: Pending | null = null;
  // Hotfix: every round must fit inside the turn budget or the whole turn
  // (reply included) gets cancelled by Cloudflare — see CHAT_TURN_BUDGET_MS.
  const deadlineAt = nowMs + CHAT_TURN_BUDGET_MS;
  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const resp = await callLLM(env, messages, TOOLS, CHAT_MAX_TOKENS, deadlineAt);
      const msg = resp.choices?.[0]?.message;
      if (!msg) throw new Error("empty response");

      if (msg.tool_calls?.length) {
        messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: msg.tool_calls });
        for (const call of msg.tool_calls) {
          let output = "";
          try {
            const args = JSON.parse(call.function.arguments || "{}");
            // ORBIT 5.0 Phase 3 — deterministic write gate: a low-confidence
            // voice transcript may read but never write. The blocked output
            // tells the model to ask for confirmation instead of retrying;
            // the confirmation arrives as an ungated message and only then
            // does the action run. Text has no marker → always allowed.
            const gate = voiceToolGate(voiceMarker?.confidence, call.function.name);
            if (!gate.allowed) {
              output = gate.blockedOutput ?? "blocked: low-confidence voice input";
              await audit(env, source, "voice_write_blocked", undefined, undefined, call.function.name);
            } else if (call.function.name === "save_record") {
              const id = await saveRecord(env, args.kind as RecordKind, args.body, source, args.project, args.due_date, args.category as string | undefined, args.basis as string | undefined);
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
                // ORBIT 6.0 Stage 1: categorize and record a profile event.
                // 'log' carries delta 0 (a tally is not feedback), so this
                // never moves weights — but it does feed the event history
                // that /interests shows and Stage 5 builds on.
                const cat =
                  normalizeCategory(String(args.category ?? "")) ?? categorizeTopic(topic);
                const row = await dbTimeout(
                  "interestProfileDelta",
                  env.DB
                    .prepare("SELECT learned_delta FROM interest_profile WHERE category = ?")
                    .bind(cat)
                    .first<{ learned_delta: number }>(),
                );
                await dbTimeout(
                  "interestLogEvent",
                  applyFeedback(env.DB, cat, "log", topic, new Date().toISOString(), row?.learned_delta ?? 0),
                );
                output = `interest tallied: ${topic} (${cat})`;
              }
            } else if (call.function.name === "query_discoveries") {
              const period = normalizePeriod(String(args.period ?? "")) ?? "week";
              const rows = await dbTimeout(
                "discQuery",
                queryDiscoveries(env.DB, {
                  period,
                  category: String(args.category ?? "").trim() || undefined,
                  q: String(args.q ?? "").trim() || undefined,
                  limit: args.limit ? Number(args.limit) : undefined,
                }),
              );
              // includeIds: false — tool output feeds the reply, and D9
              // keeps internal IDs out of conversational text.
              output = formatDiscoveries(rows ?? [], { period, includeIds: false });
            } else if (call.function.name === "set_discovery_feedback") {
              const title = String(args.title ?? "").trim().slice(0, 200);
              const action = String(args.action ?? "");
              if (!title || !isDiscoveryFeedback(action)) {
                output = "error: title and action (save/explore/reject/ignore) required";
              } else {
                const now = new Date().toISOString();
                const res = await dbTimeout(
                  "discFeedback",
                  setDiscoveryFeedback(env.DB, { title }, action, now),
                );
                if (!res || res.status === "not-found") {
                  output = `error: no discovery titled "${title}"`;
                } else if (res.status === "unchanged") {
                  output = `already recorded: ${action}`;
                } else {
                  const hook = await dbTimeout(
                    "discDelta",
                    applyDiscoveryFeedback(
                      env.DB,
                      res.row?.category ?? "",
                      action,
                      res.row?.title ?? title,
                      now,
                    ),
                  );
                  output = hook
                    ? `recorded ${action}: ${title} (interest ${hook.category} ${hook.step >= 0 ? "+" : ""}${hook.step.toFixed(2)} → ${hook.newDelta.toFixed(2)})`
                    : `recorded ${action}: ${title}`;
                }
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
            } else if (call.function.name === "set_priority") {
              output = await setPriority(env, args);
            } else if (call.function.name === "save_memory") {
              output = await saveMemory(env, args, source);
            } else if (call.function.name === "correct_memory") {
              output = await correctMemory(env, args);
            } else if (call.function.name === "delete_memory") {
              output = await deleteMemory(env, args);
            } else if (call.function.name === "list_memory") {
              output = await listMemory(env, args);
            } else if (call.function.name === "log_decision") {
              output = await logDecision(env, args, source);
            } else if (call.function.name === "resolve_decision") {
              output = await resolveDecision(env, args);
            } else if (call.function.name === "fetch_rss") {
              const r = await fetchRss(String(args.url ?? ""), Number(args.limit) || 8);
              output = r.text;
            } else if (call.function.name === "github_lookup") {
              const r = await githubLookup(String(args.repo ?? ""));
              output = r.text;
            } else if (call.function.name === "plan_day") {
              output = await planDay(env, args, source);
            } else if (call.function.name === "get_plan") {
              const d = args.date == null ? todayIST() : String(args.date);
              output = isValidDate(d) ? await planViewFor(env, d) : "error: date must be YYYY-MM-DD";
            } else if (call.function.name === "update_plan_item") {
              output = await updatePlanItem(env, args);
            } else if (call.function.name === "add_milestone") {
              output = await addMilestone(env, args);
            } else if (call.function.name === "update_milestone") {
              output = await updateMilestone(env, args);
            } else if (call.function.name === "project_detail") {
              output = await projectDetail(env, String(args.project_id ?? ""));
            } else if (call.function.name === "set_record_status") {
              output = await setRecordStatus(env, args);
            } else if (call.function.name === "request_task") {
              const res = await createTask(
                env,
                { action: String(args.action ?? ""), params: (args.params as Record<string, unknown>) ?? {} },
                `model:${userId}`,
                chatId,
                typeof args.reason === "string" ? args.reason.slice(0, 300) : undefined,
              );
              if (!res.ok) {
                output = `error: ${res.error}`;
              } else {
                // Approval notice is sent as a separate message below the reply.
                if (res.approval) {
                  await pushMessage(env.DB, chatId, "assistant", res.approval);
                  await sendText(env, chatId, res.approval);
                }
                output = `task ${res.task_id} created with status ${res.status}. Do not claim it succeeded — the user checks /tasks.`;
              }
            } else if (call.function.name === "get_task") {
              output = await taskLine(env, String(args.task_id ?? ""));
            } else if (call.function.name === "set_personality") {
              output = await setPersonality(env, args, source);
            } else if (call.function.name === "create_reminder") {
              output = await createReminderTool(env, args, { chatId, userId, source });
            } else if (call.function.name === "list_reminders") {
              output = await listRemindersTool(env, chatId);
            } else if (call.function.name === "update_reminder") {
              output = await updateReminderTool(env, args, { chatId, userId, source });
            } else {
              output = `unknown tool ${call.function.name}`;
            }
          } catch (e) {
            output = `error: ${e instanceof Error ? e.message : String(e)}`;
          }
          // ORBIT 5.1: remember what ran this turn — tool results are not in
          // history, so "did you save that?" has no answer without this.
          // A create_reminder clarify becomes the pending question, so the
          // next message resolves deterministically (title carried along).
          toolOps.push({ name: call.function.name, ok: !/^(error|blocked|unknown tool)/.test(output) });
          if (output.startsWith("clarify:")) {
            const q = parseClarifyQuestion(output);
            if (q) {
              clarifyPending = q.title
                ? {
                    kind: "reminder_time",
                    title: q.title,
                    question: q.question,
                    whenPartial: "",
                    askCount: 0,
                    createdAt: now.toISOString(),
                  }
                : { kind: "open", question: q.question, createdAt: now.toISOString() };
            }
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
    } else if (e instanceof Error && e.message === "LLM_DAILY_LIMIT") {
      finalText = `Reached today's LLM budget (${llmDailyLimit(env)} requests). It resets at 00:00 UTC — deterministic commands (/plan, /mission, /stats, /today, /projects) still work until then.`;
    } else if (e instanceof Error && e.message === "TURN_DEADLINE") {
      // Hotfix: the turn budget elapsed — reply from what actually ran
      // instead of going silent (Cloudflare would cancel the waitUntil).
      console.log(
        `chat turn deadline (${CHAT_TURN_BUDGET_MS}ms) — ops: ${
          toolOps.map((o) => `${o.name}=${o.ok ? "ok" : "fail"}`).join(", ") || "none"
        }`,
      );
      finalText = composeDeadlineReply(toolOps);
    } else if (
      e instanceof Error &&
      (e.name === "TimeoutError" || e.name === "AbortError") &&
      Date.now() >= deadlineAt - 1_000
    ) {
      // The deadline abort can surface from ANY await inside callLLM —
      // res.json()/res.text() body reads sit outside the fetch try/catch —
      // so translate it here too (2026-12-28: surfaced as a generic
      // "llm error TimeoutError" instead of the honest deadline reply).
      console.log(
        `chat turn deadline via abort — ops: ${
          toolOps.map((o) => `${o.name}=${o.ok ? "ok" : "fail"}`).join(", ") || "none"
        }`,
      );
      finalText = composeDeadlineReply(toolOps);
    } else {
      console.error("llm error", e);
      finalText = "Hit an error processing that — try again in a moment.";
    }
  }

  if (!finalText) finalText = "(no response — try rephrasing)";

  // ORBIT 5.1 Phase 2: the single post-processing layer between model and
  // Telegram. v5.0 sent finalText raw, so markdown leaked (diagnosis §4).
  // ORBIT 6.0 Stage 7: naturalizeReply wraps polish — ID strip (D9),
  // banned opener/offer removal, heading flatten, robotic-line drop.
  const polished = naturalizeReply(finalText);
  const safeReply = polished || "(no response — try rephrasing)";

  // Persist what this turn established: tool ops, the pending question the
  // model opened (replacing any older one), a cleared pending after a
  // successful create, or a question-shaped reply captured as the next
  // pending. Existing pending is otherwise kept — its TTL decides.
  let nextDlg: DialogueState = { ...dlg, updatedAt: now.toISOString() };
  for (const op of toolOps) nextDlg = recordToolOp(nextDlg, op.name, op.ok, now.toISOString());
  const reminderCreated = toolOps.some((o) => o.name === "create_reminder" && o.ok);
  if (clarifyPending) {
    nextDlg = setPending(
      nextDlg,
      clarifyPending,
      clarifyPending.kind === "reminder_time" ? `reminder: ${clarifyPending.title}` : "conversation",
      now.toISOString(),
    );
  } else if (reminderCreated) {
    nextDlg = clearPending(nextDlg, now.toISOString());
  } else {
    // Stage 7 follow-up suppression: formulaic closing offers never pin
    // the next pending question (P5 "no unnecessary follow-ups").
    const captured = captureFollowUp(safeReply, now.toISOString());
    if (captured) nextDlg = setPending(nextDlg, captured, "conversation", now.toISOString());
  }
  // ORBIT 6.0 hotfix (2026-12-28): SEND FIRST, persist after. The old
  // order (saveDialogue → pushMessage → sendText) stacked up to three
  // 5s-bounded D1 waits BEFORE the send — 15s worst case, which could
  // push sendText past the ~30s waitUntil cancellation and swallow a
  // reply that was already composed (one leg of the 12:35 silence).
  // The user gets the answer first; if cancellation lands mid-persist,
  // dialogue/history rebuild next turn (both best-effort by design).
  try {
    await sendText(env, chatId, safeReply);
  } catch (e) {
    console.error("sendText", e);
  }

  try {
    await saveDialogue(env.DB, chatId, nextDlg);
  } catch (e) {
    console.error("saveDialogue", e);
  }

  try {
    await pushMessage(env.DB, chatId, "assistant", safeReply);
  } catch (e) {
    console.error("pushMessage", e);
  }
}

// ---------- Voice notes (ORBIT 4.0 Phase 1) ----------
//
// Pipeline: validate → dedup-claim → download → transcribe → feed the
// EXISTING handleMessage pipeline (same tools, smart capture, clarifications,
// voice-deadline rule in the prompt). Audio bytes are discarded immediately
// after transcription — never stored anywhere.

async function insertVoiceNote(
  env: Env,
  row: {
    id: string;
    message_id: number;
    chat_id: number;
    user_id: number;
    file: VoiceFileRef;
    status: "queued" | "rejected";
    error?: string;
  },
): Promise<boolean> {
  const res = await env.DB
    .prepare(
      `INSERT INTO voice_notes
         (id, message_id, chat_id, user_id, file_id, file_unique_id, status,
          duration_sec, mime, size_bytes, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(file_unique_id) DO NOTHING`,
    )
    .bind(
      row.id,
      row.message_id,
      row.chat_id,
      row.user_id,
      row.file.file_id,
      row.file.file_unique_id,
      row.status,
      row.file.duration ?? null,
      row.file.mime_type ?? null,
      row.file.file_size ?? null,
      row.error ?? null,
      new Date().toISOString(),
    )
    .run();
  return res.meta.changes > 0;
}

async function updateVoiceNote(
  db: D1Database,
  fileUniqueId: string,
  patch: {
    status?: "processing" | "done" | "failed";
    transcript?: string | null;
    language?: string | null;
    confidence?: string | null;
    error?: string | null;
    processed?: boolean;
  },
): Promise<void> {
  const sets: string[] = [];
  const binds: unknown[] = [];
  if (patch.status) { sets.push("status = ?"); binds.push(patch.status); }
  if (patch.transcript !== undefined) { sets.push("transcript = ?"); binds.push(patch.transcript); }
  if (patch.language !== undefined) { sets.push("language = ?"); binds.push(patch.language); }
  if (patch.confidence !== undefined) { sets.push("confidence = ?"); binds.push(patch.confidence); }
  if (patch.error !== undefined) { sets.push("error = ?"); binds.push(patch.error); }
  if (patch.processed) sets.push("processed_at = ?");
  if (!sets.length) return;
  if (patch.processed) binds.push(new Date().toISOString());
  binds.push(fileUniqueId);
  await db
    .prepare(`UPDATE voice_notes SET ${sets.join(", ")} WHERE file_unique_id = ?`)
    .bind(...binds)
    .run();
}

async function processVoiceNote(
  env: Env,
  args: {
    chatId: number;
    userId: number;
    messageId: number;
    file: VoiceFileRef;
    senderAllowed: boolean;
    privateChat: boolean;
  },
): Promise<void> {
  const { chatId, userId, messageId, file, senderAllowed, privateChat } = args;

  // 1. Validate before any network work or DB writes.
  const v = validateVoiceFile(file, { senderAllowed, privateChat });
  if (!v.ok) {
    const reply = rejectionReply(v.reason!, v.detail);
    if (reply) {
      // Record the rejection (best effort) so limits stay auditable.
      await insertVoiceNote(env, {
        id: await nextId(env.DB, "voice"),
        message_id: messageId,
        chat_id: chatId,
        user_id: userId,
        file,
        status: "rejected",
        error: v.detail ? `${v.reason}: ${v.detail}` : v.reason!,
      }).catch(() => false);
      await sendText(env, chatId, reply);
    }
    return; // sender/chat rejections are silent — never acknowledge strangers
  }

  // 2. Dedup: one processing run per file_unique_id (Telegram may redeliver
  //    webhook updates; the user may also re-send the same recording).
  const claimed = await insertVoiceNote(env, {
    id: await nextId(env.DB, "voice"),
    message_id: messageId,
    chat_id: chatId,
    user_id: userId,
    file,
    status: "queued",
  });
  if (!claimed) return; // duplicate — a run already exists for this file
  await updateVoiceNote(env.DB, file.file_unique_id, { status: "processing" });

  // ORBIT 5.1 health fix: distinguishes "transcription failed" from
  // "the reply pipeline failed after a successful transcript" — the old
  // catch blamed transcription for every error and marked a good
  // transcript as failed.
  let pipelineReached = false;

  try {
    // 3. Download. Telegram file URLs are short-lived and occasionally flake.
    //    The reported file_size is advisory — the real byte count is checked here.
    const bytes = await withRetry(async () => {
      const info = (await tg(env, "getFile", { file_id: file.file_id })) as {
        result?: { file_path?: string };
      };
      const path = info.result?.file_path;
      if (!path) throw new Error("getFile returned no file_path");
      const res = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${path}`);
      if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      if (buf.byteLength === 0) throw new Error("downloaded 0 bytes");
      if (buf.byteLength > MAX_VOICE_BYTES) throw new Error(`too_large: ${buf.byteLength} bytes`);
      return buf;
    }, 2);

    // 4. Transcribe (Workers AI whisper — separate free pool from OpenRouter;
    //    audio is discarded the moment this returns).
    const raw = await withRetry(() => createWorkersAiWhisper(env.AI).transcribe(bytes), 2);
    const outcome = transcriptionOutcome(raw);
    const confidence = classifyConfidence(raw); // undefined = no metadata → gate treats as medium
    const markerLanguage = displayLanguage(raw); // probability-gated label for the marker

    if (!outcome.proceed) {
      // Empty/noise transcript: fail closed — no LLM call, nothing captured.
      await updateVoiceNote(env.DB, file.file_unique_id, {
        status: "failed",
        error: outcome.detail,
        confidence: confidence ?? null,
        processed: true,
      });
      await sendText(env, chatId, outcome.reply);
      return;
    }

    await updateVoiceNote(env.DB, file.file_unique_id, {
      status: "done",
      transcript: outcome.text,
      language: outcome.language ?? null,
      confidence: confidence ?? null,
      processed: true,
    });

    // 5. Same pipeline as typed messages: tools, smart capture, clarifications,
    //    and the prompt's voice rule (heard dates are confirmed, never trusted).
    //    The marker carries the confidence tier — the tool loop reads it back
    //    and deterministically blocks writes on `low` (Phase 3).
    pipelineReached = true;
    await handleMessage(env, chatId, userId, wrapTranscript(outcome.text, markerLanguage, confidence));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!pipelineReached) {
      await updateVoiceNote(env.DB, file.file_unique_id, {
        status: "failed",
        error: msg.slice(0, 300),
        processed: true,
      }).catch(() => undefined);
    }
    const reply = pipelineReached
      ? "Hit an error processing that — try again in a moment."
      : msg.startsWith("too_large")
        ? "That voice note is over the 10 MB limit. Send a shorter one, or type your message."
        : "Couldn't transcribe that voice note — the download or speech recognition failed. Please try again, or type your message.";
    await sendText(env, chatId, reply);
  }
}

// ---------- Device tasks (ORBIT 4.0 Phase 2) ----------

async function audit(
  env: Env,
  actor: string,
  event: string,
  taskId?: string,
  deviceId?: string,
  detail?: string,
): Promise<void> {
  await env.DB
    .prepare(
      "INSERT INTO audit_log (ts, actor, event, task_id, device_id, detail) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(new Date().toISOString(), actor, event, taskId ?? null, deviceId ?? null, detail ?? null)
    .run()
    .catch((e) => console.error("audit", e));
}

async function getEstop(env: Env): Promise<EstopState> {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'estop'").first<{ value: string }>();
  if (!row) return { active: false };
  try {
    const parsed = JSON.parse(row.value) as EstopState;
    return { active: !!parsed.active, since: parsed.since, by: parsed.by };
  } catch {
    return { active: false };
  }
}

async function setEstop(env: Env, state: EstopState): Promise<void> {
  await env.DB
    .prepare(
      "INSERT INTO meta (key, value) VALUES ('estop', ?) ON CONFLICT(key) DO UPDATE SET value = ?",
    )
    .bind(JSON.stringify(state), JSON.stringify(state))
    .run();
}

/**
 * Create a task from a validated request. Category comes from the catalog —
 * never from input. SENSITIVE tasks get an approval row bound to the exact
 * action+params and start in WAITING_FOR_APPROVAL; everything else starts
 * QUEUED (or WAITING_FOR_DEVICE when no device is paired).
 */
async function createTask(
  env: Env,
  req: { action: string; params: Record<string, unknown> },
  requestedBy: string,
  chatId: number,
  reason?: string,
): Promise<{ ok: true; task_id: string; status: TaskStatus; approval?: string } | { ok: false; error: string }> {
  const v = validateTaskRequest(req);
  if (!v.ok) return { ok: false, error: v.error };

  const estop = await getEstop(env);
  if (estop.active) {
    return { ok: false, error: "emergency stop is active — /estop off before queueing new work" };
  }

  const device = await env.DB
    .prepare("SELECT id FROM devices WHERE status = 'active' ORDER BY last_seen_at DESC LIMIT 1")
    .first<{ id: string }>();
  const category = v.action.category;
  const sensitive = category === "SENSITIVE";
  const now = Date.now();
  const status: TaskStatus = sensitive
    ? "WAITING_FOR_APPROVAL"
    : device
      ? "QUEUED"
      : "WAITING_FOR_DEVICE";

  const taskId = await nextId(env.DB, "task");
  const paramsJson = canonicalJson(v.params);
  // Sensitive tasks must be decided within 30 min (approval TTL); ordinary
  // tasks get the standard 24 h window.
  const finalExpires = sensitive
    ? new Date(now + APPROVAL_TTL_MS).toISOString()
    : taskExpiry(category, now);

  await env.DB
    .prepare(
      `INSERT INTO tasks (id, device_id, action, params_json, category, status, reason, requested_by, chat_id, created_at, updated_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      taskId,
      device?.id ?? null,
      v.action.name,
      paramsJson,
      category,
      status,
      reason ?? null,
      requestedBy,
      chatId,
      new Date(now).toISOString(),
      new Date(now).toISOString(),
      finalExpires,
    )
    .run();

  let approvalPromptText: string | undefined;
  if (sensitive) {
    const aprId = await nextId(env.DB, "apr");
    await env.DB
      .prepare(
        `INSERT INTO approvals (id, task_id, status, action, params_json, requested_at, expires_at)
         VALUES (?, ?, 'pending', ?, ?, ?, ?)`,
      )
      .bind(aprId, taskId, v.action.name, paramsJson, new Date(now).toISOString(), finalExpires)
      .run();
    approvalPromptText = approvalPrompt({
      id: taskId,
      action: v.action.name,
      params_json: paramsJson,
      reason: reason ?? null,
      expires_at: finalExpires,
    });
  }

  await audit(env, requestedBy, "task_created", taskId, device?.id, `${category}/${v.action.name} → ${status}`);
  return { ok: true, task_id: taskId, status, ...(approvalPromptText ? { approval: approvalPromptText } : {}) };
}

/** Claim due tasks for a device: QUEUED/WAITING_FOR_DEVICE → RUNNING (atomic per task). */
async function claimTasks(env: Env, deviceId: string, limit = 5): Promise<Array<{ id: string; action: string; params_json: string }>> {
  const estop = await getEstop(env);
  if (dispatchBlocked(estop, "RUNNING")) return [];
  const now = Date.now();
  const due = await env.DB
    .prepare(
      `SELECT id, action, params_json FROM tasks
       WHERE status IN ('QUEUED', 'WAITING_FOR_DEVICE') AND (device_id IS NULL OR device_id = ?) AND expires_at > ?
       ORDER BY created_at ASC LIMIT ?`,
    )
    .bind(deviceId, new Date(now).toISOString(), limit)
    .all<{ id: string; action: string; params_json: string }>();
  const claimed: Array<{ id: string; action: string; params_json: string }> = [];
  for (const t of due.results ?? []) {
    // Atomic claim: only one writer wins the transition edge.
    const res = await env.DB
      .prepare(
        "UPDATE tasks SET status = 'RUNNING', claimed_at = ?, updated_at = ?, attempts = attempts + 1, device_id = ? WHERE id = ? AND status IN ('QUEUED', 'WAITING_FOR_DEVICE')",
      )
      .bind(new Date(now).toISOString(), new Date(now).toISOString(), deviceId, t.id)
      .run();
    if (res.meta.changes > 0) {
      claimed.push(t);
      await audit(env, `device:${deviceId}`, "task_claimed", t.id, deviceId);
    }
  }
  return claimed;
}

/**
 * Dead-daemon recovery: a RUNNING task whose claim is stale (no completion)
 * goes back to QUEUED for retry, or FAILED after max attempts. Called on
 * every poll so a crashed agent never wedges the ledger.
 */
async function recoverStaleClaims(env: Env): Promise<void> {
  const cutoff = new Date(Date.now() - 2 * 60 * 1000).toISOString(); // 2 min stale window
  const stale = await env.DB
    .prepare("SELECT id, attempts FROM tasks WHERE status = 'RUNNING' AND claimed_at < ?")
    .bind(cutoff)
    .all<{ id: string; attempts: number }>();
  for (const t of stale.results ?? []) {
    if (t.attempts >= 3) {
      await env.DB
        .prepare("UPDATE tasks SET status = 'FAILED', error = 'agent stopped responding (3 attempts)', updated_at = ? WHERE id = ? AND status = 'RUNNING'")
        .bind(new Date().toISOString(), t.id)
        .run();
      await audit(env, "system", "task_failed", t.id, undefined, "stale claim, attempts exhausted");
    } else {
      await env.DB
        .prepare("UPDATE tasks SET status = 'QUEUED', claimed_at = NULL, updated_at = ? WHERE id = ? AND status = 'RUNNING'")
        .bind(new Date().toISOString(), t.id)
        .run();
      await audit(env, "system", "task_requeued", t.id, undefined, "stale claim, retry");
    }
  }
}

/** RUNNING → VERIFYING → COMPLETED/FAILED. Never COMPLETED without verify. */
async function completeTask(
  env: Env,
  taskId: string,
  deviceId: string,
  result: unknown,
): Promise<{ ok: boolean; status: TaskStatus; detail: string }> {
  const task = await env.DB
    .prepare("SELECT id, action, params_json, category, status, device_id FROM tasks WHERE id = ?")
    .bind(taskId)
    .first<{ id: string; action: string; params_json: string; category: string; status: TaskStatus; device_id: string | null }>();
  if (!task) return { ok: false, status: "FAILED", detail: "unknown task" };
  if (task.device_id !== deviceId) return { ok: false, status: task.status, detail: "task not owned by this device" };
  if (isTerminal(task.status)) {
    // Idempotent replay: report current state, never re-transition.
    return { ok: true, status: task.status, detail: `already ${task.status} (replay ignored)` };
  }
  if (task.status !== "RUNNING" && task.status !== "VERIFYING") {
    return { ok: false, status: task.status, detail: `task is ${task.status}, not RUNNING` };
  }

  const now = new Date().toISOString();
  await env.DB
    .prepare("UPDATE tasks SET status = 'VERIFYING', result_json = ?, updated_at = ? WHERE id = ? AND status IN ('RUNNING','VERIFYING')")
    .bind(JSON.stringify(result ?? null), now, taskId)
    .run();

  const action = ACTIONS[task.action];
  let params: Record<string, unknown> = {};
  try {
    params = JSON.parse(task.params_json) as Record<string, unknown>;
  } catch { /* validated at creation; fall back to {} */ }
  const outcome = action ? verifyCompletion(action, params, result) : { verified: false, detail: "unknown action" };

  const finalStatus: TaskStatus = outcome.verified ? "COMPLETED" : "FAILED";
  if (!canTransition("VERIFYING", finalStatus)) return { ok: false, status: "FAILED", detail: "illegal transition" };
  await env.DB
    .prepare("UPDATE tasks SET status = ?, error = ?, completed_at = ?, updated_at = ? WHERE id = ? AND status = 'VERIFYING'")
    .bind(finalStatus, outcome.verified ? null : outcome.detail, now, now, taskId)
    .run();
  await audit(env, `device:${deviceId}`, outcome.verified ? "task_completed" : "task_failed", taskId, deviceId, outcome.detail);
  return { ok: outcome.verified, status: finalStatus, detail: outcome.detail };
}

/** Human-readable ledger line for /tasks and get_task. */
async function taskLine(env: Env, taskId: string): Promise<string> {
  const t = await env.DB
    .prepare("SELECT id, action, category, status, reason, error, result_json, created_at, expires_at FROM tasks WHERE id = ?")
    .bind(taskId)
    .first<{
      id: string; action: string; category: string; status: TaskStatus;
      reason: string | null; error: string | null; result_json: string | null;
      created_at: string; expires_at: string;
    }>();
  if (!t) return `No task ${taskId}.`;
  const lines = [
    `${t.id} · ${t.status} · ${t.category}/${t.action}`,
    `created ${t.created_at} · expires ${t.expires_at}`,
  ];
  if (t.reason) lines.push(`reason: ${t.reason}`);
  if (t.error) lines.push(`error: ${t.error}`);
  if (t.status === "COMPLETED" && t.result_json) {
    lines.push(`result: ${t.result_json.slice(0, 300)}`);
  }
  if (t.status === "WAITING_FOR_APPROVAL") lines.push(`decision: /approve ${t.id} or /deny ${t.id}`);
  return lines.join("\n");
}

/** Approve/deny: single-use, bound to exact action+params, never expires silently. */
async function decideApproval(
  env: Env,
  taskId: string,
  decision: "approved" | "denied",
  actor: string,
): Promise<{ ok: boolean; message: string }> {
  const task = await env.DB
    .prepare("SELECT id, action, params_json, status, chat_id FROM tasks WHERE id = ?")
    .bind(taskId)
    .first<{ id: string; action: string; params_json: string; status: TaskStatus; chat_id: number | null }>();
  if (!task) return { ok: false, message: `No task ${taskId}.` };
  if (task.status !== "WAITING_FOR_APPROVAL") {
    return { ok: false, message: `${taskId} is ${task.status} — nothing to decide.` };
  }
  const apr = await env.DB
    .prepare("SELECT id, status, action, params_json, expires_at FROM approvals WHERE task_id = ?")
    .bind(taskId)
    .first<{ id: string; status: string; action: string; params_json: string; expires_at: string }>();
  if (!apr) return { ok: false, message: `No approval on record for ${taskId}.` };
  if (apr.status !== "pending") return { ok: false, message: `Approval already ${apr.status} (single-use).` };
  if (isExpired(apr.expires_at, Date.now())) {
    await env.DB.prepare("UPDATE approvals SET status = 'expired', decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'")
      .bind(new Date().toISOString(), actor, apr.id).run();
    await env.DB.prepare("UPDATE tasks SET status = 'EXPIRED', error = 'approval expired', updated_at = ? WHERE id = ? AND status = 'WAITING_FOR_APPROVAL'")
      .bind(new Date().toISOString(), taskId).run();
    await audit(env, actor, "approval_expired", taskId, undefined, apr.expires_at);
    return { ok: false, message: `Approval for ${taskId} expired at ${apr.expires_at} — task marked EXPIRED.` };
  }
  // Binding: approval must match the task byte-for-byte on action+params.
  if (!approvalMatchesTask(apr, task)) {
    await audit(env, actor, "approval_binding_mismatch", taskId, undefined, "approval does not match task — refused");
    return { ok: false, message: `Refused: approval binding mismatch on ${taskId}.` };
  }

  const now = new Date().toISOString();
  // Single-use: flip pending → decided atomically.
  const res = await env.DB
    .prepare("UPDATE approvals SET status = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'")
    .bind(decision, now, actor, apr.id)
    .run();
  if (res.meta.changes === 0) return { ok: false, message: "Approval already decided (race)." };

  if (decision === "approved") {
    const device = await env.DB
      .prepare("SELECT id FROM devices WHERE status = 'active' ORDER BY last_seen_at DESC LIMIT 1")
      .first<{ id: string }>();
    await env.DB
      .prepare("UPDATE tasks SET status = ?, device_id = ?, updated_at = ? WHERE id = ? AND status = 'WAITING_FOR_APPROVAL'")
      .bind(device ? "QUEUED" : "WAITING_FOR_DEVICE", device?.id ?? null, now, taskId)
      .run();
    await audit(env, actor, "approved", taskId, device?.id, `${task.action} ${task.params_json.slice(0, 200)}`);
    return { ok: true, message: `Approved ${taskId} (${task.action}) — it will run on the next device poll.` };
  }
  await env.DB
    .prepare("UPDATE tasks SET status = 'CANCELLED', error = 'denied by user', updated_at = ? WHERE id = ? AND status = 'WAITING_FOR_APPROVAL'")
    .bind(now, taskId)
    .run();
  await audit(env, actor, "denied", taskId, undefined, `${task.action} ${task.params_json.slice(0, 200)}`);
  return { ok: true, message: `Denied ${taskId} (${task.action}) — task cancelled.` };
}

// ---------- Watchtower engine (ORBIT 4.0 Phase 4) ----------

interface MonitorRow {
  id: string;
  chat_id: number;
  type: MonitorType;
  target: string;
  config_json: string;
  status: string;
  interval_m: number;
  last_hash: string | null;
  last_state_json: string | null;
  last_alert_at: string | null;
  last_check_at: string | null;
  fail_streak: number;
  // Stage 8 (migration 0019): incident state — alerting throttle only;
  // checks never stop (D7).
  incident_state: string;
  incident_alerted_at: string | null;
  last_error_detail: string | null;
  recovery_notified: number;
}

// NOTE: must wrap fetch — passing the bare `fetch` reference breaks its
// `this` binding in the Workers runtime ("Illegal invocation").
// ORBIT 6.0 Stage 9: dohResolve now comes from the shared http.ts.
const WATCH_DEPS: CheckDeps = {
  fetchFn: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
  dohResolve,
};

/** Watchtower deps + the repo-scoped GitHub token (Stage 8 root cause:
 *  unauthenticated api.github.com = the shared 60 req/hr quota → 403s). */
function watchDeps(env: Env): CheckDeps {
  return env.GITHUB_TOKEN ? { ...WATCH_DEPS, githubToken: env.GITHUB_TOKEN } : WATCH_DEPS;
}

function buildWatchReport(outcome: CheckOutcome, announced: boolean, config: MonitorConfig): string {
  switch (outcome.kind) {
    case "baseline":
      return `BASELINE recorded (${outcome.detail}) — silent; alerts start on the first real change.`;
    case "unchanged":
      return `OK — no change (${outcome.detail}).`;
    case "changed":
      return announced
        ? `CHANGED — ${outcome.detail} · alert sent.`
        : `CHANGED — ${outcome.detail} · alert suppressed by cooldown (${config.cooldown_m ?? DEFAULT_COOLDOWN_M}m).`;
    case "error":
      return announced
        ? `ERROR — ${outcome.detail} · failure alert sent.`
        : `ERROR — ${outcome.detail} · silent (failure alerts start at the 2nd consecutive one).`;
  }
}

/**
 * Run ONE monitor check end-to-end: decide (pure), persist state per the
 * dedup/cooldown rules INCLUDING the Stage 8 incident columns, record the
 * run, and produce any notifications. Used by both the cron sweep and
 * `/watch test`.
 *
 * opts.send=false persists and decides but returns the alert texts instead
 * of sending them — the sweep then groups them (D7) before delivery.
 */
async function runOneMonitorCheck(
  env: Env,
  m: MonitorRow,
  now: number,
  deps: CheckDeps,
  opts: { send?: boolean } = {},
): Promise<{ outcome: CheckOutcome; announced: boolean; report: string; alerts: PendingWatchAlert[] }> {
  const send = opts.send !== false;
  let config: MonitorConfig = {};
  try {
    config = JSON.parse(m.config_json || "{}") as MonitorConfig;
  } catch { /* treat as {} */ }
  const outcome = await runMonitorCheck(
    {
      type: m.type,
      target: m.target,
      config,
      last_hash: m.last_hash,
      last_alert_at: m.last_alert_at,
      now,
      fail_streak: m.fail_streak,
      incident_alerted_at: m.incident_alerted_at,
    },
    deps,
  );
  const iso = new Date(now).toISOString();
  const incidentState = (m.incident_state ?? "ok") as "ok" | "failing" | "rate_limited";
  const alerts: PendingWatchAlert[] = [];
  let announced = false;
  let recoveryNotified = !!m.recovery_notified;

  // Success paths return incident_state to 'ok' and may fire the SINGLE
  // recovery notice for an announced incident (D7). Blips and rate limits
  // recover silently. incident_alerted_at clears so a future incident can
  // open its own one-shot alert.
  const recovery = decideRecovery({
    current: incidentState,
    alertedAt: m.incident_alerted_at,
    recoveryNotified: !!m.recovery_notified,
  });
  if (recovery.notify) recoveryNotified = true;
  const successCols = ", incident_state = 'ok', incident_alerted_at = NULL, recovery_notified = ?";
  const successVal = recoveryNotified ? 1 : 0;

  if (outcome.kind === "baseline") {
    await env.DB
      .prepare(
        `UPDATE monitors SET last_hash = ?, last_state_json = ?, last_check_at = ?, fail_streak = 0${successCols}, updated_at = ? WHERE id = ?`,
      )
      .bind(outcome.hash, JSON.stringify(outcome.state), iso, successVal, iso, m.id)
      .run();
  } else if (outcome.kind === "unchanged") {
    await env.DB
      .prepare(`UPDATE monitors SET last_check_at = ?, fail_streak = 0${successCols}, updated_at = ? WHERE id = ?`)
      .bind(iso, successVal, iso, m.id)
      .run();
  } else if (outcome.kind === "changed") {
    if (outcome.announce) {
      await env.DB
        .prepare(
          `UPDATE monitors SET last_hash = ?, last_state_json = ?, last_check_at = ?, last_alert_at = ?, fail_streak = 0${successCols}, updated_at = ? WHERE id = ?`,
        )
        .bind(outcome.hash, JSON.stringify(outcome.state), iso, iso, successVal, iso, m.id)
        .run();
      announced = true;
      const text = formatWatchAlert(m, "changed", outcome.detail);
      alerts.push({ id: m.id, type: m.type, target: m.target, kind: "changed", text });
      if (send) await sendText(env, m.chat_id, text);
    } else {
      // Keep the OLD hash: the change must still be detectable after the
      // cooldown expires (otherwise a suppressed change is lost forever).
      await env.DB
        .prepare(`UPDATE monitors SET last_check_at = ?, fail_streak = 0${successCols}, updated_at = ? WHERE id = ?`)
        .bind(iso, successVal, iso, m.id)
        .run();
    }
  } else {
    // Failure: streak + incident transition (Stage 8, D7).
    const streak = m.fail_streak + 1;
    const nextState = failureStateAfter(incidentState, outcome.detail);
    if (outcome.announce) {
      // The ONE incident alert — recovery_notified resets for this new
      // incident; every later failure of the incident is log-only.
      await env.DB
        .prepare(
          "UPDATE monitors SET last_check_at = ?, fail_streak = ?, last_alert_at = ?, incident_state = ?, incident_alerted_at = ?, last_error_detail = ?, recovery_notified = 0, updated_at = ? WHERE id = ?",
        )
        .bind(iso, streak, iso, nextState, iso, outcome.detail, iso, m.id)
        .run();
      announced = true;
      const text = formatWatchAlert(m, "error", outcome.detail, streak);
      alerts.push({ id: m.id, type: m.type, target: m.target, kind: "error", text });
      if (send) await sendText(env, m.chat_id, text);
    } else {
      // Log-only recurrence (or first blip / rate limit): state + detail
      // update, NO alert — this is what stops the 403 repeat loop.
      await env.DB
        .prepare(
          "UPDATE monitors SET last_check_at = ?, fail_streak = ?, incident_state = ?, last_error_detail = ?, updated_at = ? WHERE id = ?",
        )
        .bind(iso, streak, nextState, outcome.detail, iso, m.id)
        .run();
    }
  }

  if (recovery.notify) {
    const text = formatRecoveryNotice(m, m.last_error_detail);
    alerts.push({ id: m.id, type: m.type, target: m.target, kind: "recovery", text });
    if (send) await sendText(env, m.chat_id, text);
  }

  await env.DB
    .prepare("INSERT INTO watch_runs (monitor_id, checked_at, outcome, announced, detail) VALUES (?, ?, ?, ?, ?)")
    .bind(m.id, iso, outcome.kind, announced ? 1 : 0, outcome.detail)
    .run();

  const report =
    buildWatchReport(outcome, announced, config) + (recovery.notify ? " Recovery notice sent." : "");
  return { outcome, announced, report, alerts };
}

/** Cron sweep: check every due active monitor (interval-aware, bounded). */
async function handleWatchSweep(env: Env): Promise<string> {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  await env.DB
    .prepare("INSERT INTO meta (key, value) VALUES ('watchtower_last_run', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(nowIso)
    .run();
  const rows = await env.DB
    .prepare(
      "SELECT id, chat_id, type, target, config_json, status, interval_m, last_hash, last_state_json, last_alert_at, last_check_at, fail_streak, incident_state, incident_alerted_at, last_error_detail, recovery_notified FROM monitors WHERE status = 'active' ORDER BY COALESCE(last_check_at, '') ASC LIMIT 50",
    )
    .all<MonitorRow>();
  const due = (rows.results ?? [])
    .filter((m) => !m.last_check_at || now - Date.parse(m.last_check_at) >= m.interval_m * 60_000)
    .slice(0, 10); // bounded per sweep — the next tick catches the rest
  let checked = 0;
  let alerted = 0;
  let errors = 0;
  // Stage 8 (D7): checks persist + decide, but delivery is deferred so
  // same-sweep failures/recoveries collapse into one grouped message.
  const pending: PendingWatchAlert[] = [];
  for (const m of due) {
    try {
      const res = await runOneMonitorCheck(env, m, now, watchDeps(env), { send: false });
      checked++;
      if (res.announced) alerted++;
      if (res.outcome.kind === "error") errors++;
      pending.push(...res.alerts);
    } catch (e) {
      errors++;
      console.log(`watch ${m.id} crashed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // Single-user bot: every monitor belongs to the same owner chat, but
  // route by the originating monitor's chat_id anyway (never "").
  const chatById = new Map((rows.results ?? []).map((r) => [r.id, r.chat_id]));
  for (const text of composeSweepAlerts(pending)) {
    const first = pending.find((p) => text.includes(p.id)) ?? pending[0];
    const chatId = first ? chatById.get(first.id) : undefined;
    if (chatId) await sendText(env, chatId, text);
  }
  return `sweep: ${checked} checked, ${alerted} alerted, ${errors} error(s) of ${rows.results?.length ?? 0} active`;
}

// ---------- Automation engine (ORBIT 4.0 Phase 5) ----------

const DEFAULT_GH_REPO = "Aarav-coder6943/Orbit";
const GH_TIMEOUT_MS = 20_000;

interface AutoRunRow {
  id: string;
  kind: AutoKind;
  target: string;
  external_id: string | null;
  status: AutoStatus;
  conclusion: string | null;
  request_json: string;
  detail: string | null;
  chat_id: number;
  requested_by: string;
  dispatched_at: string;
  finished_at: string | null;
  updated_at: string;
}

function ghRepo(env: Env): string {
  return env.GH_REPO?.trim() || DEFAULT_GH_REPO;
}

/** GitHub API call with the Worker's token; throws on non-2xx with the reason.
 * Default headers live HERE (not in the URL builders): GitHub rejects
 * requests without a User-Agent with a plain-text 403 (verified live). */
async function githubFetch(env: Env, url: string, init: RequestInit = {}): Promise<Response> {
  if (!env.GITHUB_TOKEN) throw new Error("GitHub not configured (secret GITHUB_TOKEN missing)");
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "orbit-automation",
    "x-github-api-version": "2022-11-28",
    ...((init.headers as Record<string, string>) ?? {}),
  };
  const withAuth = withToken({ ...init, headers }, env.GITHUB_TOKEN);
  const res = await fetch(url, { ...withAuth, signal: AbortSignal.timeout(GH_TIMEOUT_MS) });
  if (!res.ok) {
    let reason = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { message?: string };
      if (body.message) reason = `${res.status}: ${body.message.slice(0, 160)}`;
    } catch { /* keep status */ }
    throw new Error(reason);
  }
  return res;
}

async function insertAutoRun(
  env: Env,
  row: Omit<AutoRunRow, "external_id" | "conclusion" | "detail" | "finished_at" | "updated_at"> & { detail?: string },
): Promise<AutoRunRow> {
  const iso = new Date().toISOString();
  await env.DB
    .prepare(
      "INSERT INTO automation_runs (id, kind, target, status, request_json, detail, chat_id, requested_by, dispatched_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(row.id, row.kind, row.target, row.status, row.request_json, row.detail ?? null, row.chat_id, row.requested_by, row.dispatched_at, iso)
    .run();
  return { ...row, external_id: null, conclusion: null, detail: row.detail ?? null, finished_at: null, updated_at: iso };
}

/**
 * The ONLY transition into a terminal state: guarded UPDATE (idempotent —
 * a race can't double-finish), then one Telegram notification + audit.
 * Returns true when this call performed the transition.
 */
async function finishAutoRun(
  env: Env,
  run: { id: string; chat_id: number; kind: AutoKind; target: string },
  status: AutoStatus,
  conclusion: string | null,
  detail: string,
): Promise<boolean> {
  const iso = new Date().toISOString();
  const res = await env.DB
    .prepare(
      "UPDATE automation_runs SET status = ?, conclusion = ?, detail = ?, finished_at = ?, updated_at = ? WHERE id = ? AND status IN ('DISPATCHED','RUNNING')",
    )
    .bind(status, conclusion, detail, iso, iso, run.id)
    .run();
  if (res.meta.changes === 0) return false; // already terminal — never notify twice

  const icon = status === "COMPLETED" ? "✅" : "❌";
  const label = run.kind === "n8n" ? `n8n /webhook/${run.target}` : run.kind === "github_event" ? `repository_dispatch ${run.target}` : `workflow ${run.target}`;
  await sendText(env, run.chat_id, `${icon} ${run.id} — ${status}\n${label}\n${detail}\n\n/auto run ${run.id}`);
  await audit(env, "system:automation", `auto_${status.toLowerCase()}`, undefined, run.id, detail.slice(0, 300));
  return true;
}

/** Resolve the GitHub run id after a dispatch (best effort, newest match). */
async function resolveGithubRunId(env: Env, run: AutoRunRow): Promise<string | null> {
  const event = run.kind === "github" ? "workflow_dispatch" : "repository_dispatch";
  const url = buildRunSearchUrl(ghRepo(env), event, run.dispatched_at);
  const res = await githubFetch(env, url);
  const body = (await res.json()) as { workflow_runs?: Array<{ id: number }> };
  const id = body.workflow_runs?.[0]?.id;
  console.log(`auto-resolve ${run.id}: url=${url} count=${body.workflow_runs?.length ?? -1} id=${id ?? "none"}`);
  if (!id) return null;
  await env.DB
    .prepare("UPDATE automation_runs SET external_id = ?, updated_at = ? WHERE id = ? AND external_id IS NULL")
    .bind(String(id), new Date().toISOString(), run.id)
    .run();
  return String(id);
}

/**
 * Poll one open GitHub run: resolve external id if needed, fetch status,
 * transition on terminal conclusions. Returns a human-readable line.
 */
async function refreshGithubRun(env: Env, run: AutoRunRow, now: number): Promise<{ line: string; finished: boolean }> {
  if (runTimedOut(run.dispatched_at, now)) {
    await finishAutoRun(env, run, "FAILED", "timeout", `no confirmation from GitHub within ${AUTO_TIMEOUT_MS / 3600_000}h`);
    return { line: "timed out — no confirmation from GitHub", finished: true };
  }
  let externalId = run.external_id;
  if (!externalId) {
    externalId = await resolveGithubRunId(env, run);
    if (!externalId) return { line: "dispatch accepted; GitHub has not created the run yet", finished: false };
  }
  const res = await githubFetch(env, buildRunStatusUrl(ghRepo(env), externalId));
  const ghRun = (await res.json()) as Record<string, unknown>;
  const mapped = mapGithubRun(ghRun);
  if (mapped.status === "COMPLETED" || mapped.status === "FAILED") {
    const finished = await finishAutoRun(env, run, mapped.status, mapped.conclusion, mapped.detail);
    return { line: mapped.detail, finished };
  }
  const iso = new Date().toISOString();
  await env.DB
    .prepare("UPDATE automation_runs SET status = ?, detail = ?, updated_at = ? WHERE id = ? AND status IN ('DISPATCHED','RUNNING')")
    .bind(mapped.status, mapped.detail, iso, run.id)
    .run();
  return { line: mapped.detail, finished: false };
}

/** Cron sweep: keep open runs moving; notify exactly once per terminal state. */
async function handleAutoSweep(env: Env): Promise<string> {
  const now = Date.now();
  const rows = await env.DB
    .prepare(
      "SELECT id, kind, target, external_id, status, conclusion, request_json, detail, chat_id, requested_by, dispatched_at, finished_at, updated_at FROM automation_runs WHERE status IN ('DISPATCHED','RUNNING') ORDER BY dispatched_at ASC LIMIT 20",
    )
    .all<AutoRunRow>();
  let finished = 0;
  let errors = 0;
  for (const run of rows.results ?? []) {
    try {
      if (run.kind === "n8n") {
        // n8n completion arrives via callback; only the timeout applies here.
        if (runTimedOut(run.dispatched_at, now)) {
          if (await finishAutoRun(env, run, "FAILED", "timeout", `no n8n callback within ${AUTO_TIMEOUT_MS / 3600_000}h`)) finished++;
        }
        continue;
      }
      const res = await refreshGithubRun(env, run, now);
      if (res.finished) finished++;
    } catch (e) {
      errors++;
      console.log(`auto ${run.id} sweep error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return `${rows.results?.length ?? 0} open, ${finished} finished, ${errors} error(s)`;
}

// ---------- Relevance profile (ORBIT 6.0 Stage 4: /profile) ----------

// Meta-stored (no migration): absent row or unparseable JSON → the seeded
// spec default. User edits overwrite; /profile reset restores the seed.
async function loadRelevanceProfile(env: Env): Promise<Profile> {
  const row = await dbTimeout(
    "profileRead",
    env.DB.prepare("SELECT value FROM meta WHERE key = 'relevance_profile'").first<{ value: string }>(),
  );
  if (!row) return DEFAULT_PROFILE;
  try {
    return parseProfile(JSON.parse(row.value)) ?? DEFAULT_PROFILE;
  } catch {
    return DEFAULT_PROFILE;
  }
}

async function saveRelevanceProfile(env: Env, p: Profile): Promise<void> {
  const json = JSON.stringify(p);
  await dbTimeout(
    "profileWrite",
    env.DB
      .prepare(
        "INSERT INTO meta (key, value) VALUES ('relevance_profile', ?) ON CONFLICT(key) DO UPDATE SET value = ?",
      )
      .bind(json, json)
      .run(),
  );
}

// ---------- Research (ORBIT 6.0 Stage 2: /research) ----------

// One /research run: rotate through 3 of 5 sources (P8 incremental), spend
// from a hard call budget, dedupe against the last 7 days (cross-source and
// cross-run), classify (verification / announcement-vs-release / unsupported
// claims), persist with provenance split (D4), then ONE model call for a
// natural takeaway — falling back to the deterministic list if it fails.
async function runResearch(env: Env, query: string): Promise<string> {
  const isUrl = /^https?:\/\//i.test(query);
  const rotRow = await dbTimeout(
    "researchRotation",
    env.DB.prepare("SELECT value FROM meta WHERE key = 'research_rotation'").first<{ value: string }>(),
  );
  let start = Number(rotRow?.value ?? 0);
  if (!Number.isFinite(start)) start = 0;

  const names = CONNECTORS.map((c) => c.name);
  const slice = isUrl ? ["rss"] : rotationSlice(names, start, 3);
  const budget = new RateBudget(4); // P8: at most 4 source calls per run
  const ctx: ConnectorContext = { deps: WATCH_DEPS, token: env.GITHUB_TOKEN, budget };

  const items: SourceItem[] = [];
  const errors: string[] = [];
  for (const name of slice) {
    if (!budget.spend()) {
      errors.push("source budget reached");
      break;
    }
    const conn = isUrl ? rssConnector : CONNECTORS.find((c) => c.name === name);
    if (!conn) continue;
    try {
      items.push(...(await conn.search(query, ctx)));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      errors.push(`${conn.name}: ${msg}`);
      console.error(`research ${conn.name}:`, msg);
    }
  }

  if (!isUrl) {
    const next = String(advanceRotation(start, names.length, 3));
    await dbTimeout(
      "researchRotationWrite",
      env.DB
        .prepare(
          "INSERT INTO meta (key, value) VALUES ('research_rotation', ?) ON CONFLICT(key) DO UPDATE SET value = ?",
        )
        .bind(next, next)
        .run(),
    );
  }

  const now = new Date().toISOString();
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();

  // Normalize → dedupe: DB window (cross-run) + within this run (cross-source).
  const fresh: Array<{ item: SourceItem; canonical: string; hash: string }> = [];
  let skipped = 0;
  for (const it of items) {
    if (!it.title || !it.url) continue;
    const canonical = canonicalUrl(it.url);
    const hash = await contentHash(it.title);
    const dup = await dbTimeout("researchDup", findDuplicate(env.DB, canonical, hash, it.title, since));
    if (dup) {
      skipped++;
      continue;
    }
    if (
      fresh.some(
        (f) => f.hash === hash || f.canonical === canonical || titlesSimilar(f.item.title, it.title),
      )
    ) {
      skipped++;
      continue;
    }
    fresh.push({ item: it, canonical, hash });
  }

  if (!fresh.length) {
    const tail = errors.length ? `\nSome sources failed: ${errors.join("; ")}` : "";
    return (
      `${isUrl ? `Research: ${query}` : `Research: "${query}"`}\n` +
      `Nothing new this time (0 new · ${skipped} duplicate${skipped === 1 ? "" : "s"} skipped).${tail}`
    );
  }

  // Classify per story cluster (multi-source compare → verification).
  const clusters = clusterItems(fresh.map((f) => f.item));
  const verify = new Map<SourceItem, ReturnType<typeof classifyVerification>>();
  for (const c of clusters) {
    const v = classifyVerification(c);
    for (const x of c) verify.set(x, v);
  }

  const inserted: typeof fresh = [];
  for (const f of fresh.slice(0, 8)) {
    const id = await dbTimeout("discoveryId", nextId(env.DB, "discovery"));
    if (!id) {
      errors.push("db timeout allocating discovery id");
      break;
    }
    const it = f.item;
    const claims = findUnsupportedClaims(it.excerpt || it.title);
    const ok = await dbTimeout(
      "discoveryInsert",
      insertDiscovery(env.DB, {
        id,
        url: it.url, // verbatim original (D4/P9)
        urlCanonical: f.canonical,
        title: it.title,
        publishedAt: it.publishedAt, // exactly what the source gave (null = none)
        discoveredAt: now,
        category: categorizeTopic(`${it.title} ${it.excerpt}`),
        sourceName: it.sourceName,
        extract: it.excerpt,
        contentHash: f.hash,
        verification: verify.get(it) ?? "single_source",
        stage: classifyStage(it.title, it.excerpt),
        flags: claims.length ? claims : null,
      }),
    );
    if (ok === null) {
      errors.push("db timeout saving a discovery");
      break;
    }
    if (ok) inserted.push(f);
    else skipped++; // UNIQUE content_hash race
  }

  const header = isUrl ? `Research: ${query}` : `Research: "${query}"`;
  if (!inserted.length) {
    const tail = errors.length ? `\nSome sources failed: ${errors.join("; ")}` : "";
    return `${header}\nNothing new this time (${skipped} duplicate${skipped === 1 ? "" : "s"} skipped).${tail}`;
  }

  // One model call for the natural takeaway; fenced source blocks only (D8).
  let takeaway = "";
  try {
    const prompt = buildResearchPrompt(
      query,
      inserted.map((f) => ({
        title: f.item.title,
        url: f.item.url,
        sourceName: f.item.sourceName,
        publishedAt: f.item.publishedAt,
        excerpt: f.item.excerpt,
      })),
    );
    const resp = await callLLM(
      env,
      [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ],
      undefined,
      CRON_MAX_TOKENS,
    );
    const t = resp.choices?.[0]?.message?.content?.trim();
    if (t) takeaway = t;
  } catch (e) {
    console.error("research summary failed (falling back to list):", e);
  }

  const lines: string[] = [
    header,
    `${inserted.length} new · ${skipped} duplicate${skipped === 1 ? "" : "s"} skipped · sources: ${slice.join(", ")}`,
    "",
  ];
  if (takeaway) lines.push(takeaway, "");
  for (const f of inserted) {
    const it = f.item;
    const v = verify.get(it) ?? "single_source";
    const stage = classifyStage(it.title, it.excerpt);
    const date = it.publishedAt ? it.publishedAt.slice(0, 10) : "date n/a";
    lines.push(`· [${v} · ${stage}] ${it.title}`);
    lines.push(`  ${it.sourceName} · ${date} · ${it.url}`);
    const claims = findUnsupportedClaims(it.excerpt || it.title);
    if (claims.length) lines.push(`  ⚠ unsupported claim: "${claims[0].slice(0, 120)}"`);
  }
  if (errors.length) lines.push("", `Some sources failed: ${errors.join("; ")}`);
  return lines.join("\n");
}

// ---------- Open-source radar (ORBIT 6.0 Stage 3: /radar) ----------

// One radar sweep: 6 collectors behind a hard budget, in-run dedupe,
// recency+relevance ranking (never popularity), contributor enrichment for
// the top GitHub items, then ONE extraction call for the narrative evidence
// fields — parse failure degrades to all-"unknown", never a guess.
async function runRadar(env: Env, topic: string): Promise<string> {
  const budget = new RateBudget(10); // 6 collectors + <=2 release feeds + <=2 contributor calls
  const ctx: ConnectorContext = { deps: WATCH_DEPS, token: env.GITHUB_TOKEN, budget };
  const { items, errors } = await runRadarCollectors(topic, ctx);

  // In-run dedupe (same URL collected by two connectors).
  const seen = new Set<string>();
  const unique = items.filter((it) => {
    const key = it.url.replace(/[#?].*$/, "").toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const ranked = rankItems(unique, topic, Date.now()).slice(0, 6);

  // Contributor counts only for the top GitHub projects, budget permitting.
  for (const it of ranked) {
    if (it.kind !== "new-project" || !/^[^/\s]+\/[^/\s]+$/.test(it.name)) continue;
    if (budget.remaining <= 2) break;
    if (!budget.spend()) break;
    const n = await collectContributorCount(it.name, ctx);
    if (n != null) it.contributorCount = n;
  }

  // One extraction call for docs/hardware/pricing/limitations (D8 fences).
  let extracted: Record<number, Partial<Record<NarrativeField, string>>> = {};
  if (ranked.length) {
    try {
      const prompt = buildEvidencePrompt(ranked);
      const resp = await callLLM(
        env,
        [
          { role: "system", content: prompt.system },
          { role: "user", content: prompt.user },
        ],
        undefined,
        CRON_MAX_TOKENS,
      );
      const t = resp.choices?.[0]?.message?.content ?? "";
      if (t) extracted = parseEvidenceResponse(t, ranked.length);
    } catch (e) {
      console.error("radar evidence extraction failed (fields stay unknown):", e);
    }
  }

  const evidence = new Map<string, Evidence>();
  for (const [i, it] of ranked.entries()) {
    evidence.set(it.url, buildEvidence(it, extracted[i]));
  }

  // Stage 5 write path: persist the sweep to discovery memory (P9), with
  // the same cross-run dedupe /research uses. A storage failure is logged
  // and never blocks the reply.
  const nowIso = new Date().toISOString();
  const sinceIso = new Date(Date.now() - 7 * 86_400_000).toISOString();
  for (const it of ranked) {
    try {
      const canonical = canonicalUrl(it.url);
      const hash = await contentHash(it.name);
      const dup = await dbTimeout(
        "radarDup",
        findDuplicate(env.DB, canonical, hash, it.name, sinceIso),
      );
      if (dup) continue;
      const id = await dbTimeout("radarId", nextId(env.DB, "discovery"));
      if (!id) break;
      await dbTimeout(
        "radarInsert",
        insertDiscovery(env.DB, {
          id,
          url: it.url,
          urlCanonical: canonical,
          title: it.name,
          publishedAt: it.publishedAt,
          discoveredAt: nowIso,
          category: categorizeTopic(`${it.name} ${it.excerpt}`),
          sourceName: it.sourceName,
          extract: it.excerpt,
          contentHash: hash,
          verification: "single_source", // radar sees one source per item
          stage: classifyStage(it.name, it.excerpt),
          flags: null,
        }),
      );
    } catch (e) {
      console.error("radar persist:", e instanceof Error ? e.message : e);
    }
  }

  return formatRadar(ranked, evidence, topic, errors);
}

// ---------- Daily briefing (cron) ----------

// Cron idempotency (P3): claim/finish/fail now live in ./cronruns — ORBIT
// 6.0 Stage 0: failures RECORD `failed: …` instead of deleting the claim,
// so a missed briefing/discovery is visible in cron_runs after the fact
// (the old releaseRun() deleted the row, which hid Dec 20/21/24/25 failures).

/** /schedule — deterministic day view + routines + upcoming exceptions + mode. */
async function scheduleOverview(env: Env): Promise<string> {
  const day = todayIST();
  const schedules = await loadSchedules(env.DB, "active");
  const exceptions = await loadExceptions(env.DB, day, addDays(day, 14));
  const modes = await loadModes(env.DB);

  const lines: string[] = [];
  lines.push(composeDay(schedules, exceptions, modes, day));

  // Phase 4: due-today reminders ride along with the day view (home chat).
  const home = await env.DB.prepare("SELECT value FROM meta WHERE key = 'home_chat'").first<{ value: string }>();
  if (home) {
    const remBlock = formatUpcomingReminders(await upcomingReminderRows(env.DB, Number(home.value), day), Date.now());
    if (remBlock) lines.push("", remBlock);
  }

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

// ---------- Mission Control data loaders (Phases 2-4) ----------

interface FocusData {
  focus: ReturnType<typeof rankFocus>;
  overdue: { id: string; body: string; due_date: string }[];
  dueToday: { id: string; body: string; due_date: string }[];
  stalledProjects: { id: string; body: string; stalled_days: number }[];
  projectViews: {
    id: string;
    body: string;
    status: string;
    stalled_days: number;
    openCommitments: number;
    dueSoon: string | null;
  }[];
  memoryCount: number;
  decisionsDue: number;
  records: RecordRow[];
}

async function loadFocusData(env: Env, day: string): Promise<FocusData> {
  const rows = await env.DB
    .prepare(
      `SELECT id, kind, body, due_date, status, importance, effort_minutes, postpone_cost, depends_on,
              priority_score, updated_at
       FROM records WHERE status = 'active' AND kind IN ('commitment', 'project')
       ORDER BY created_at DESC LIMIT 40`,
    )
    .all<RecordRow>();
  const records = rows.results ?? [];

  const projects: ProjectInfo[] = records
    .filter((r) => r.kind === "project")
    .map((r) => ({
      id: r.id,
      body: r.body,
      active: r.status === "active",
      stalled_days: Math.max(0, Math.floor((Date.now() - Date.parse(r.updated_at)) / 86_400_000)),
    }));
  const commitments = records.filter((r) => r.kind === "commitment");
  const focus = rankFocus(commitments, projects, day);

  const overdue = commitments
    .filter((r) => r.due_date && r.due_date < day)
    .sort((a, b) => (a.due_date! < b.due_date! ? -1 : 1))
    .map((r) => ({ id: r.id, body: r.body, due_date: r.due_date! }));
  const dueToday = commitments
    .filter((r) => r.due_date === day)
    .map((r) => ({ id: r.id, body: r.body, due_date: r.due_date! }));

  const projectViews = projects.map((p) => {
    const linked = commitments.filter((c) => c.depends_on === p.id);
    const dues = linked.map((c) => c.due_date).filter((d): d is string => !!d).sort();
    return {
      id: p.id,
      body: p.body,
      status: p.active ? "active" : "inactive",
      stalled_days: p.stalled_days,
      openCommitments: linked.length,
      dueSoon: dues[0] ?? null,
    };
  });
  const stalledProjects = projectViews
    .filter((p) => p.status === "active" && p.stalled_days > 7)
    .map((p) => ({ id: p.id, body: p.body, stalled_days: p.stalled_days }));

  const memCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM memory WHERE status = 'active'").first<{ n: number }>();
  const decCount = await env.DB
    .prepare("SELECT COUNT(*) AS n FROM decisions WHERE outcome IS NULL AND review_on IS NOT NULL AND review_on <= ?")
    .bind(day)
    .first<{ n: number }>();

  return {
    focus,
    overdue,
    dueToday,
    stalledProjects,
    projectViews,
    memoryCount: memCount?.n ?? 0,
    decisionsDue: decCount?.n ?? 0,
    records,
  };
}

/** Shared day context for views: schedules + exceptions + modes. */
async function dayContext(env: Env, day: string) {
  const [schedules, exceptions, modes] = await Promise.all([
    loadSchedules(env.DB, "active"),
    loadExceptions(env.DB, day, addDays(day, 14)),
    loadModes(env.DB),
  ]);
  return { schedules, exceptions, modes, dayBlock: composeDay(schedules, exceptions, modes, day) };
}

async function missionControlView(env: Env, command: string, chatId?: number): Promise<string> {
  const day = todayIST();
  const data = await loadFocusData(env, day);
  const ctx = await dayContext(env, day);

  // Phase 4: due-today reminders on the day-shaped views. chatId comes from
  // the command/callback; internal debug calls fall back to the home chat.
  const remFor = async (): Promise<string> => {
    let cid = chatId;
    if (!cid) {
      const home = await env.DB.prepare("SELECT value FROM meta WHERE key = 'home_chat'").first<{ value: string }>();
      cid = home ? Number(home.value) : 0;
    }
    if (!cid) return "";
    return formatUpcomingReminders(await upcomingReminderRows(env.DB, cid, day), Date.now());
  };

  if (command === "focus") {
    return `Focus — ${day}\n\n${focusLines(data.focus, 5, 3)}`;
  }
  if (command === "status") {
    return composeStatus({
      day,
      dayBlock: ctx.dayBlock,
      focus: data.focus,
      overdue: data.overdue,
      decisionsDue: data.decisionsDue,
      stalledProjects: data.stalledProjects,
      memoryCount: data.memoryCount,
      reminders: await remFor(),
    });
  }
  if (command === "today") {
    return composeToday({ day, dayBlock: ctx.dayBlock, dueToday: data.dueToday, focus: data.focus, reminders: await remFor() });
  }
  if (command === "week") {
    const due = await env.DB
      .prepare("SELECT id, body, due_date FROM records WHERE kind = 'commitment' AND due_date IS NOT NULL AND status = 'active' AND due_date >= ? AND due_date <= ? ORDER BY due_date")
      .bind(day, addDays(day, 7))
      .all<{ id: string; body: string; due_date: string }>();
    return composeWeek(ctx.schedules, ctx.exceptions, ctx.modes, due.results ?? [], day);
  }
  // projects — upgraded view: health, honest progress, next action
  return projectSummaries(env, day);
}

async function memoryOverview(env: Env): Promise<string> {
  const rows = await env.DB
    .prepare("SELECT id, kind, content, corrected_from, updated_at FROM memory WHERE status = 'active' ORDER BY kind, updated_at DESC LIMIT 50")
    .all<{ id: string; kind: string; content: string; corrected_from: string | null; updated_at: string }>();
  const list = rows.results ?? [];
  if (!list.length) return "Memory is empty — tell me a preference or fact and I'll remember it.";
  const byKind = { fact: [], assumption: [], suggestion: [] } as Record<string, typeof list>;
  for (const r of list) (byKind[r.kind] ??= []).push(r);
  const lines: string[] = ["Memory (say 'correct <id> ...' or 'forget <id>' to change):"];
  for (const kind of ["fact", "assumption", "suggestion"] as const) {
    if (!byKind[kind]?.length) continue;
    lines.push("", `${kind.toUpperCase()}S:`);
    for (const r of byKind[kind]) {
      lines.push(`- ${r.id}: ${r.content}${r.corrected_from ? ` (corrected ${r.updated_at.slice(0, 10)})` : ""}`);
    }
  }
  return lines.join("\n");
}

async function reviewOverview(env: Env): Promise<string> {
  const day = todayIST();
  const due = await env.DB
    .prepare(
      "SELECT id, decided_on, decision, rationale, expected, review_on FROM decisions WHERE outcome IS NULL AND review_on <= ? ORDER BY review_on ASC LIMIT 10",
    )
    .bind(day)
    .all<{ id: string; decided_on: string; decision: string; rationale: string | null; expected: string | null; review_on: string }>();
  const recent = await env.DB
    .prepare(
      "SELECT id, decided_on, decision, outcome, reviewed_at FROM decisions WHERE reviewed_at IS NOT NULL ORDER BY reviewed_at DESC LIMIT 5",
    )
    .all<{ id: string; decided_on: string; decision: string; outcome: string; reviewed_at: string }>();

  const lines: string[] = [`Decision review — ${day}`];
  const dueList = due.results ?? [];
  if (dueList.length) {
    lines.push("", "Due for review:");
    for (const d of dueList) {
      lines.push(`- ${d.id} (${d.decided_on}): ${d.decision}`);
      if (d.rationale) lines.push(`  why: ${d.rationale}`);
      if (d.expected) lines.push(`  expected: ${d.expected}`);
      lines.push(`  → tell me the outcome and I'll record it`);
    }
  } else {
    lines.push("", "No decisions due for review.");
  }
  const recentList = recent.results ?? [];
  if (recentList.length) {
    lines.push("", "Recently reviewed:");
    for (const d of recentList) lines.push(`- ${d.id}: ${d.decision} → ${d.outcome}`);
  }
  const openCount = await env.DB
    .prepare("SELECT COUNT(*) AS n FROM decisions WHERE outcome IS NULL")
    .first<{ n: number }>();
  lines.push("", `Open decisions: ${openCount?.n ?? 0} (log new ones by telling me a decision)`);
  return lines.join("\n");
}

// ---------- Day planner store (v3 Phase 1; pure logic in planner.ts) ----------

interface PlanRow {
  id: string;
  date: string;
  version: number;
  status: string;
  reason: string | null;
  window_start: string | null;
  window_end: string | null;
  notes: string | null;
  source: string;
  created_at: string;
}

interface PlanItemRow {
  id: number;
  plan_id: string;
  seq: number;
  kind: "task" | "fixed";
  record_id: string | null;
  title: string;
  start_time: string | null;
  end_time: string | null;
  effort_minutes: number | null;
  priority: number | null;
  band: string | null;
  status: string;
  note: string | null;
}

async function loadActivePlan(db: D1Database, date: string): Promise<PlanRow | null> {
  return db
    .prepare("SELECT * FROM plans WHERE date = ? AND status = 'active'")
    .bind(date)
    .first<PlanRow>();
}

async function loadPlanItems(db: D1Database, planId: string): Promise<PlanItemRow[]> {
  const rows = await db
    .prepare("SELECT * FROM plan_items WHERE plan_id = ? ORDER BY seq ASC")
    .bind(planId)
    .all<PlanItemRow>();
  return rows.results ?? [];
}

/** Compose any date's active plan from the DB (used by /plan, get_plan, plan_day). */
async function planViewFor(env: Env, date: string): Promise<string> {
  const plan = await loadActivePlan(env.DB, date);
  if (!plan) return `No plan for ${date} yet — say "Plan my day" (or use /plan).`;
  const [items, modes] = await Promise.all([loadPlanItems(env.DB, plan.id), loadModes(env.DB)]);
  const mode = activeMode(modes, date);
  return composePlanView({
    date: plan.date,
    version: plan.version,
    reason: plan.reason,
    mode: mode ? `${mode.name}${mode.ends_on ? ` (until ${mode.ends_on})` : ""}` : null,
    window: {
      start: plan.window_start ?? DEFAULT_WINDOW.start,
      end: plan.window_end ?? DEFAULT_WINDOW.end,
    },
    windowNote: "recorded at plan time",
    items: items.map((x) => ({
      kind: x.kind,
      title: x.title,
      start: x.start_time,
      end: x.end_time,
      status: x.status,
      record_id: x.record_id,
      score: x.priority,
      band: x.band,
      note: x.note,
    })),
    notes: plan.notes ? plan.notes.split("\n").filter(Boolean) : [],
  });
}

/**
 * plan_day — build or revise a day plan. Read-only over schedules/records;
 * writes only plans/plan_items. Idempotent when a plan already exists unless
 * revise=true (which supersedes the old version, never overwrites it).
 */
async function planDay(env: Env, a: Record<string, unknown>, source: string): Promise<string> {
  const date = a.date == null ? todayIST() : String(a.date);
  if (!isValidDate(date)) return "error: date must be YYYY-MM-DD";
  const revise = a.revise === true;
  const reason = a.reason != null ? String(a.reason).trim().slice(0, 200) : null;
  if (revise && !reason) return "error: revise requires a reason (what changed)";

  const fromTime = a.from_time == null ? null : isValidTime(a.from_time) ? String(a.from_time) : null;
  if (a.from_time != null && !fromTime) return "error: from_time must be HH:MM";
  const userWindow = a.window_start != null || a.window_end != null;
  if (userWindow && !isValidWindow(a.window_start, a.window_end)) {
    return "error: window_start/window_end must be HH:MM with end after start";
  }

  const prev = await loadActivePlan(env.DB, date);
  if (prev && !revise) return planViewFor(env, date); // idempotent — no duplicate versions

  // --- Read day context (read-only) ---
  const schedules = await loadSchedules(env.DB, "active");
  const exceptions = await loadExceptions(env.DB, date, date);
  const { active: activeItems } = occurrencesFor(schedules, { date, exceptions });
  const active = activeItems.map((i) => i.schedule);

  // Window precedence: user-stated > availability schedule > disclosed default.
  let window: TimeRange = DEFAULT_WINDOW;
  let windowNote = "default, no availability schedule set";
  const avail = active.find((s) => s.kind === "availability" && s.start_time && s.end_time);
  if (avail) {
    window = { start: avail.start_time!, end: avail.end_time! };
    windowNote = "from your availability schedule";
  }
  if (userWindow) {
    window = { start: String(a.window_start), end: String(a.window_end) };
    windowNote = "user-stated";
  }

  const wholeDayExc = exceptions.find((e) => e.schedule_id === null);
  const allDayFixed = active.find((s) => s.kind !== "availability" && (!s.start_time || !s.end_time));
  const allDayBlocked = !!wholeDayExc || !!allDayFixed;
  const allDayReason = wholeDayExc
    ? `day blocked: ${wholeDayExc.kind}${wholeDayExc.note ? ` — ${wholeDayExc.note}` : ""}`
    : allDayFixed
      ? `all day: ${allDayFixed.title}`
      : null;

  const fixed: TimeRange[] = active
    .filter((s) => s.kind !== "availability" && s.start_time && s.end_time)
    .map((s) => ({ start: s.start_time!, end: s.end_time! }));

  // --- Task candidates: ranked commitments; done/skipped never re-planned ---
  const fd = await loadFocusData(env, date);
  const prevItems = prev ? await loadPlanItems(env.DB, prev.id) : [];
  const closedIds = new Set(
    prevItems.filter((x) => x.kind === "task" && (x.status === "done" || x.status === "skipped") && x.record_id).map((x) => x.record_id!),
  );
  const tasks: TaskCandidate[] = fd.focus
    .filter((f) => f.record.kind === "commitment" && !closedIds.has(f.record.id))
    .map((f) => ({
      record_id: f.record.id,
      title: f.record.body,
      effort_minutes: f.record.effort_minutes,
      score: f.result.score,
      band: f.result.band,
    }));

  const plan = buildPlan({ window, fixed, allDayBlocked, allDayReason, tasks, fromTime });

  // --- Persist (append-only versioning) ---
  const maxRow = await env.DB.prepare("SELECT MAX(version) AS v FROM plans WHERE date = ?").bind(date).first<{ v: number | null }>();
  const version = (maxRow?.v ?? 0) + 1;
  const planId = await nextId(env.DB, "plan");
  const now = new Date().toISOString();
  if (prev) await env.DB.prepare("UPDATE plans SET status = 'superseded' WHERE id = ?").bind(prev.id).run();
  await env.DB
    .prepare(
      `INSERT INTO plans (id, date, version, status, reason, window_start, window_end, notes, source, created_at)
       VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
    )
    .bind(planId, date, version, revise ? reason : null, window.start, window.end, plan.assumptions.map((x) => x.note).join("\n") || null, source, now)
    .run();

  let seq = 0;
  const insertItem = async (v: {
    kind: "task" | "fixed";
    record_id: string | null;
    title: string;
    start: string | null;
    end: string | null;
    effort?: number | null;
    score?: number | null;
    band?: string | null;
    status?: string;
    note?: string | null;
  }) => {
    seq += 1;
    await env.DB
      .prepare(
        `INSERT INTO plan_items (plan_id, seq, kind, record_id, title, start_time, end_time, effort_minutes, priority, band, status, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(planId, seq, v.kind, v.record_id, v.title, v.start, v.end, v.effort ?? null, v.score ?? null, v.band ?? null, v.status ?? "pending", v.note ?? null, now, now)
      .run();
  };

  // 1) fixed schedule snapshot (chronological, all-day included)
  const fixedSorted = active
    .filter((s) => s.kind !== "availability")
    .sort((a2, b2) => (a2.start_time ?? "99:99").localeCompare(b2.start_time ?? "99:99"));
  for (const s of fixedSorted) {
    await insertItem({ kind: "fixed", record_id: s.id, title: s.title, start: s.start_time, end: s.end_time });
  }
  // 2) new placements (chronological) with their assumption notes
  const byStart = [...plan.slots].sort((x, y) => x.start.localeCompare(y.start));
  for (const slot of byStart) {
    const assumption = plan.assumptions.find((x) => x.record_id === slot.record_id)?.note ?? null;
    await insertItem({
      kind: "task",
      record_id: slot.record_id,
      title: slot.title,
      start: slot.start,
      end: slot.end,
      effort: slot.effort_minutes,
      score: slot.score,
      band: slot.band,
      note: assumption,
    });
  }
  // 3) carried done/skipped items keep their original times (history intact)
  for (const item of prevItems.filter((x) => x.kind === "task" && (x.status === "done" || x.status === "skipped"))) {
    await insertItem({
      kind: "task",
      record_id: item.record_id,
      title: item.title,
      start: item.start_time,
      end: item.end_time,
      effort: item.effort_minutes,
      score: item.priority,
      band: item.band,
      status: item.status,
      note: item.note,
    });
  }
  // 4) honest gaps: tasks that didn't fit, with the real reason
  for (const u of plan.unscheduled) {
    await insertItem({
      kind: "task",
      record_id: u.record_id,
      title: u.title,
      start: null,
      end: null,
      score: u.score,
      note: u.reason,
    });
  }

  return planViewFor(env, date);
}

/** update_plan_item — status transitions only; never rewrites times. */
async function updatePlanItem(env: Env, a: Record<string, unknown>): Promise<string> {
  const id = Number(a.item_id);
  if (!Number.isInteger(id) || id < 1) return "error: item_id must be the numeric id shown in the plan";
  const status = a.status;
  if (status !== "done" && status !== "postponed" && status !== "skipped") {
    return "error: status must be done, postponed or skipped";
  }
  const row = await env.DB
    .prepare(
      "SELECT pi.*, p.date FROM plan_items pi JOIN plans p ON p.id = pi.plan_id WHERE pi.id = ? AND p.status = 'active'",
    )
    .bind(id)
    .first<PlanItemRow & { date: string }>();
  if (!row) return `error: no active plan item ${id}`;
  if (row.kind === "fixed") return "error: fixed schedule items are not plan tasks (use schedule tools to change those)";
  const note = a.note != null ? String(a.note).slice(0, 200) : row.note;
  let actual: number | null = null;
  if (a.actual_minutes != null && a.actual_minutes !== "") {
    const n = Number(a.actual_minutes);
    if (!Number.isInteger(n) || n < 1 || n > 60 * 24 * 30) return "error: actual_minutes must be 1-43200";
    actual = n;
  }
  await env.DB
    .prepare("UPDATE plan_items SET status = ?, note = ?, actual_minutes = COALESCE(?, actual_minutes), updated_at = ? WHERE id = ?")
    .bind(status, note, actual, new Date().toISOString(), id)
    .run();
  const effortNote = actual != null ? ` (actual ${actual}m recorded)` : "";
  const hint =
    status === "done"
      ? " — /plan to see progress"
      : status === "postponed"
        ? " — say \"reorganise my remaining day\" to fit it back in"
        : "";
  return `plan item ${id} (${row.title}) → ${status}${effortNote}${hint}`;
}

// ---------- Project intelligence store (v3 Phase 2) ----------

async function addMilestone(env: Env, a: Record<string, unknown>): Promise<string> {
  const projectId = String(a.project_id ?? "");
  if (!/^orbit-project-\d{4,}$/.test(projectId)) return "error: project_id must be an orbit-project-… id (use search_records)";
  const title = String(a.title ?? "").trim().slice(0, 200);
  if (!title) return "error: title is required";
  const project = await env.DB.prepare("SELECT id FROM records WHERE id = ? AND kind = 'project'").bind(projectId).first<{ id: string }>();
  if (!project) return `error: no project ${projectId}`;
  let due: string | null = null;
  if (a.due_date != null && a.due_date !== "") {
    const d = String(a.due_date);
    if (!isValidDate(d)) return "error: due_date must be YYYY-MM-DD";
    due = d;
  }
  const id = await nextId(env.DB, "ms");
  const now = new Date().toISOString();
  await env.DB
    .prepare("INSERT INTO milestones (id, project_id, title, due_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)")
    .bind(id, projectId, title, due, now, now)
    .run();
  return `milestone ${id} added to ${projectId}: ${title}${due ? ` (due ${due})` : ""}`;
}

async function updateMilestone(env: Env, a: Record<string, unknown>): Promise<string> {
  const id = String(a.milestone_id ?? "");
  if (!/^orbit-ms-\d{4,}$/.test(id)) return "error: milestone_id must be an orbit-ms-… id (use project_detail)";
  const status = a.status;
  if (status !== "active" && status !== "done") return "error: status must be active or done";
  const row = await env.DB.prepare("SELECT id, title, status FROM milestones WHERE id = ?").bind(id).first<{ id: string; title: string; status: string }>();
  if (!row) return `error: no milestone ${id}`;
  await env.DB.prepare("UPDATE milestones SET status = ?, updated_at = ? WHERE id = ?").bind(status, new Date().toISOString(), id).run();
  return `milestone ${id} (${row.title}): ${row.status} → ${status}`;
}

/** Membership: commitments linked by records.project OR records.depends_on. */
async function projectMembership(env: Env, projectId: string): Promise<RecordRow[]> {
  const rows = await env.DB
    .prepare(
      `SELECT id, kind, body, due_date, status, importance, effort_minutes, postpone_cost, depends_on,
              priority_score, updated_at, project, blocker
       FROM records WHERE kind = 'commitment' AND status IN ('active','done')
         AND (project = ? OR depends_on = ?)`,
    )
    .bind(projectId, projectId)
    .all<RecordRow>();
  return rows.results ?? [];
}

async function projectDetail(env: Env, projectId: string): Promise<string> {
  if (!projectId) return "error: project_id is required";
  const project = await env.DB.prepare("SELECT * FROM records WHERE id = ? AND kind = 'project'").bind(projectId).first<RecordRow>();
  if (!project) return `error: no project ${projectId} (use search_records)`;

  const [msRows, tasks] = await Promise.all([
    env.DB.prepare("SELECT id, title, due_date, status FROM milestones WHERE project_id = ? ORDER BY status ASC, created_at ASC").bind(projectId).all<Milestone>(),
    projectMembership(env, projectId),
  ]);
  const milestones = msRows.results ?? [];
  const day = todayIST();
  const stalledDays = Math.max(0, Math.floor((Date.now() - Date.parse(project.updated_at)) / 86_400_000));
  const open = tasks.filter((t) => t.status === "active");
  const overdue = open.filter((t) => t.due_date && t.due_date < day);

  const pTasks: ProjectTask[] = tasks.map((t) => ({ id: t.id, title: t.body, status: t.status, due_date: t.due_date, score: t.priority_score }));
  const progress = projectProgress(milestones, pTasks);
  const health = projectHealth({
    blocker: project.blocker ?? null,
    taskBlockers: open.filter((t) => t.blocker).length,
    overdueCount: overdue.length,
    openTasks: open.length,
    activeMilestones: milestones.filter((m) => m.status === "active").length,
    trackedItems: progress.itemsTotal,
    stalledDays,
  });
  const action = nextAction(pTasks);

  return composeProjectDetail({
    id: project.id,
    title: project.body,
    health,
    progress,
    milestones,
    next: action,
    openTasks: pTasks.filter((t) => t.status === "active"),
  });
}

async function setRecordStatus(env: Env, a: Record<string, unknown>): Promise<string> {
  const id = String(a.record_id ?? "");
  if (!/^orbit-\w+-\d{4,}$/.test(id)) return "error: record_id must be an orbit-… id (use search_records)";
  const status = a.status;
  if (status !== "active" && status !== "done" && status !== "archived") return "error: status must be active, done or archived";
  const row = await env.DB.prepare("SELECT id, body, status FROM records WHERE id = ?").bind(id).first<{ id: string; body: string; status: string }>();
  if (!row) return `error: no record ${id}`;
  await env.DB.prepare("UPDATE records SET status = ?, updated_at = ? WHERE id = ?").bind(status, new Date().toISOString(), id).run();
  return `${id}: ${row.status} → ${status}`;
}

// ---------- Mission mode (v3 Phase 3) ----------

/** Build (if needed) and compose today's mission view + inline markup. */
async function missionViewFor(env: Env): Promise<{ text: string; markup: unknown }> {
  const day = todayIST();
  let plan = await loadActivePlan(env.DB, day);
  if (!plan) {
    // Deterministic auto-build: the mission is the execution view of a plan.
    await planDay(env, { date: day }, "mission");
    plan = await loadActivePlan(env.DB, day);
  }
  const items = plan ? await loadPlanItems(env.DB, plan.id) : [];
  const modes = await loadModes(env.DB);
  const mode = activeMode(modes, day);

  const tasks: MissionTask[] = items
    .filter((x) => x.kind === "task")
    .map((x) => ({
      item_id: x.id,
      record_id: x.record_id,
      title: x.title,
      start: x.start_time,
      end: x.end_time,
      effort_minutes: x.effort_minutes,
      score: x.priority,
      band: x.band,
      status: x.status,
    }));

  // Whole-day block: every pending task unscheduled, all carrying the
  // planner's "day blocked: …" note (set by planDay on exceptions).
  const pendingItems = items.filter((x) => x.kind === "task" && x.status === "pending");
  const blockedPrefix = "day blocked: ";
  const blockedReason =
    pendingItems.length > 0 && pendingItems.every((x) => !x.start_time && x.note?.startsWith(blockedPrefix))
      ? (pendingItems[0].note ?? "").slice(blockedPrefix.length)
      : null;

  let fallbackFocus: { record_id: string; title: string; score: number; band: string }[] = [];
  if (!plan) {
    const fd = await loadFocusData(env, day);
    fallbackFocus = fd.focus.slice(0, 5).map((f) => ({ record_id: f.record.id, title: f.record.body, score: f.result.score, band: f.result.band }));
  }

  const mission = buildMission({
    date: day,
    mode: mode ? `${mode.name}${mode.ends_on ? ` (until ${mode.ends_on})` : ""}` : null,
    hasPlan: !!plan,
    planReason: plan?.reason ?? null,
    blockedReason,
    tasks,
    fallbackFocus,
  });
  return { text: composeMission(mission), markup: missionMarkup(mission) };
}

// ---------- Project summaries for /projects (v3 Phase 2) ----------

async function projectSummaries(env: Env, day: string): Promise<string> {
  const rows = await env.DB
    .prepare("SELECT id, body, updated_at, blocker FROM records WHERE kind = 'project' AND status = 'active' ORDER BY updated_at DESC LIMIT 20")
    .all<{ id: string; body: string; updated_at: string; blocker: string | null }>();
  const projects = rows.results ?? [];
  if (!projects.length) return composeProjectSummaries(day, []);

  const summaries: ProjectSummary[] = [];
  for (const p of projects) {
    const [msRows, tasks] = await Promise.all([
      env.DB.prepare("SELECT id, title, due_date, status FROM milestones WHERE project_id = ?").bind(p.id).all<Milestone>(),
      projectMembership(env, p.id),
    ]);
    const milestones = msRows.results ?? [];
    const open = tasks.filter((t) => t.status === "active");
    const stalledDays = Math.max(0, Math.floor((Date.now() - Date.parse(p.updated_at)) / 86_400_000));
    const pTasks: ProjectTask[] = tasks.map((t) => ({ id: t.id, title: t.body, status: t.status, due_date: t.due_date, score: t.priority_score }));
    const progress = projectProgress(milestones, pTasks);
    const health = projectHealth({
      blocker: p.blocker,
      taskBlockers: open.filter((t) => t.blocker).length,
      overdueCount: open.filter((t) => t.due_date && t.due_date < day).length,
      openTasks: open.length,
      activeMilestones: milestones.filter((m) => m.status === "active").length,
      trackedItems: progress.itemsTotal,
      stalledDays,
    });
    const action = nextAction(pTasks);
    summaries.push({ id: p.id, body: p.body, health, progress, nextAction: action?.title ?? null, stalledDays });
  }
  return composeProjectSummaries(day, summaries);
}

// ---------- Personal analytics (v3 Phase 5, /stats — all measured) ----------

async function statsView(env: Env): Promise<string> {
  const day = todayIST();
  const weekAgo = addDays(day, -7);

  const [planRows, bandRows, doneRows, post7, cap7, close7] = await Promise.all([
    env.DB.prepare(
      `SELECT pi.status, pi.effort_minutes, pi.actual_minutes FROM plan_items pi
       JOIN plans p ON p.id = pi.plan_id WHERE p.status = 'active' AND p.date >= ?`,
    )
      .bind(weekAgo)
      .all<PlanItemStat>(),
    env.DB.prepare("SELECT priority_score FROM records WHERE status = 'active' AND kind IN ('commitment','project')").all<{ priority_score: number | null }>(),
    env.DB.prepare("SELECT substr(updated_at, 1, 10) AS d FROM records WHERE kind = 'commitment' AND status = 'done' AND updated_at >= ?")
      .bind(`${weekAgo}T00:00:00`)
      .all<{ d: string }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM plan_items pi JOIN plans p ON p.id = pi.plan_id WHERE pi.status = 'postponed' AND p.date >= ?")
      .bind(weekAgo)
      .first<{ n: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM records WHERE created_at >= ?").bind(`${weekAgo}T00:00:00`).first<{ n: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM records WHERE kind = 'commitment' AND status = 'done' AND updated_at >= ?").bind(`${weekAgo}T00:00:00`).first<{ n: number }>(),
  ]);

  // Bands derived via the shared bandOfScore (same cutoffs as the engine).
  return composeStats({
    day,
    plannedVsCompleted: plannedVsCompleted(planRows.results ?? []),
    distribution: priorityDistribution((bandRows.results ?? []).map((r) => (r.priority_score == null ? null : bandOfScore(r.priority_score)))),
    effort: effortAccuracy(planRows.results ?? []),
    completionPattern: completionByWeekday((doneRows.results ?? []).map((r) => r.d)),
    postponements7d: post7?.n ?? 0,
    captures7d: cap7?.n ?? 0,
    closed7d: close7?.n ?? 0,
  });
}

// ---------- Intelligent follow-ups (v3 Phase 4 — deterministic, free) ----------

async function runFollowups(env: Env, force = false): Promise<string> {
  const home = await env.DB.prepare("SELECT value FROM meta WHERE key = 'home_chat'").first<{ value: string }>();
  if (!home) return "skipped: no home chat yet";
  const chatId = Number(home.value);
  const day = todayIST();
  if (!(await claimRun(env.DB, "followups", day, force))) return `skipped: followups already ran on ${day}`;

  try {
    const weekAgo = addDays(day, -7);
    const now = new Date();
    const nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes() + 330; // IST = UTC+330
    const norm = nowMinutes % 1440;

    const [overdueRows, dueRows, staleRows, postponedRows, sentRows, doneRows] = await Promise.all([
      env.DB.prepare(
        `SELECT id, body, due_date FROM records WHERE kind = 'commitment' AND status = 'active'
         AND due_date IS NOT NULL AND due_date < ? ORDER BY due_date LIMIT 20`,
      )
        .bind(day)
        .all<{ id: string; body: string; due_date: string }>(),
      env.DB.prepare(
        `SELECT id, body, due_date FROM records WHERE kind = 'commitment' AND status = 'active'
         AND due_date = ? ORDER BY priority_score DESC LIMIT 20`,
      )
        .bind(day)
        .all<{ id: string; body: string; due_date: string }>(),
      env.DB.prepare(
        `SELECT id, body, CAST(julianday(?) - julianday(created_at) AS INTEGER) AS age
         FROM records WHERE kind = 'commitment' AND status = 'active'
         AND due_date IS NULL AND created_at < ? ORDER BY created_at LIMIT 20`,
      )
        .bind(day, `${addDays(day, -30)}T00:00:00`)
        .all<{ id: string; body: string; age: number }>(),
      env.DB.prepare(
        `SELECT record_id, COUNT(*) AS n FROM plan_items
         WHERE status = 'postponed' AND record_id IS NOT NULL GROUP BY record_id HAVING n >= 3`,
      )
        .all<{ record_id: string; n: number }>(),
      env.DB.prepare("SELECT target_id, kind FROM followups WHERE day = ?").bind(day).all<{ target_id: string; kind: string }>(),
      env.DB.prepare(
        `SELECT DISTINCT record_id FROM plan_items pi JOIN plans p ON p.id = pi.plan_id
         WHERE p.date = ? AND p.status = 'active' AND pi.status = 'done' AND record_id IS NOT NULL`,
      )
        .bind(day)
        .all<{ record_id: string }>(),
    ]);

    const asTarget = (r: { id: string; body: string; due_date?: string | null; age?: number }): FollowupTarget => ({
      id: r.id,
      body: r.body,
      due_date: r.due_date ?? null,
      ageDays: r.age,
    });
    const postponeCounts = new Map((postponedRows.results ?? []).map((r) => [r.record_id, r.n]));
    const driftTargets: FollowupTarget[] = (postponedRows.results ?? [])
      .filter((r) => !overdueRows.results?.some((o) => o.id === r.record_id) && !dueRows.results?.some((d) => d.id === r.record_id))
      .map((r) => ({ id: r.record_id, body: "", postponeCount: r.n }));
    // Bodies for drift targets (they're plan records — fetch titles).
    const driftWithBodies: FollowupTarget[] = [];
    for (const d of driftTargets) {
      const row = await env.DB.prepare("SELECT body FROM records WHERE id = ?").bind(d.id).first<{ body: string }>();
      if (row) driftWithBodies.push({ ...d, body: row.body, postponeCount: postponeCounts.get(d.id) ?? 3 });
    }

    const sent = new Set((sentRows.results ?? []).map((r) => `${r.target_id}:${r.kind}:${day}`));
    const items = selectFollowups({
      day,
      nowMinutes: norm,
      quiet: { start: 21 * 60, end: 7 * 60 },
      maxItems: 5,
      sent,
      overdue: (overdueRows.results ?? []).map(asTarget),
      dueToday: (dueRows.results ?? []).map(asTarget),
      doneToday: new Set((doneRows.results ?? []).map((r) => r.record_id)),
      drift: driftWithBodies,
      stale: (staleRows.results ?? []).map(asTarget),
      postponeThreshold: 3,
    });

    if (!items.length) {
      await finishRun(env.DB, "followups", day, "quiet");
      return "quiet: nothing to follow up";
    }

    const nowIso = new Date().toISOString();
    for (const item of items) {
      await env.DB
        .prepare("INSERT OR IGNORE INTO followups (target_id, kind, day, created_at) VALUES (?, ?, ?, ?)")
        .bind(item.target_id, item.kind, day, nowIso)
        .run();
    }
    await sendText(env, chatId, composeFollowupMessage(items, day));
    await finishRun(env.DB, "followups", day, "sent");
    return `sent ${items.length} follow-up(s) to ${chatId}`;
  } catch (e) {
    await failRun(env.DB, "followups", day, e instanceof Error ? e.message : String(e));
    throw e;
  }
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

  // Stage 6 (P6): today's research/radar findings drive the evening note
  // when they exist — deterministic, relevance-scored, original links,
  // no model call needed. Storage/query failure falls through to HN.
  try {
    const fresh = (await dbTimeout(
      "discEvening",
      queryDiscoveries(env.DB, { period: "day", limit: 8 }),
    )) ?? [];
    if (fresh.length) {
      const profile = await loadRelevanceProfile(env);
      const profRows = (await dbTimeout("interestsRead", loadProfile(env.DB))) ?? [];
      const weights: Record<string, number> = {};
      for (const r of profRows) weights[r.category] = effectiveWeight(r.base_weight, r.learned_delta);
      const scored = fresh
        .map((r) => ({
          row: r,
          result: scoreItem(
            { title: r.title, excerpt: r.extract, category: r.category },
            profile,
            weights,
          ),
        }))
        .filter((s) => !s.result.drop)
        .sort((a, b) => b.result.total - a.result.total)
        .slice(0, 4);
      const items: EveningItem[] = scored.map((s) => ({
        title: s.row.title,
        url: s.row.url,
        why: eveningWhy(
          s.result.matchedProjects,
          s.row.category && s.row.category in INTEREST_LABELS
            ? INTEREST_LABELS[s.row.category as InterestCategory]
            : null,
          s.result.hardwareNotes[0] ?? null,
        ),
        source: s.row.source_name,
      }));
      const note = `Looked at ${fresh.length} find${fresh.length === 1 ? "" : "s"} from today's research.`;
      const message = stripInternalIds(composeEvening(items, today, note));
      for (const chunk of splitForTelegram(message)) await sendText(env, chatId, chunk);
      await env.DB
        .prepare("INSERT INTO meta (key, value) VALUES ('last_discovery', ?) ON CONFLICT(key) DO UPDATE SET value = ?")
        .bind(message, message)
        .run();
      await finishRun(env.DB, "discovery", today, "sent");
      return `sent to ${chatId}`;
    }
  } catch (e) {
    console.error("discovery memory path:", e instanceof Error ? e.message : e);
    // fall through to the HN path — never lose the evening note
  }

  const idsRes = await fetch("https://hacker-news.firebaseio.com/v0/topstories.json");
  if (!idsRes.ok) {
    // Fail the claim instead of returning: an early return used to leave the
    // row stuck at 'running' forever (invisible failure, blocks same-day retry).
    await failRun(env.DB, "discovery", today, `HN ${idsRes.status}`);
    return `failed: HN ${idsRes.status}`;
  }
  const ids = ((await idsRes.json()) as number[]).slice(0, 25);
  const items = await Promise.all(
    ids.map(async (id) => {
      const r = await fetch(`https://hacker-news.firebaseio.com/v0/item/${id}.json`);
      return r.ok ? ((await r.json()) as { title?: string; url?: string; score?: number; text?: string }) : null;
    }),
  );
  const stories = items
    .filter((i): i is NonNullable<typeof i> => !!i?.title)
    .map((i) => ({ title: i.title!, url: i.url }));

  // Opportunity radar (Phase 6): rank stories against tracked interests so
  // matched items reach the model first. Pure function, tested.
  const interestNames = (interests.results ?? []).map((r) => r.topic);
  const ranked = rankByInterests(stories, interestNames);
  const headlines = ranked
    .map((m, n) => `${n + 1}. ${m.item.title}${m.item.url ? ` — ${m.item.url}` : ""}${m.matched.length ? ` [interest: ${m.matched.join(", ")}]` : ""}`)
    .join("\n");

  const messages = [
    {
      role: "system",
      content:
        "You write a short daily tech/AI discovery briefing for one personal user. " +
        "Select ONLY items genuinely relevant to the stated interests (or clearly major AI/tech news if no interests). " +
        "Plain text, no markdown. Max 6 items, one line each: what it is, why it matters, then the original URL. " +
        "Never include record IDs or codes (anything shaped like orbit-…). " +
        "Do not invent stories — only use the numbered list provided. If nothing fits, say so in one short line.",
    },
    {
      role: "user",
      content: `Date: ${today}\n\nUser's tracked interests:\n${interestLine || "(none yet)"}\n\nTop stories:\n${headlines}`,
    },
  ];

  try {
    const resp = await callLLM(env, await withPersona(env, messages), undefined, CRON_MAX_TOKENS);
    const text = resp.choices?.[0]?.message?.content?.trim();
    if (!text) {
      await failRun(env.DB, "discovery", today, "empty LLM response");
      return `failed: empty LLM response`;
    }
    // Stage 6 (P6): strip echoed IDs, split long reports at line boundaries.
    const message = stripInternalIds(`ORBIT discovery — ${today}\n\n${text}`);
    for (const chunk of splitForTelegram(message)) await sendText(env, chatId, chunk);
    // Store the last discovery so /discover can replay it without a model call.
    await env.DB
      .prepare("INSERT INTO meta (key, value) VALUES ('last_discovery', ?) ON CONFLICT(key) DO UPDATE SET value = ?")
      .bind(text, text)
      .run();
    await finishRun(env.DB, "discovery", today, "sent");
    return `sent to ${chatId}`;
  } catch (e) {
    await failRun(env.DB, "discovery", today, e instanceof Error ? e.message : String(e));
    return `failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function runBriefing(env: Env, force = false, dry = false): Promise<string> {
  const home = await env.DB.prepare("SELECT value FROM meta WHERE key = 'home_chat'").first<{ value: string }>();
  if (!home) return "skipped: no home chat yet"; // never messaged yet
  const chatId = Number(home.value);
  const today = todayIST();
  if (!dry && !(await claimRun(env.DB, "briefing", today, force))) return `skipped: briefing already ran on ${today}`;

  try {
    const active = await listRecords(env.DB, undefined, "active", 30);
    const due = await env.DB
      .prepare("SELECT id, body, due_date FROM records WHERE kind = 'commitment' AND due_date IS NOT NULL AND status = 'active' ORDER BY due_date ASC LIMIT 10")
      .all<{ id: string; body: string; due_date: string }>();

    // Stage 6 (P6): ageing — full detail ≤3 mornings, then a count line;
    // no record IDs anywhere the model (or chat) can see them.
    const dueRows = (due.results ?? []).map((r) => ({ due_date: r.due_date, body: r.body }));
    const overdue = overdueDisplay(dueRows, today);
    const dueLines = [
      ...overdue.lines,
      ...(overdue.countLine ? [`- ${overdue.countLine}`] : []),
    ].join("\n");
    const dueCount = dueRows.length;

    // Deterministic schedule block — composed in code, never by the model.
    // Stage 6 (P6): natural prose; an empty day yields "" so no
    // "(nothing scheduled)" status-report line ever reaches chat.
    const schedules = await loadSchedules(env.DB, "active");
    const exceptions = await loadExceptions(env.DB, today, today);
    const modes = await loadModes(env.DB);
    const scheduleText = morningSchedule(schedules, exceptions, modes, today);

    // Due-today reminders (Phase 4 integration) — deterministic, same
    // block shape as /schedule; the model is told it is already shown.
    const remRows = await upcomingReminderRows(env.DB, chatId, today);
    const remBlock = formatUpcomingReminders(remRows, Date.now());

    // Priority engine + decision journal context (Phase 2 + 5).
    // Stage 6: rendered WITHOUT record IDs — they leak into chat (P5/D9).
    const fd = await loadFocusData(env, today);
    const focusBlock = fd.focus
      .slice(0, 3)
      .map((it) => {
        const dueBit = it.record.due_date ? ` · due ${it.record.due_date}` : "";
        return `- [${it.result.score} ${it.result.band}] ${it.record.body}${dueBit}`;
      })
      .join("\n");
    const decisionsDue = await env.DB
      .prepare("SELECT id, decision, expected FROM decisions WHERE outcome IS NULL AND review_on <= ? ORDER BY review_on ASC LIMIT 5")
      .bind(today)
      .all<{ id: string; decision: string; expected: string | null }>();
    const decisionLines = (decisionsDue.results ?? [])
      .map((d) => `- ${d.decision}${d.expected ? ` (expected: ${d.expected})` : ""}`)
      .join("\n");

    // Stage 6 content gate (P6): nothing real to say → don't send. The
    // run still finishes (marked skipped) so the day isn't retried.
    if (
      !shouldSendMorning({
        focusCount: fd.focus.length,
        scheduleText,
        dueCount,
        reminderCount: Array.isArray(remRows) ? remRows.length : 0,
        decisionCount: decisionsDue.results?.length ?? 0,
      })
    ) {
      if (!dry) await finishRun(env.DB, "briefing", today, "skipped: nothing to brief");
      return "skipped: nothing to brief";
    }

    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      {
        role: "user",
        content:
          `Write today's morning note (${today}, Asia/Kolkata). Plain text, no markdown, max 8 lines. ` +
          `Do NOT start with a header, greeting, or the word "briefing" — open straight into what matters today. ` +
          `Never include record IDs or codes (anything shaped like orbit-…). ` +
          `Write like a sharp friend, not a status report: no "Mode:"/"Schedule:" labels, no bullet-point listing of everything. ` +
          `Cover: top priorities, upcoming deadlines, anything that needs attention, and decisions due for review at the end. ` +
          `Do not invent items; use only what is given. The schedule and reminders blocks below are already shown to the user — ` +
          `do not repeat them, but DO mention if a priority conflicts with either.\n\n` +
          `SCHEDULE:\n${scheduleText || "(nothing scheduled — leave the topic out)"}\n\n` +
          `REMINDERS DUE TODAY (already shown):\n${remBlock || "(none)"}\n\n` +
          `RANKED FOCUS (summarize, don't re-explain scores):\n${focusBlock || "(none)"}\n\n` +
          `Decisions due for review:\n${decisionLines || "(none)"}\n\n` +
          `Active records:\n${fmtRows(active)}\nUpcoming commitments:\n${dueLines || "(none)"}`,
      },
    ];

    const resp = await callLLM(env, await withPersona(env, messages), undefined, CRON_MAX_TOKENS);
    const text = resp.choices?.[0]?.message?.content?.trim();
    if (!text) {
      if (!dry) await failRun(env.DB, "briefing", today, "empty LLM response");
      return `failed: empty LLM response (${JSON.stringify(resp).slice(0, 200)})`;
    }
    // Stage 6: strip echoed IDs, drop the robotic header, split long
    // reports at line boundaries (P6).
    const parts = [scheduleText, remBlock, text].filter(Boolean);
    const message = stripInternalIds(parts.join("\n\n"));
    if (dry) return message;
    for (const chunk of splitForTelegram(message)) await sendText(env, chatId, chunk);
    await finishRun(env.DB, "briefing", today, "sent");
    return `sent to ${chatId}`;
  } catch (e) {
    if (!dry) await failRun(env.DB, "briefing", today, e instanceof Error ? e.message : String(e));
    throw e;
  }
}

// ---------- Proactive intelligence (Phase 5) ----------

// Deterministic morning check (06:00 IST): overdue escalation, stalled
// projects, tomorrow's conflicts, decisions due. NO model call — structure
// and content are computed, so it costs nothing and can't hallucinate.
// dry=true composes and returns the message without claiming the day or
// sending (verification endpoint: /internal/proactive?dry=1).
async function runProactive(env: Env, force = false, dry = false): Promise<string> {
  const home = await env.DB.prepare("SELECT value FROM meta WHERE key = 'home_chat'").first<{ value: string }>();
  if (!home) return "skipped: no home chat yet";
  const chatId = Number(home.value);
  const today = todayIST();
  if (!dry && !(await claimRun(env.DB, "proactive", today, force))) return `skipped: proactive already ran on ${today}`;

  try {
    const fd = await loadFocusData(env, today);
    const tomorrow = addDays(today, 1);
    const ctx = await dayContext(env, today);
    const tomorrowCtx = await dayContext(env, tomorrow);

    const lines: string[] = [];
    if (fd.overdue.length) {
      lines.push("OVERDUE — needs a decision today:");
      for (const o of fd.overdue.slice(0, 5)) lines.push(`- ${o.due_date}: ${o.body} (${o.id})`);
    }
    if (fd.stalledProjects.length) {
      lines.push("", "Stalled projects (>7d quiet):");
      for (const p of fd.stalledProjects) lines.push(`- ${p.body} — ${p.stalled_days}d (${p.id})`);
    }
    const conflicts = findConflictsInBlock(ctx.dayBlock);
    if (conflicts.length) {
      lines.push("", "Today's conflicts:");
      for (const c of conflicts) lines.push(`- ${c}`);
    }
    const tomorrowConflicts = findConflictsInBlock(tomorrowCtx.dayBlock);
    if (tomorrowConflicts.length) {
      lines.push("", `Conflicts tomorrow (${tomorrow}):`);
      for (const c of tomorrowConflicts) lines.push(`- ${c}`);
    }
    if (fd.decisionsDue) {
      lines.push("", `Decisions due for review: ${fd.decisionsDue} (/review)`);
    }

    // Phase 4 integration: delivery failures are silent in Telegram (the
    // alarm never arrived) — escalate them here so they are never lost.
    const failedRems = await env.DB
      .prepare(
        "SELECT id, title, last_error FROM reminders WHERE chat_id = ? AND status = 'failed' AND updated_at >= ? ORDER BY updated_at DESC LIMIT 5",
      )
      .bind(chatId, new Date(Date.now() - 24 * 3_600_000).toISOString())
      .all<{ id: string; title: string; last_error: string | null }>();
    const failedList = failedRems.results ?? [];
    if (failedList.length) {
      lines.push("", "Reminders that failed to deliver (re-create or fix):");
      for (const f of failedList) lines.push(`- ${f.title} (${f.id})${f.last_error ? ` — ${f.last_error}` : ""}`);
    }

    if (!lines.length) {
      if (dry) return "quiet: nothing needs attention";
      await finishRun(env.DB, "proactive", today, "quiet");
      return "quiet: nothing needs attention";
    }
    if (dry) return `ORBIT check — ${today}\n\n${lines.join("\n")}`;
    await sendText(env, chatId, `ORBIT check — ${today}\n\n${lines.join("\n")}`);
    await finishRun(env.DB, "proactive", today, "sent");
    // ORBIT 5.1 reply continuity: record what was sent so a reply to this
    // message grounds on the real trigger instead of guessing the topic.
    const trigger = `ORBIT check ${today}: ${lines.length} attention items — ${lines.slice(0, 3).join(" | ")}`;
    await recordProactiveSend(env.DB, chatId, "operational", trigger);
    const pDlg = await loadDialogue(env.DB, chatId);
    await saveDialogue(
      env.DB,
      chatId,
      setProactiveRef(pDlg, { category: "operational", trigger, at: new Date().toISOString() }, new Date().toISOString()),
    );
    return `sent to ${chatId}`;
  } catch (e) {
    if (!dry) await failRun(env.DB, "proactive", today, e instanceof Error ? e.message : String(e));
    throw e;
  }
}

/** Pull "! CONFLICT: …" lines out of a composeDay block. */
function findConflictsInBlock(dayBlock: string): string[] {
  return dayBlock.split("\n").filter((l) => l.startsWith("! CONFLICT:")).map((l) => l.slice(2));
}

// ---------- Casual check-ins (ORBIT 5.1 Phase 4) ----------
//
// Rides the existing 14:30 UTC (20:00 IST) discovery slot — the free-plan
// cron cap is 5, so no new trigger. Zero LLM calls: candidates come from
// real D1 signals (reminders due, commitments due, real message silence),
// wording is deterministic day-rotated templates, and eligibility (caps,
// quiet hours, duplicates) is decided in proactive.ts before anything is
// sent. One check-in per run at most; the proactive_log row + dialogue ref
// make the reply continue this exact topic.

async function runCasualCheckin(env: Env, force = false, dry = false): Promise<string> {
  const home = await env.DB.prepare("SELECT value FROM meta WHERE key = 'home_chat'").first<{ value: string }>();
  if (!home) return "skipped: no home chat yet";
  const chatId = Number(home.value);
  const today = todayIST();
  // dry runs everything except the claim and the send: queries, candidates
  // and eligibility are exercised for real with no side effects.
  if (!dry && !(await claimRun(env.DB, "checkin", today, force))) return `skipped: checkin already ran on ${today}`;

  try {
    const now = new Date();
    const config = await loadProactiveConfig(env);
    const persona = await loadPersonaContext(env);
    const recent = await loadProactiveSendRecords(env.DB, chatId);

    const dayStartMs = Date.parse(`${today}T00:00:00+05:30`);
    const [remRow, taskRow, userMsgRow] = await Promise.all([
      env.DB.prepare(
        `SELECT COUNT(*) AS n FROM reminders WHERE chat_id = ?
         AND status IN ('pending','delivering') AND due_at >= ? AND due_at < ?`,
      )
        .bind(chatId, new Date(dayStartMs).toISOString(), new Date(dayStartMs + 86_400_000).toISOString())
        .first<{ n: number }>(),
      env.DB.prepare(
        `SELECT COUNT(*) AS n FROM records WHERE kind = 'commitment' AND status = 'active' AND due_date = ?`,
      )
        .bind(today)
        .first<{ n: number }>(),
      env.DB.prepare("SELECT MAX(created_at) AS t FROM messages WHERE chat_id = ? AND role = 'user'")
        .bind(chatId)
        .first<{ t: string | null }>(),
    ]);

    const lastUserMs = userMsgRow?.t ? Date.parse(userMsgRow.t) : 0;
    const hoursSinceUser = lastUserMs ? (now.getTime() - lastUserMs) / 3_600_000 : 24 * 365;

    const candidates = buildCasualCandidates({
      remindersToday: remRow?.n ?? 0,
      tasksDueToday: taskRow?.n ?? 0,
      hoursSinceUserMessage: hoursSinceUser,
    });

    for (const candidate of candidates) {
      const check = checkSend({ category: "casual", trigger: candidate.trigger, now, config, recent });
      if (!check.ok) {
        // Structural blocks (switch/quiet/caps/gap) apply to every
        // candidate — only a duplicate blocks THIS one.
        if (check.reason !== "duplicate_trigger") {
          // ORBIT 6.0: this early return used to leave the claim stuck at
          // 'running' forever (every checkin row showed running for days).
          if (!dry) await finishRun(env.DB, "checkin", today, `blocked: ${check.reason}`);
          return `blocked: ${check.reason}`;
        }
        continue;
      }
      const text = buildCheckinMessage(candidate, persona.config, today, istHour(now));
      if (!text) continue;
      if (dry) return `dry: would send ${candidate.id} — ${text}`;
      await sendText(env, chatId, text);
      await recordProactiveSend(env.DB, chatId, "casual", candidate.trigger);
      const dlg = await loadDialogue(env.DB, chatId);
      await saveDialogue(
        env.DB,
        chatId,
        setProactiveRef(dlg, { category: "casual", trigger: candidate.trigger, at: now.toISOString() }, now.toISOString()),
      );
      if (!dry) await finishRun(env.DB, "checkin", today, "sent");
      return `sent to ${chatId}: ${candidate.id}`;
    }
    if (!dry) await finishRun(env.DB, "checkin", today, "quiet");
    return "quiet: no eligible check-in";
  } catch (e) {
    console.error("checkin error", e);
    if (!dry) await failRun(env.DB, "checkin", today, e instanceof Error ? e.message : String(e));
    return `failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}

// Weekly review (Sunday 20:00 IST): deterministic stats + one model call
// (1 LLM request/week — well inside the free quota).
async function runWeekly(env: Env, force = false): Promise<string> {
  const home = await env.DB.prepare("SELECT value FROM meta WHERE key = 'home_chat'").first<{ value: string }>();
  if (!home) return "skipped: no home chat yet";
  const chatId = Number(home.value);
  const today = todayIST();
  if (!(await claimRun(env.DB, "weekly", today, force))) return `skipped: weekly already ran on ${today}`;

  try {
    const weekAgo = addDays(today, -7);
    const [added, done, overdue, reviewed, openDec, memCount, planRows] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS n FROM records WHERE created_at >= ?").bind(`${weekAgo}T00:00:00`).first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM records WHERE kind = 'commitment' AND status = 'done' AND updated_at >= ?").bind(`${weekAgo}T00:00:00`).first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM records WHERE kind = 'commitment' AND status = 'active' AND due_date IS NOT NULL AND due_date < ?").bind(today).first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM decisions WHERE outcome IS NOT NULL AND reviewed_at >= ?").bind(`${weekAgo}T00:00:00`).first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM decisions WHERE outcome IS NULL").first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM memory WHERE status = 'active'").first<{ n: number }>(),
      env.DB.prepare(
        `SELECT pi.status, pi.effort_minutes, pi.actual_minutes FROM plan_items pi
         JOIN plans p ON p.id = pi.plan_id WHERE p.date >= ?`,
      )
        .bind(weekAgo)
        .all<PlanItemStat>(),
    ]);
    const planStats = plannedVsCompleted(planRows.results ?? []);

    // Phase 4: reminder throughput for the week (created / completed / failed).
    const [remCreated, remCompleted, remFailed] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS n FROM reminders WHERE created_at >= ?").bind(`${weekAgo}T00:00:00`).first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM reminders WHERE status = 'completed' AND completed_at >= ?").bind(`${weekAgo}T00:00:00`).first<{ n: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS n FROM reminders WHERE status = 'failed' AND updated_at >= ?").bind(`${weekAgo}T00:00:00`).first<{ n: number }>(),
    ]);

    const overdueRows = await env.DB
      .prepare("SELECT id, body, due_date FROM records WHERE kind = 'commitment' AND status = 'active' AND due_date IS NOT NULL AND due_date < ? ORDER BY due_date ASC LIMIT 8")
      .bind(today)
      .all<{ id: string; body: string; due_date: string }>();
    const overdueLines = (overdueRows.results ?? [])
      .map((r) => `- ${r.due_date}: ${r.body} (${r.id})`)
      .join("\n");

    const weekStats =
      `Week ${weekAgo} → ${today}\n` +
      `records added: ${added?.n ?? 0} · commitments closed: ${done?.n ?? 0} · overdue open: ${overdue?.n ?? 0}\n` +
      `plan items: ${planStats.planned} planned · ${planStats.done} done · ${planStats.postponed} postponed` +
      `${planStats.completionRate != null ? ` · ${planStats.completionRate}% completion` : ""}\n` +
      `decisions reviewed: ${reviewed?.n ?? 0} · decisions open: ${openDec?.n ?? 0} · memory items: ${memCount?.n ?? 0}\n` +
      `reminders: ${remCreated?.n ?? 0} created · ${remCompleted?.n ?? 0} completed · ${remFailed?.n ?? 0} failed`;

    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      {
        role: "user",
        content:
          `Write a short weekly review (max 8 lines, plain text). Cover: what got done, what slipped and why it might ` +
          `have, and one concrete focus for next week. This is your INTERPRETATION — do NOT invent events or numbers; ` +
          `use only the measured stats and overdue list below. If the week was quiet, say so plainly.\n\n${weekStats}\n\nOverdue open:\n${overdueLines || "(none)"}`,
      },
    ];
    const resp = await callLLM(env, await withPersona(env, messages), undefined, CRON_MAX_TOKENS);
    const text = resp.choices?.[0]?.message?.content?.trim();
    if (!text) {
      await failRun(env.DB, "weekly", today, "empty LLM response");
      return "failed: empty LLM response";
    }
    await sendText(env, chatId, `ORBIT weekly review\n\nMEASURED\n${weekStats}\n\nINTERPRETATION (model)\n${text}`);
    await finishRun(env.DB, "weekly", today, "sent");
    return `sent to ${chatId}`;
  } catch (e) {
    await failRun(env.DB, "weekly", today, e instanceof Error ? e.message : String(e));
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
        const result = await runBriefing(env, url.searchParams.get("force") === "1", url.searchParams.get("dry") === "1");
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

    // Manual casual check-in trigger: /internal/checkin?key=…[&force=1][&dry=1]
    if (request.method === "GET" && url.pathname === "/internal/checkin") {
      if (url.searchParams.get("key") !== env.BRIEFING_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      try {
        const result = await runCasualCheckin(env, url.searchParams.get("force") === "1", url.searchParams.get("dry") === "1");
        return new Response(`checkin: ${result}`);
      } catch (e) {
        return new Response(`checkin failed: ${e instanceof Error ? e.message : String(e)}`, { status: 500 });
      }
    }

    // Manual proactive/weekly/followups triggers: /internal/proactive|weekly|followups?key=…[&force=1]
    if (
      request.method === "GET" &&
      (url.pathname === "/internal/proactive" || url.pathname === "/internal/weekly" || url.pathname === "/internal/followups")
    ) {
      if (url.searchParams.get("key") !== env.BRIEFING_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      const job = url.pathname.endsWith("proactive")
        ? runProactive
        : url.pathname.endsWith("followups")
          ? runFollowups
          : runWeekly;
      try {
        // dry=1 (proactive only): compose and return the message without
        // claiming the day or sending — used to verify section content.
        const dry = url.searchParams.get("dry") === "1";
        const result = await job(env, url.searchParams.get("force") === "1", dry);
        return new Response(`${url.pathname.slice(10)} done: ${result}`);
      } catch (e) {
        return new Response(`failed: ${e instanceof Error ? e.message : String(e)}`, { status: 500 });
      }
    }

    // View debug endpoint: /internal/view?cmd=status|today|week|projects|focus|schedule|memory|review|plan
    if (request.method === "GET" && url.pathname === "/internal/view") {
      if (url.searchParams.get("key") !== env.BRIEFING_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      const cmd = url.searchParams.get("cmd") ?? "status";
      try {
        const text =
          cmd === "schedule"
            ? await scheduleOverview(env)
            : cmd === "memory"
              ? await memoryOverview(env)
              : cmd === "review"
                ? await reviewOverview(env)
                : cmd === "plan"
                  ? await planViewFor(env, url.searchParams.get("date") ?? todayIST())
                  : cmd === "mission"
                    ? (await missionViewFor(env)).text
                    : cmd === "stats"
                      ? await statsView(env)
                      : await missionControlView(env, cmd);
        return new Response(text, { headers: { "content-type": "text/plain; charset=utf-8" } });
      } catch (e) {
        return new Response(`failed: ${e instanceof Error ? e.message : String(e)}`, { status: 500 });
      }
    }

    // Plan exercise endpoint (tests plan_day's full deterministic path without
    // the model): /internal/plan?key=…[&date=…][&revise=1][&reason=…][&from_time=…]
    if (request.method === "GET" && url.pathname === "/internal/plan") {
      if (url.searchParams.get("key") !== env.BRIEFING_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      const args: Record<string, unknown> = {};
      if (url.searchParams.get("date")) args.date = url.searchParams.get("date");
      if (url.searchParams.get("revise") === "1") args.revise = true;
      if (url.searchParams.get("reason")) args.reason = url.searchParams.get("reason");
      if (url.searchParams.get("from_time")) args.from_time = url.searchParams.get("from_time");
      if (url.searchParams.get("window_start")) args.window_start = url.searchParams.get("window_start");
      if (url.searchParams.get("window_end")) args.window_end = url.searchParams.get("window_end");
      try {
        // Optional item status transition (tests update_plan_item without the model).
        if (url.searchParams.get("item")) {
          const text = await updatePlanItem(env, {
            item_id: Number(url.searchParams.get("item")),
            status: url.searchParams.get("item_status") ?? "done",
            note: url.searchParams.get("note"),
          });
          return new Response(text, { headers: { "content-type": "text/plain; charset=utf-8" } });
        }
        const text = await planDay(env, args, "internal:test");
        return new Response(text, { headers: { "content-type": "text/plain; charset=utf-8" } });
      } catch (e) {
        return new Response(`failed: ${e instanceof Error ? e.message : String(e)}`, { status: 500 });
      }
    }

    // Real-whisper smoke test (no Telegram needed):
    //   POST /internal/voice-test?key=<BRIEFING_KEY>
    //   body: {"audio_base64": "<base64 audio bytes>", "mime": "audio/wav"}
    // Proves the Workers AI binding + model + transcriber plumbing end to end.
    if (request.method === "POST" && url.pathname === "/internal/voice-test") {
      if (url.searchParams.get("key") !== env.BRIEFING_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
      let audioBase64: unknown;
      let mime: string | undefined;
      try {
        const body = (await request.json()) as { audio_base64?: unknown; mime?: unknown };
        audioBase64 = body.audio_base64;
        mime = typeof body.mime === "string" ? body.mime : undefined;
      } catch {
        return json({ ok: false, error: "body must be JSON" }, 400);
      }
      if (typeof audioBase64 !== "string" || !audioBase64) {
        return json({ ok: false, error: "audio_base64 (base64 string) is required" }, 400);
      }
      try {
        const bytes = base64ToArrayBuffer(audioBase64);
        const t0 = Date.now();
        const result = await createWorkersAiWhisper(env.AI).transcribe(bytes, { mime });
        const segs = result.segments ?? [];
        return json({
          ok: true,
          text: result.text,
          language: result.language ?? null,
          // Phase 3: quality metadata for the benchmark + audits
          // (docs/voice-diagnosis.md §8). confidence null = no segments.
          confidence: classifyConfidence(result) ?? null,
          language_probability: result.languageProbability ?? null,
          marker_language: displayLanguage(result) ?? null,
          duration_sec: result.durationSec ?? null,
          duration_after_vad_sec: result.durationAfterVadSec ?? null,
          word_count: result.wordCount ?? null,
          segments: segs.length
            ? {
                count: segs.length,
                avg_logprob_mean:
                  segs.reduce((n, s) => n + (s.avg_logprob ?? 0), 0) / segs.length,
                compression_ratio_max: segs.reduce((m, s) => Math.max(m, s.compression_ratio ?? 0), 0),
                no_speech_prob_max: segs.reduce((m, s) => Math.max(m, s.no_speech_prob ?? 0), 0),
              }
            : null,
          bytes: bytes.byteLength,
          ms: Date.now() - t0,
        });
      } catch (e) {
        return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
      }
    }

    // Task-ledger smoke test (no LLM needed):
    //   POST /internal/task-test?key=<BRIEFING_KEY>
    //   body: {"action":"system_info","params":{},"reason":"e2e"}
    // Creates a real task through the same createTask path the model tool uses.
    if (request.method === "POST" && url.pathname === "/internal/task-test") {
      if (url.searchParams.get("key") !== env.BRIEFING_KEY) return new Response("forbidden", { status: 403 });
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      let action: unknown;
      let params: unknown;
      let reason: unknown;
      try {
        const body = (await request.json()) as { action?: unknown; params?: unknown; reason?: unknown };
        action = body.action;
        params = body.params;
        reason = body.reason;
      } catch {
        return json({ ok: false, error: "body must be JSON" }, 400);
      }
      // Route to the requester's home chat so completion notices land there.
      const home = await env.DB.prepare("SELECT value FROM meta WHERE key = 'home_chat'").first<{ value: string }>();
      const chatId = home ? Number(home.value) : 0;
      const res = await createTask(
        env,
        { action: String(action ?? ""), params: (params as Record<string, unknown>) ?? {} },
        "internal:test",
        chatId,
        typeof reason === "string" ? reason : "internal test",
      );
      return json(res, res.ok ? 200 : 400);
    }

    // Manual reminder sweep + state dump for testing (key-protected):
    //   GET /internal/reminders?key=<BRIEFING_KEY>[&state=1]
    // Runs one sweep immediately (same code path as the */15 cron) and, with
    // &state=1, returns the reminder rows as JSON for verification.
    if (request.method === "GET" && url.pathname === "/internal/reminders") {
      if (url.searchParams.get("key") !== env.BRIEFING_KEY) return new Response("forbidden", { status: 403 });
      const summary = await handleReminderSweep(env);
      if (url.searchParams.get("state") === "1") {
        const rows = await env.DB
          .prepare("SELECT id, kind, title, due_at, recurrence, status, delivery_attempts, snooze_count, last_error, delivered_at, created_at, updated_at FROM reminders ORDER BY created_at DESC LIMIT 50")
          .all();
        return new Response(JSON.stringify({ summary, rows: rows.results ?? [] }, null, 2), {
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
      return new Response(summary, { headers: { "content-type": "text/plain; charset=utf-8" } });
    }

    // Health snapshot for external guards / debugging (key-protected):
    //   GET /internal/status?key=<BRIEFING_KEY>
    if (request.method === "GET" && url.pathname === "/internal/status") {
      if (url.searchParams.get("key") !== env.BRIEFING_KEY) return new Response("forbidden", { status: 403 });
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      try {
        const lastRun = await env.DB.prepare("SELECT value FROM meta WHERE key = 'watchtower_last_run'").first<{ value: string }>();
        const estop = await getEstop(env);
        const monitors = await env.DB.prepare("SELECT COUNT(*) AS n FROM monitors WHERE status = 'active'").first<{ n: number }>();
        const tasks = await env.DB.prepare("SELECT COUNT(*) AS n FROM tasks WHERE status IN ('QUEUED','RUNNING','WAITING_FOR_DEVICE','WAITING_FOR_APPROVAL')").first<{ n: number }>();
        const autoRuns = await env.DB.prepare("SELECT COUNT(*) AS n FROM automation_runs WHERE status IN ('DISPATCHED','RUNNING')").first<{ n: number }>();
        const lastVoice = await env.DB.prepare("SELECT created_at FROM voice_notes ORDER BY created_at DESC LIMIT 1").first<{ created_at: string }>();
        const dvoiceToday = await env.DB
          .prepare("SELECT COUNT(*) AS n FROM device_voice WHERE created_at >= ?")
          .bind(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`)
          .first<{ n: number }>();
        return json({
          ok: true,
          time: new Date().toISOString(),
          watchtower_last_run: lastRun?.value ?? null,
          monitors_active: monitors?.n ?? 0,
          auto_runs_open: autoRuns?.n ?? 0,
          tasks_open: tasks?.n ?? 0,
          last_voice_note: lastVoice?.created_at ?? null,
          device_voice_today: dvoiceToday?.n ?? 0,
          estop: estop.active,
        });
      } catch (e) {
        return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
      }
    }

    // ---------- Automation (ORBIT 4.0 Phase 5) ----------

    // n8n result callback: the n8n workflow POSTs {run_id, status, detail}
    // with header x-orbit-callback-token after it finishes. The token is the
    // only credential — compare constant-time; runs transition exactly once.
    if (request.method === "POST" && url.pathname === "/internal/n8n-callback") {
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (!env.N8N_CALLBACK_TOKEN) return json({ ok: false, error: "callback not configured" }, 503);
      const provided = request.headers.get("x-orbit-callback-token") ?? "";
      if (!provided || !hashEquals(provided, env.N8N_CALLBACK_TOKEN)) return json({ ok: false, error: "forbidden" }, 401);
      let body: { run_id?: unknown; status?: unknown; detail?: unknown };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return json({ ok: false, error: "invalid JSON" }, 400);
      }
      const runId = typeof body.run_id === "string" ? body.run_id : "";
      const statusRaw = typeof body.status === "string" ? body.status : "";
      const mapped = mapCallbackStatus(statusRaw);
      if (!runId || !mapped) return json({ ok: false, error: "run_id and a known status are required" }, 400);
      const run = await env.DB
        .prepare("SELECT id, kind, target, chat_id, status FROM automation_runs WHERE id = ? AND kind = 'n8n'")
        .bind(runId)
        .first<{ id: string; kind: AutoKind; target: string; chat_id: number; status: AutoStatus }>();
      if (!run) return json({ ok: false, error: "unknown n8n run" }, 404);
      const detail = typeof body.detail === "string" && body.detail ? body.detail.slice(0, 300) : mapped.detail;
      const transitioned = await finishAutoRun(env, run, mapped.status, statusRaw.toLowerCase(), detail);
      await audit(env, "system:n8n", "auto_callback", undefined, runId, `${statusRaw} → ${mapped.status}${transitioned ? "" : " (already terminal)"}`);
      return json({ ok: true, transitioned });
    }

    // ---------- Device agent API (ORBIT 4.0 Phase 2) ----------
    // Auth model: pairing exchanges a short code for a 256-bit bearer token
    // (shown once, stored only as sha256). Poll/complete require the bearer.

    const jsonRes = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });

    // POST /device/pair { code, name, platform } → { device_id, token } (token once)
    if (request.method === "POST" && url.pathname === "/device/pair") {
      let body: { code?: unknown; name?: unknown; platform?: unknown };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return jsonRes({ ok: false, error: "body must be JSON" }, 400);
      }
      const code = typeof body.code === "string" ? body.code.trim() : "";
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 32) : "desktop";
      const platform = typeof body.platform === "string" ? body.platform.slice(0, 64) : null;
      const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'pairing'").first<{ value: string }>();
      if (!row) return jsonRes({ ok: false, error: "no pairing code requested — run /pair <name> in Telegram first" }, 403);
      let expected = "";
      let issuedAt = 0;
      try {
        const p = JSON.parse(row.value) as { code: string; created: string };
        expected = p.code;
        issuedAt = Date.parse(p.created);
      } catch {
        return jsonRes({ ok: false, error: "pairing record corrupt" }, 500);
      }
      // 10-minute TTL, single-use (row deleted on success or wrong-code burn).
      if (!Number.isFinite(issuedAt) || Date.now() - issuedAt > 10 * 60 * 1000 || !hashEquals(code, expected)) {
        await env.DB.prepare("DELETE FROM meta WHERE key = 'pairing'").run();
        await audit(env, "device", "pairing_failed", undefined, undefined, `ip ${request.headers.get("cf-connecting-ip") ?? "?"}`);
        return jsonRes({ ok: false, error: "invalid or expired pairing code" }, 403);
      }
      await env.DB.prepare("DELETE FROM meta WHERE key = 'pairing'").run(); // single-use
      const token = generateDeviceToken();
      const tokenHash = await hashToken(token);
      const deviceId = await nextId(env.DB, "dev");
      await env.DB
        .prepare(
          "INSERT INTO devices (id, name, token_hash, status, platform, paired_at) VALUES (?, ?, ?, 'active', ?, ?)",
        )
        .bind(deviceId, name, tokenHash, platform, new Date().toISOString())
        .run();
      await audit(env, "device", "paired", undefined, deviceId, `${name} (${platform ?? "?"})`);
      // token returned exactly once — never retrievable again.
      return jsonRes({ ok: true, device_id: deviceId, token, server: url.origin });
    }

    // Shared bearer auth for poll/complete.
    const authDevice = async (): Promise<{ id: string; name: string } | null> => {
      const auth = request.headers.get("authorization") ?? "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      if (!token) return null;
      const hash = await hashToken(token);
      const dev = await env.DB
        .prepare("SELECT id, name FROM devices WHERE token_hash = ? AND status = 'active'")
        .bind(hash)
        .first<{ id: string; name: string }>();
      return dev ?? null;
    };

    // POST /device/poll → { estop, tasks: [{id, action, params}] }
    // Claims due tasks atomically (QUEUED→RUNNING) and heartbeats last_seen.
    if (request.method === "POST" && url.pathname === "/device/poll") {
      const device = await authDevice();
      if (!device) return jsonRes({ ok: false, error: "unauthorized" }, 401);
      await env.DB
        .prepare("UPDATE devices SET last_seen_at = ?, last_ip = ? WHERE id = ?")
        .bind(new Date().toISOString(), request.headers.get("cf-connecting-ip") ?? null, device.id)
        .run();
      // Expire anything past its window before claiming.
      const expired = await env.DB
        .prepare("UPDATE tasks SET status = 'EXPIRED', error = 'expired', updated_at = ? WHERE status IN ('QUEUED','WAITING_FOR_DEVICE','WAITING_FOR_APPROVAL') AND expires_at <= ? RETURNING id")
        .bind(new Date().toISOString(), new Date().toISOString())
        .all<{ id: string }>();
      for (const t of expired.results ?? []) await audit(env, "system", "task_expired", t.id, device.id);
      await recoverStaleClaims(env);
      const claimed = await claimTasks(env, device.id);
      const estop = await getEstop(env);
      return jsonRes({
        ok: true,
        device_id: device.id,
        estop: estop.active,
        tasks: claimed.map((t) => ({
          id: t.id,
          action: t.action,
          params: JSON.parse(t.params_json) as Record<string, unknown>,
        })),
      });
    }

    // POST /device/heartbeat { task_id } → refresh claimed_at for a RUNNING
    // task this device owns. Long executions (agent runs) ping every ~30s so
    // stale-claim recovery never requeues work that is still alive; a dead
    // device stops pinging and its claim is recovered as before.
    if (request.method === "POST" && url.pathname === "/device/heartbeat") {
      const device = await authDevice();
      if (!device) return jsonRes({ ok: false, error: "unauthorized" }, 401);
      let taskId = "";
      try {
        taskId = String(((await request.json()) as { task_id?: unknown }).task_id ?? "");
      } catch {
        return jsonRes({ ok: false, error: "body must be JSON" }, 400);
      }
      const updated = await env.DB
        .prepare("UPDATE tasks SET claimed_at = ?, updated_at = ? WHERE id = ? AND status = 'RUNNING' AND device_id = ? RETURNING id")
        .bind(new Date().toISOString(), new Date().toISOString(), taskId, device.id)
        .first<{ id: string }>();
      return jsonRes(updated ? { ok: true, task_id: taskId } : { ok: false, error: "not a running task of this device" });
    }

    // POST /device/complete { task_id, result } → VERIFYING → verified → COMPLETED/FAILED
    if (request.method === "POST" && url.pathname === "/device/complete") {
      const device = await authDevice();
      if (!device) return jsonRes({ ok: false, error: "unauthorized" }, 401);
      let body: { task_id?: unknown; result?: unknown };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return jsonRes({ ok: false, error: "body must be JSON" }, 400);
      }
      const taskId = typeof body.task_id === "string" ? body.task_id : "";
      if (!taskId) return jsonRes({ ok: false, error: "task_id required" }, 400);
      const outcome = await completeTask(env, taskId, device.id, body.result);
      // Completion notice goes back to the requesting chat (best effort).
      if (outcome.status === "COMPLETED" || outcome.status === "FAILED") {
        const task = await env.DB
          .prepare("SELECT chat_id, action FROM tasks WHERE id = ?")
          .bind(taskId)
          .first<{ chat_id: number | null; action: string }>();
        if (task?.chat_id) {
          const notice =
            outcome.status === "COMPLETED"
              ? `✅ ${taskId} ${task.action} — ${outcome.detail}`
              : `❌ ${taskId} ${task.action} FAILED — ${outcome.detail}`;
          await sendText(env, task.chat_id, notice).catch(() => {});
        }
      }
      return jsonRes({ ok: outcome.ok, status: outcome.status, detail: outcome.detail });
    }

    // POST /device/voice (ORBIT 4.0 Phase 6): the desktop's push-to-talk
    // upload. Raw WAV body + x-orbit-utterance (client idempotency key) +
    // optional x-orbit-duration advisory. Same fail-closed transcription rules
    // as Telegram voice, routed through the same handleMessage pipeline; the
    // replies it sends are captured (AsyncLocalStorage) and returned so the
    // device can speak them. Audio bytes are discarded after transcription —
    // device_voice keeps metadata/transcript/reply only (spec retention rule).
    if (request.method === "POST" && url.pathname === "/device/voice") {
      const device = await authDevice();
      if (!device) return jsonRes({ ok: false, error: "unauthorized" }, 401);

      const utteranceId = (request.headers.get("x-orbit-utterance") ?? "").trim();
      if (!DEVICE_UTTERANCE_RE.test(utteranceId)) {
        await audit(env, "device", "voice_rejected", undefined, device.id, "missing/invalid x-orbit-utterance header");
        return jsonRes({ ok: false, error: "x-orbit-utterance header required (8-64 chars of [A-Za-z0-9_-])" }, 400);
      }
      const advisoryRaw = Number(request.headers.get("x-orbit-duration"));
      const advisorySec = Number.isFinite(advisoryRaw) && advisoryRaw > 0 ? advisoryRaw : null;
      const bytes = await request.arrayBuffer();

      const v = validateDeviceUtterance({
        utteranceId,
        bytes,
        contentType: request.headers.get("content-type"),
        advisorySec,
      });
      if (!v.ok) {
        // Record the rejection (best effort) so limits stay auditable.
        await env.DB
          .prepare(
            "INSERT INTO device_voice (id, device_id, utterance_id, status, duration_sec, size_bytes, error, created_at, processed_at) VALUES (?, ?, ?, 'failed', NULL, ?, ?, ?, ?) ON CONFLICT(utterance_id) DO NOTHING",
          )
          .bind(
            await nextId(env.DB, "dvoice"),
            device.id,
            utteranceId,
            bytes.byteLength,
            v.detail,
            new Date().toISOString(),
            new Date().toISOString(),
          )
          .run()
          .catch(() => undefined);
        await audit(env, "device", "voice_rejected", undefined, device.id, `${utteranceId}: ${v.detail}`);
        return jsonRes({ ok: false, error: v.detail, reply: v.reply }, 400);
      }

      // Routing context: the home chat (never fall back to 0) and the
      // primary allowlisted user — a voice turn is always the owner's turn.
      const home = await env.DB
        .prepare("SELECT value FROM meta WHERE key = 'home_chat'")
        .first<{ value: string }>();
      const homeChat = home ? Number(home.value) : NaN;
      if (!Number.isFinite(homeChat) || homeChat === 0) {
        return jsonRes(
          {
            ok: false,
            error: "no home chat configured",
            reply: "ORBIT has no home chat yet — send /start to the bot on Telegram first.",
          },
          409,
        );
      }
      const userId = Number(env.ALLOWED_USERS.split(",")[0]?.trim());
      if (!Number.isFinite(userId)) {
        return jsonRes({ ok: false, error: "ALLOWED_USERS is not configured" }, 500);
      }

      // Dedup: one pipeline run per utterance id. A retry after a lost
      // response gets the stored result instead of a second transcription.
      const claimed = await env.DB
        .prepare(
          "INSERT INTO device_voice (id, device_id, utterance_id, status, duration_sec, size_bytes, created_at) VALUES (?, ?, ?, 'queued', ?, ?, ?) ON CONFLICT(utterance_id) DO NOTHING RETURNING id",
        )
        .bind(await nextId(env.DB, "dvoice"), device.id, utteranceId, v.durationSec, bytes.byteLength, new Date().toISOString())
        .first<{ id: string }>();
      if (!claimed) {
        const row = await env.DB
          .prepare("SELECT status, transcript, language, reply, task_ids, error FROM device_voice WHERE utterance_id = ?")
          .bind(utteranceId)
          .first<{
            status: string;
            transcript: string | null;
            language: string | null;
            reply: string | null;
            task_ids: string | null;
            error: string | null;
          }>();
        if (row?.status === "done") {
          return jsonRes({
            ok: true,
            utterance_id: utteranceId,
            duplicate: true,
            status: "done",
            transcript: row.transcript ?? "",
            language: row.language,
            reply: row.reply ?? "",
            task_ids: parseStoredTaskIds(row.task_ids),
          });
        }
        if (row?.status === "failed") {
          return jsonRes({
            ok: false,
            utterance_id: utteranceId,
            duplicate: true,
            status: "failed",
            error: row.error ?? "failed",
            reply: row.reply ?? "",
          });
        }
        // Still processing: the original request owns this run — never start
        // a second transcription of the same utterance.
        return jsonRes({ ok: true, utterance_id: utteranceId, duplicate: true, status: "processing" });
      }

      // Persist the terminal state exactly once per utterance.
      const finishRow = (fields: {
        status: "done" | "failed";
        transcript: string | null;
        language: string | null;
        confidence: string | null;
        reply: string | null;
        error: string | null;
        taskIds: string[];
      }) =>
        env.DB
          .prepare(
            "UPDATE device_voice SET status = ?, transcript = ?, language = ?, confidence = ?, reply = ?, error = ?, task_ids = ?, processed_at = ? WHERE utterance_id = ?",
          )
          .bind(
            fields.status,
            fields.transcript,
            fields.language,
            fields.confidence,
            fields.reply,
            fields.error,
            JSON.stringify(fields.taskIds),
            new Date().toISOString(),
            utteranceId,
          )
          .run();

      // Transcribe (Workers AI whisper — separate free pool from OpenRouter;
      // the bytes are discarded the moment this returns).
      type TranscribeResult =
        | {
            ok: true;
            outcome: ReturnType<typeof transcriptionOutcome>;
            confidence?: ConfidenceTier;
            markerLanguage?: string;
          }
        | { ok: false; error: string };
      const transcribed: TranscribeResult = await (async () => {
        try {
          const raw = await withRetry(() => createWorkersAiWhisper(env.AI).transcribe(bytes), 2);
          return {
            ok: true as const,
            outcome: transcriptionOutcome(raw),
            confidence: classifyConfidence(raw),
            markerLanguage: displayLanguage(raw),
          };
        } catch (e) {
          return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
        }
      })();

      if (!transcribed.ok) {
        const err = transcribed.error;
        const reply = "Couldn't transcribe that recording — speech recognition failed. Try again, or type your message.";
        await finishRow({
          status: "failed",
          transcript: null,
          language: null,
          confidence: null,
          reply,
          error: err.slice(0, 300),
          taskIds: [],
        });
        await audit(env, "device", "voice_failed", undefined, device.id, `${utteranceId}: ${err.slice(0, 120)}`);
        return jsonRes({ ok: false, utterance_id: utteranceId, error: err.slice(0, 300), reply });
      }

      const outcome = transcribed.outcome;
      if (!outcome.proceed) {
        // Empty/noise transcript: fail closed — no LLM call, nothing captured.
        await finishRow({
          status: "failed",
          transcript: null,
          language: null,
          confidence: transcribed.confidence ?? null,
          reply: outcome.reply,
          error: outcome.detail,
          taskIds: [],
        });
        await audit(env, "device", "voice_failed", undefined, device.id, `${utteranceId}: ${outcome.detail}`);
        return jsonRes({ ok: false, utterance_id: utteranceId, error: outcome.detail, reply: outcome.reply });
      }

      // Same pipeline as typed messages: tools, smart capture, approvals, and
      // the prompt's voice rule (heard dates are confirmed, never trusted).
      // Replies are captured passively — Telegram still receives them. The
      // route error travels out as the capture value (a closure assignment
      // would be invisible to TypeScript's control-flow analysis).
      const routeStartIso = new Date().toISOString();
      const route = await withReplyCapture(async (): Promise<string | null> => {
        try {
          await handleMessage(
            env,
            homeChat,
            userId,
            wrapTranscript(outcome.text, transcribed.markerLanguage, transcribed.confidence),
          );
          return null;
        } catch (e) {
          return e instanceof Error ? e.message : String(e);
        }
      });
      const routeError = route.value;
      const reply = joinReplies(route.replies);

      // Tasks created while this utterance was handled (best-effort attribution
      // by time window: a concurrent Telegram task can only be reported here
      // too — never hidden from its own chat).
      const newTasks = await env.DB
        .prepare("SELECT id FROM tasks WHERE chat_id = ? AND created_at >= ? ORDER BY created_at")
        .bind(homeChat, routeStartIso)
        .all<{ id: string }>();
      const taskIds = (newTasks.results ?? []).map((t) => t.id);

      if (routeError) {
        const spoken = reply || "ORBIT hit an error running that — check Telegram for details.";
        await finishRow({
          status: "failed",
          transcript: outcome.text,
          language: outcome.language ?? null,
          confidence: transcribed.confidence ?? null,
          reply: spoken,
          error: routeError.slice(0, 300),
          taskIds,
        });
        await audit(env, "device", "voice_failed", undefined, device.id, `${utteranceId}: route ${routeError.slice(0, 120)}`);
        return jsonRes({
          ok: false,
          utterance_id: utteranceId,
          status: "failed",
          transcript: outcome.text,
          language: outcome.language ?? null,
          reply: spoken,
          error: routeError.slice(0, 300),
          task_ids: taskIds,
        });
      }

      await finishRow({
        status: "done",
        transcript: outcome.text,
        language: outcome.language ?? null,
        confidence: transcribed.confidence ?? null,
        reply,
        error: null,
        taskIds,
      });
      await audit(
        env,
        "device",
        "voice_utterance",
        undefined,
        device.id,
        `${utteranceId}: "${outcome.text.slice(0, 80)}" → ${taskIds.length} task(s)`,
      );
      return jsonRes({
        ok: true,
        utterance_id: utteranceId,
        status: "done",
        transcript: outcome.text,
        language: outcome.language ?? null,
        reply,
        task_ids: taskIds,
      });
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
          // ORBIT 5.1 health fix: any uncaught error used to vanish into the
          // logs and the user saw nothing. Now we still try to tell them.
          ctx.waitUntil(
            handleMessage(env, msg.chat.id, msg.from.id, msg.text).catch(async (e) => {
              console.error("handleMessage", e);
              try {
                await sendText(env, msg.chat.id, "Hit an error processing that — try again in a moment.");
              } catch {
                // Telegram unreachable too — nothing more we can do.
              }
            }),
          );
        }
      }

      // Voice notes / audio files (ORBIT 4.0 Phase 1): transcribe, then run
      // the transcript through the same handleMessage pipeline as text.
      const voiceFile = msg?.voice ?? msg?.audio;
      if (voiceFile && msg?.from) {
        const allowed = env.ALLOWED_USERS.split(",").map((s) => s.trim());
        ctx.waitUntil(
          processVoiceNote(env, {
            chatId: msg.chat.id,
            userId: msg.from.id,
            messageId: msg.message_id,
            file: voiceFile,
            senderAllowed: allowed.includes(String(msg.from.id)),
            privateChat: msg.chat.type === "private",
          }).catch((e) => console.error("processVoiceNote", e)),
        );
      }

      // Inline button taps: refresh buttons + mission action buttons.
      const cb = update.callback_query;
      if (cb) {
        const allowed = env.ALLOWED_USERS.split(",").map((s) => s.trim());
        if (allowed.includes(String(cb.from.id)) && cb.data?.startsWith("refresh:")) {
          ctx.waitUntil(
            (async () => {
              await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
              const command = cb.data!.slice("refresh:".length);
              const chatId = cb.message?.chat.id ?? 0;
              if (chatId) {
                const view = await missionControlView(env, command, chatId);
                const markup = {
                  inline_keyboard: [[{ text: "↻ Refresh", callback_data: `refresh:${command}` }]],
                };
                await sendText(env, chatId, view, markup);
              }
            })().catch((e) => console.error("callback", e)),
          );
        } else if (allowed.includes(String(cb.from.id)) && cb.data?.startsWith("m:")) {
          // Mission buttons: m:done:<item> | m:post:<item> | m:refresh
          ctx.waitUntil(
            (async () => {
              const chatId = cb.message?.chat.id ?? 0;
              if (!chatId) {
                await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
                return;
              }
              const [, action, rawId] = cb.data!.split(":");
              const itemId = Number(rawId);
              let error = "";
              if ((action === "done" || action === "post") && Number.isInteger(itemId) && itemId > 0) {
                const status = action === "done" ? "done" : "postponed";
                const res = await updatePlanItem(env, {
                  item_id: itemId,
                  status,
                  note: action === "post" ? "postponed via /mission" : undefined,
                });
                if (res.startsWith("error")) {
                  error = res;
                } else if (action === "post") {
                  // Re-place remaining work: append-only revision, never silent.
                  await planDay(env, { date: todayIST(), revise: true, reason: "postponed via /mission" }, "mission");
                } else {
                  // Done on the objective also closes the underlying commitment.
                  const item = await env.DB
                    .prepare("SELECT record_id FROM plan_items WHERE id = ?")
                    .bind(itemId)
                    .first<{ record_id: string | null }>();
                  if (item?.record_id) await setRecordStatus(env, { record_id: item.record_id, status: "done" });
                }
              }
              if (error) {
                await tg(env, "answerCallbackQuery", { callback_query_id: cb.id, text: error, show_alert: true });
                return;
              }
              await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
              const { text, markup } = await missionViewFor(env);
              await sendText(env, chatId, text, markup);
            })().catch((e) => console.error("mission callback", e)),
          );
        } else if (allowed.includes(String(cb.from.id)) && cb.data?.startsWith("rem:")) {
          // Reminder buttons (Phase 2): protocol tokens, no model — Done /
          // Snooze / Reschedule / Stop work even when the quota is spent.
          ctx.waitUntil(handleReminderCallback(env, cb).catch((e) => console.error("reminder callback", e)));
        } else {
          // Always acknowledge, even for ignored taps, or the spinner sticks.
          ctx.waitUntil(tg(env, "answerCallbackQuery", { callback_query_id: cb.id }).catch(() => {}));
        }
      }
      return new Response("ok");
    }

    return new Response("not found", { status: 404 });
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Four crons (free-plan trigger cap), quota-aware: briefing 02:30 UTC
    // (08:00 IST) + follow-up digest (deterministic, separate ledger);
    // discovery 14:30 UTC (20:00 IST) — LLM jobs spaced 12h apart. Proactive
    // 00:30 UTC (06:00 IST) is deterministic (free). Weekly review Sunday
    // 14:00 UTC (20:00 IST) costs 1 LLM call/week. All idempotent via cron_runs.
    const cron = controller.cron;
    if (cron === "*/15 * * * *") {
      // Watchtower sweep (5th cron slot, freed when legacy cronwatch was
      // removed): interval-aware monitor checks + dedup'd Telegram alerts.
      // Same tick also keeps automation runs moving (Phase 5) — status
      // polling, completion notifications, 6h no-confirmation timeouts.
      // Phase 2: the reminder sweep rides this same slot (no new trigger —
      // free-plan cron cap is 5): atomic claims make overlapping runs safe.
      ctx.waitUntil(
        Promise.all([handleWatchSweep(env), handleAutoSweep(env), handleReminderSweep(env)])
          .then(([w, a, r]) => console.log(`watchtower: ${w} | automation: ${a} | reminders: ${r}`)),
      );
    } else if (cron === "30 14 * * *") {
      ctx.waitUntil(runDiscovery(env).then((r) => console.log("discovery:", r)));
      // ORBIT 5.1: casual check-in rides the same slot (free-plan cron cap
      // is 5) — separate claim ledger, zero LLM calls, capped by config.
      ctx.waitUntil(runCasualCheckin(env).then((r) => console.log("checkin:", r)));
    } else if (cron === "30 0 * * *") {
      ctx.waitUntil(runProactive(env).then((r) => console.log("proactive:", r)));
    } else if (cron === "0 14 * * 7") {
      ctx.waitUntil(runWeekly(env).then((r) => console.log("weekly:", r)));
    } else {
      // Morning briefing (08:00 IST) + follow-up digest. Separate ledgers, so
      // each is independently idempotent; both are deterministic/free except
      // the briefing's single model call.
      ctx.waitUntil(runBriefing(env).then((r) => console.log("briefing:", r)));
      ctx.waitUntil(runFollowups(env).then((r) => console.log("followups:", r)));
    }
  },
} satisfies ExportedHandler<Env>;
