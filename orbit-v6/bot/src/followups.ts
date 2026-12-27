// Intelligent follow-ups — pure selection logic, unit-tested (vitest).
//
// Spam avoidance is structural, not prompt-dependent:
// - one digest message per day (never one message per item),
// - at most one follow-up per target per day (priority kind wins),
// - the ledger (followups table) blocks duplicates across runs,
// - a daily item cap,
// - quiet hours suppress everything.
// Everything here is deterministic — zero model calls.

export type FollowupKind = "overdue" | "due_today" | "drift" | "stale";

export interface FollowupTarget {
  id: string;
  body: string;
  kind?: FollowupKind; // pre-resolved kind (overdue/due_today/stale/drift)
  due_date?: string | null;
  ageDays?: number;
  postponeCount?: number;
}

export interface FollowupInput {
  day: string;
  nowMinutes: number;            // minutes since midnight IST
  quiet: { start: number; end: number }; // minutes; may wrap (e.g. 21:00→07:00)
  maxItems: number;
  /** `${target_id}:${kind}:${day}` entries already in the ledger. */
  sent: ReadonlySet<string>;
  overdue: FollowupTarget[];
  dueToday: FollowupTarget[];
  /** Records already completed in today's plan — never nudged about them. */
  doneToday: ReadonlySet<string>;
  drift: FollowupTarget[];       // repeatedly postponed (count >= threshold)
  stale: FollowupTarget[];       // old, open, no due date
  postponeThreshold: number;
}

export interface FollowupItem {
  target_id: string;
  body: string;
  kind: FollowupKind;
  line: string;
}

export function inQuiet(nowMinutes: number, quiet: { start: number; end: number }): boolean {
  const { start, end } = quiet;
  if (start === end) return false;
  return start < end ? nowMinutes >= start && nowMinutes < end : nowMinutes >= start || nowMinutes < end;
}

/** Priority order within a target: overdue > due_today > drift > stale. */
const KIND_RANK: Record<FollowupKind, number> = { overdue: 0, due_today: 1, drift: 2, stale: 3 };

const lineFor = (t: FollowupTarget, kind: FollowupKind): string => {
  switch (kind) {
    case "overdue":
      return `- ${t.body} — overdue since ${t.due_date}. Reply: done, or a new date to reschedule. (${t.id})`;
    case "due_today":
      return `- ${t.body} — due today. Done, or postpone? (${t.id})`;
    case "drift":
      return `- ${t.body} — postponed ${t.postponeCount}× now. Still relevant, or close it? (${t.id})`;
    case "stale":
      return `- ${t.body} — untouched for ${t.ageDays}d with no due date. Still relevant? (${t.id})`;
  }
};

export function selectFollowups(i: FollowupInput): FollowupItem[] {
  if (inQuiet(i.nowMinutes, i.quiet)) return [];

  // Build one candidate per target with its highest-priority applicable kind.
  const byTarget = new Map<string, { target: FollowupTarget; kind: FollowupKind }>();
  const offer = (t: FollowupTarget, kind: FollowupKind) => {
    if (i.doneToday.has(t.id)) return; // completed today → no nudge
    const existing = byTarget.get(t.id);
    if (!existing || KIND_RANK[kind] < KIND_RANK[existing.kind]) byTarget.set(t.id, { target: t, kind });
  };
  for (const t of i.overdue) offer(t, "overdue");
  for (const t of i.dueToday) offer(t, "due_today");
  for (const t of i.drift) {
    if ((t.postponeCount ?? 0) >= i.postponeThreshold) offer(t, "drift");
  }
  for (const t of i.stale) {
    if ((t.ageDays ?? 0) >= 30) offer(t, "stale");
  }

  // Dedup against the ledger, then rank, then cap.
  const items: FollowupItem[] = [];
  for (const [targetId, c] of byTarget) {
    if (i.sent.has(`${targetId}:${c.kind}:${i.day}`)) continue;
    items.push({ target_id: targetId, body: c.target.body, kind: c.kind, line: lineFor(c.target, c.kind) });
  }
  items.sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.target_id.localeCompare(b.target_id));
  return items.slice(0, i.maxItems);
}

export function composeFollowupMessage(items: FollowupItem[], day: string): string {
  return (
    `Follow-up — ${day}\n\n` +
    items.map((x) => x.line).join("\n") +
    "\n\nReply with what happened; I'll update or reschedule."
  );
}

/** SQL-safe ledger key for a selected item (used when marking as sent). */
export function ledgerKey(item: FollowupItem, day: string): string {
  return `${item.target_id}:${item.kind}:${day}`;
}
