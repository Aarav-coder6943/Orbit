// ORBIT 6.0 Stage 4 — relevance engine (P4, plan D5).
//
// Deterministic pure scorer over a structured project + hardware profile.
// The profile is seeded from the spec's known projects/hardware, stored in
// `meta` (no migration), and command-editable (/profile). Items with no
// project fit are DROPPED — never shown (P4: no generic recommendations).
//
// Every recommendation answers all seven required questions: what, why,
// open-source, free, hardware-fit, which-project, try-now.
//
// Nothing here invents: open-source/free verdicts are "unknown" unless the
// text states them, hardware notes only quote stated requirements, and a
// missing project match drops the item instead of guessing a fit.

import { INTEREST_LABELS, type InterestCategory } from "./interests";

// ---------------------------------------------------------------------------
// Profile (seeded from spec §1.3; meta-stored; user-editable)
// ---------------------------------------------------------------------------

export interface ProfileProject {
  name: string;
  description: string;
}

export interface Profile {
  projects: ProfileProject[];
  hardware: string[];
}

export const DEFAULT_PROFILE: Profile = {
  projects: [
    { name: "ORBIT", description: "personal AI assistant on Telegram" },
    { name: "FEEDGUARD", description: "feedguard project" },
    { name: "AI tutor", description: "Cambridge IGCSE tutoring app" },
    { name: "Scope smart glove", description: "smart glove wearable project" },
    { name: "Raspberry Pi", description: "Raspberry Pi hardware projects" },
    { name: "video editing tool", description: "video editing tool" },
    { name: "idea capture system", description: "idea capture system" },
    { name: "Etsy shop", description: "Etsy shop launch" },
    { name: "Gumroad side", description: "Gumroad digital products" },
  ],
  hardware: [
    "Windows laptop — Intel Core 7 240H",
    "NVIDIA RTX 4050 6GB VRAM",
    "16GB RAM",
    "Raspberry Pi 5",
  ],
};

/** Validate untyped meta JSON → a usable profile (or null → default). */
export function parseProfile(raw: unknown): Profile | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.projects) || !Array.isArray(o.hardware)) return null;
  const projects: ProfileProject[] = [];
  for (const p of o.projects) {
    if (!p || typeof p !== "object") continue;
    const name = (p as Record<string, unknown>).name;
    const description = (p as Record<string, unknown>).description;
    if (typeof name === "string" && name.trim() && typeof description === "string") {
      projects.push({ name: name.trim().slice(0, 60), description: description.slice(0, 200) });
    }
  }
  const hardware = o.hardware.filter((h): h is string => typeof h === "string" && !!h.trim())
    .map((h) => h.trim().slice(0, 80));
  if (!projects.length && !o.projects.length) return { projects: [], hardware };
  return { projects, hardware };
}

export function upsertProject(profile: Profile, name: string, description: string): Profile {
  const key = name.trim().toLowerCase();
  const projects = profile.projects.some((p) => p.name.toLowerCase() === key)
    ? profile.projects.map((p) =>
        p.name.toLowerCase() === key
          ? { name: p.name, description: description.slice(0, 200) }
          : p,
      )
    : [...profile.projects, { name: name.trim().slice(0, 60), description: description.slice(0, 200) }];
  return { ...profile, projects };
}

export function removeProject(profile: Profile, name: string): Profile {
  const key = name.trim().toLowerCase();
  return { ...profile, projects: profile.projects.filter((p) => p.name.toLowerCase() !== key) };
}

export function addHardware(profile: Profile, line: string): Profile {
  const t = line.trim().slice(0, 80);
  if (!t || profile.hardware.some((h) => h.toLowerCase() === t.toLowerCase())) return profile;
  return { ...profile, hardware: [...profile.hardware, t] };
}

/** 1-based removal (matches how /profile hw remove is written). */
export function removeHardware(profile: Profile, n: number): Profile {
  if (!Number.isInteger(n) || n < 1 || n > profile.hardware.length) return profile;
  return { ...profile, hardware: profile.hardware.filter((_, i) => i !== n - 1) };
}

export function formatProfile(profile: Profile): string {
  const lines = ["Relevance profile:", "", "Projects:"];
  for (const p of profile.projects) lines.push(`- ${p.name} — ${p.description}`);
  lines.push("", "Hardware:");
  profile.hardware.forEach((h, i) => lines.push(`- ${i + 1}. ${h}`));
  lines.push(
    "",
    "Edit: /profile project <name> | <desc> · /profile project remove <name>",
    "/profile hw <line> · /profile hw remove <n> · /profile reset",
  );
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Tokenization helpers (shared by project + relevance matching)
// ---------------------------------------------------------------------------

const STOPWORDS = new Set([
  "the", "a", "an", "of", "for", "to", "in", "on", "and", "with", "is", "at", "by",
  "your", "you", "this", "that", "from", "as", "or", "it",
]);

/** Naive stem so tutor/tutoring and tool/tools match. */
function stem(t: string): string {
  return t.replace(/(ing|ed|es|s)$/, "") || t;
}

export function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (!raw || raw.length < 2 || STOPWORDS.has(raw)) continue;
    out.add(stem(raw));
  }
  return out;
}

function overlap(itemTokens: Set<string>, target: Set<string>): number {
  if (!target.size) return 0;
  let hits = 0;
  for (const t of target) if (itemTokens.has(t)) hits++;
  return hits / target.size;
}

// ---------------------------------------------------------------------------
// Dimensions
// ---------------------------------------------------------------------------

export interface ScoreableItem {
  title: string;
  excerpt?: string;
  category?: string; // interest category slug (Stage 1)
  license?: string | null; // SPDX id when known (radar evidence)
}

export interface ProjectMatch {
  score: number; // best project token-overlap, 0..1
  matched: string[]; // project names meeting the match threshold
}

export const PROJECT_MATCH_THRESHOLD = 0.5;

export function projectMatch(item: ScoreableItem, profile: Profile): ProjectMatch {
  const hay = tokens(`${item.title} ${item.excerpt ?? ""}`);
  const matched: string[] = [];
  let best = 0;
  for (const p of profile.projects) {
    const nameTokens = tokens(p.name);
    const fullTokens = tokens(`${p.name} ${p.description}`);
    // max(name-only, name+desc): a short name like "ORBIT" must match an
    // item that only mentions the name, without being diluted by the
    // description's extra tokens.
    const score = Math.max(overlap(hay, nameTokens), overlap(hay, fullTokens));
    if (score > best) best = score;
    if (score >= PROJECT_MATCH_THRESHOLD) matched.push(p.name);
  }
  return { score: best, matched };
}

export interface HardwareVerdict {
  fit: number; // 0..1
  notes: string[]; // only stated facts, quoted as requirements
}

/**
 * Compare STATED requirements in the item text against the profile's
 * hardware. No stated requirement → neutral fit with an honest note.
 * Never claims a fit the text doesn't support.
 */
export function hardwareFit(item: ScoreableItem, profile: Profile): HardwareVerdict {
  const text = `${item.title} ${item.excerpt ?? ""}`;
  const hw = profile.hardware.join(" \n ");
  const notes: string[] = [];
  let fit = 0.6; // neutral: nothing stated
  const has = (re: RegExp) => re.test(hw);
  const says = (re: RegExp) => re.test(text);

  const ramNeeded = text.match(/\b(\d+)\s*GB(?:\s*(?:of\s*)?)?(?:system\s*)?RAM\b/i);
  const vramNeeded = text.match(/\b(\d+)\s*GB\s*(?:VRAM|video memory)\b/i);

  if (ramNeeded) {
    const need = Number(ramNeeded[1]);
    const have = has(/(\d+)\s*GB\s*RAM/i) ? Number((hw.match(/(\d+)\s*GB\s*RAM/i) ?? ["", "0"])[1]) : 0;
    if (have && need <= have) {
      fit = Math.max(fit, 0.95);
      notes.push(`needs ${need}GB RAM — fits your ${have}GB`);
    } else if (have) {
      fit = 0.1;
      notes.push(`needs ${need}GB RAM — above your ${have}GB`);
    }
  }
  if (vramNeeded) {
    const need = Number(vramNeeded[1]);
    const have = has(/(\d+)\s*GB\s*VRAM/i) ? Number((hw.match(/(\d+)\s*GB\s*VRAM/i) ?? ["", "0"])[1]) : 0;
    if (have && need <= have) {
      fit = Math.max(fit, 0.95);
      notes.push(`needs ${need}GB VRAM — fits your ${have}GB`);
    } else if (have) {
      fit = Math.min(fit, 0.1);
      notes.push(`needs ${need}GB VRAM — above your ${have}GB`);
    }
  }

  if (says(/\bmacOS only\b|\bMac only\b|Apple Silicon only\b/i)) {
    fit = Math.min(fit, 0.05);
    notes.push("Mac-only — no Mac in your setup");
  } else if (says(/\bCUDA\b|\bNVIDIA GPU\b|GPU acceleration|\bRTX\b/i) && has(/RTX|GPU/i)) {
    fit = Math.max(fit, 0.95);
    notes.push("GPU required — fits your RTX 4050");
  } else if (says(/\bLinux only\b|\bUbuntu only\b/i)) {
    fit = Math.max(fit, 0.9);
    notes.push("Linux-only — fits your Raspberry Pi 5");
  } else if (says(/\bWindows only\b/i)) {
    fit = Math.max(fit, 0.95);
    notes.push("Windows-only — fits your laptop");
  } else if (says(/\bRaspberry Pi\b|\bSBC\b|single-board computer/i)) {
    fit = Math.max(fit, 0.95);
    notes.push("targets Raspberry Pi — fits your Pi 5");
  } else if (says(/\bChrome extension\b|\bbrowser extension\b|\bweb app\b|\bworks in the browser\b/i)) {
    fit = Math.max(fit, 0.9);
    notes.push("runs in a browser — fits your laptop");
  } else if (!notes.length && !ramNeeded && !vramNeeded) {
    notes.push("no stated requirements");
  }

  return { fit, notes };
}

export type Tri = "yes" | "no" | "unknown";

export interface OpennessVerdict {
  openSource: Tri;
  free: Tri;
  score: number;
}

/** Verdicts are only "yes"/"no" when the text or license says so. */
export function openness(item: ScoreableItem): OpennessVerdict {
  const text = `${item.title} ${item.excerpt ?? ""}`;
  const license = item.license?.trim();

  let openSource: Tri = "unknown";
  if (license && license.toUpperCase() !== "NOASSERTION") openSource = "yes";
  else if (/\bopen[- ]?source\b|\bOSS\b|\bMIT licensed\b|\bApache[- ]2/i.test(text)) openSource = "yes";
  else if (/\bproprietary\b|\bclosed[- ]?source\b|\benterprise[- ]only\b/i.test(text)) openSource = "no";

  let free: Tri = "unknown";
  if (/\bfree\b|\bno cost\b|\b\$0\b|\bfree tier\b|\bfreemium\b|\bfree and open\b/i.test(text)) free = "yes";
  else if (/\bpaid\b|\bpricing\b|\bsubscription\b|\$\d+(\.\d+)?\b/i.test(text)) free = "no";

  const score = (openSource === "yes" ? 1 : openSource === "no" ? 0.25 : 0.5) * 0.5
    + (free === "yes" ? 1 : free === "no" ? 0.25 : 0.5) * 0.5;
  return { openSource, free, score };
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

/** Fixed dimension weights (P4 — deterministic, tested). */
export const WEIGHTS = { interest: 0.35, project: 0.3, hardware: 0.2, openness: 0.15 } as const;

/** Below this, or with no project match, an item is dropped (D5). */
export const DROP_THRESHOLD = 0.4;

export interface ScoreResult {
  total: number;
  dimensions: { interest: number; project: number; hardware: number; openness: number };
  matchedProjects: string[];
  hardwareNotes: string[];
  openSource: Tri;
  free: Tri;
  drop: boolean;
  why: string;
}

/**
 * Pure scorer: interest weight (from the Stage 1 effective profile) ×
 * project fit × hardware fit × openness. Missing category → 0.3 (not a
 * free pass). Dropped when no project matches or the total is low.
 */
export function scoreItem(
  item: ScoreableItem,
  profile: Profile,
  interestWeights: Record<string, number>,
): ScoreResult {
  const category = item.category && item.category in interestWeights ? item.category : null;
  const interest = category ? interestWeights[category] : 0.3;

  const proj = projectMatch(item, profile);
  const hw = hardwareFit(item, profile);
  const open = openness(item);

  const total =
    WEIGHTS.interest * interest +
    WEIGHTS.project * proj.score +
    WEIGHTS.hardware * hw.fit +
    WEIGHTS.openness * open.score;

  const drop = proj.matched.length === 0 || total < DROP_THRESHOLD;

  const contributions: Array<[string, number]> = [
    [proj.matched.length ? `directly matches ${proj.matched[0]}` : "", WEIGHTS.project * proj.score],
    [category ? `fits your ${INTEREST_LABELS[category as InterestCategory] ?? category} interest` : "", WEIGHTS.interest * interest],
    [hw.notes[0] && hw.notes[0] !== "no stated requirements" ? hw.notes[0] : "", WEIGHTS.hardware * hw.fit],
    [open.openSource === "yes" ? "open source" : "", WEIGHTS.openness * open.score],
  ];
  contributions.sort((a, b) => b[1] - a[1]);
  const why = contributions.find(([w]) => w)?.[0] ?? "worth a look";

  return {
    total,
    dimensions: { interest, project: proj.score, hardware: hw.fit, openness: open.score },
    matchedProjects: proj.matched,
    hardwareNotes: hw.notes,
    openSource: open.openSource,
    free: open.free,
    drop,
    why,
  };
}

// ---------------------------------------------------------------------------
// Recommendation composer — the 7 required answers (P4)
// ---------------------------------------------------------------------------

/**
 * Render one recommendation answering: what · why · open-source · free ·
 * hardware-fit · which-project · try-now. Dropped items never reach here —
 * composeRecommendations filters them (no generic recs, D5).
 */
export function formatRecommendation(item: ScoreableItem, result: ScoreResult, url?: string): string {
  const lines = [`• ${item.title}`];
  lines.push(`  why: ${result.why}`);
  lines.push(`  open source: ${result.openSource} · free: ${result.free}`);
  lines.push(`  hardware: ${result.hardwareNotes.join("; ")}`);
  lines.push(
    `  project: ${result.matchedProjects.length ? result.matchedProjects.join(", ") : "—"}`,
  );
  lines.push(`  try now: ${url ?? "see source"}`);
  return lines.join("\n");
}

export interface Scored {
  item: ScoreableItem;
  result: ScoreResult;
}

/** Score → drop no-fit items → compose. Nothing generic survives. */
export function composeRecommendations(
  items: ScoreableItem[],
  profile: Profile,
  interestWeights: Record<string, number>,
  urls: Map<string, string> = new Map(),
): { kept: string[]; dropped: number } {
  const kept: string[] = [];
  let dropped = 0;
  for (const item of items) {
    const result = scoreItem(item, profile, interestWeights);
    if (result.drop) {
      dropped++;
      continue;
    }
    kept.push(formatRecommendation(item, result, urls.get(item.title)));
  }
  return { kept, dropped };
}
