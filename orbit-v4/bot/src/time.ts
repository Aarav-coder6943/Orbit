// IST date/time helpers — Asia/Kolkata = UTC+5:30, no DST.
// Every date/time in ORBIT business logic flows through here (v1 bug:
// toISOString() dates are UTC and showed "yesterday" 00:00–05:30 UTC).

const IST = "Asia/Kolkata";

const dateFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: IST,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const timeFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: IST,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const wdFmt = new Intl.DateTimeFormat("en-US", { timeZone: IST, weekday: "short" });

const WD_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Today's date in IST as YYYY-MM-DD (en-CA formats as such). */
export function todayIST(d: Date = new Date()): string {
  return dateFmt.format(d);
}

/** Current IST time as HH:MM (24h). */
export function nowTimeIST(d: Date = new Date()): string {
  return timeFmt.format(d);
}

/** Day-of-week for "now" in IST, 0=Sun. */
export function weekdayIST(d: Date = new Date()): number {
  return WD_INDEX[wdFmt.format(d)];
}

const DAY_MS = 86_400_000;

/** Parse a zero-padded YYYY-MM-DD into a UTC-midnight epoch (date-only math). */
export function dateToUtcMs(dateISO: string): number {
  const [y, m, d] = dateISO.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Day-of-week for a date string, 0=Sun (immune to server timezone). */
export function weekdayOfDate(dateISO: string): number {
  return new Date(dateToUtcMs(dateISO)).getUTCDay();
}

/** Add n days to a date string (handles month/year rollover). */
export function addDays(dateISO: string, n: number): string {
  return new Date(dateToUtcMs(dateISO) + n * DAY_MS).toISOString().slice(0, 10);
}
