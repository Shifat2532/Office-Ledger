// Calendar dates are handled as "YYYY-MM-DD" strings and stored in DATE columns.
// Prisma returns DATE values as Date objects at 00:00 UTC.

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidISODate(s: string): boolean {
  const m = ISO.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return d.getUTCFullYear() === +m[1]! && d.getUTCMonth() === +m[2]! - 1 && d.getUTCDate() === +m[3]!;
}

export function toDate(iso: string): Date {
  const m = ISO.exec(iso);
  if (!m) throw new Error(`invalid date ${iso}`);
  return new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
}

export function toISODate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDaysISO(iso: string, days: number): string {
  const d = toDate(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return toISODate(d);
}

/** Today's date in Bangladesh (Asia/Dhaka), as YYYY-MM-DD. */
export function todayISO(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Last day of the month after the one containing `iso` (e.g. 2026-12-24 → 2027-01-31). */
export function endOfNextMonthISO(iso: string): string {
  const [y, m] = iso.split("-").map(Number) as [number, number];
  return toISODate(new Date(Date.UTC(y, m + 1, 0)));
}

/** First day of the month containing `iso`. */
export function monthStartISO(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

/** "YYYY-MM-DD" → "DD/MM/YYYY" (day first). */
export function formatDMY(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

const BN = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
/** Shown dates: day/month/year in Bangla digits, e.g. "২৪/১২/২০২৬". */
export function formatBnDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return formatDMY(iso).replace(/[0-9]/g, (d) => BN[Number(d)]!);
}
