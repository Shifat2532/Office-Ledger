const BN = "০১২৩৪৫৬৭৮৯";

export function bnToEnDigits(s: string): string {
  return s.replace(/[০-৯]/g, (c) => String(BN.indexOf(c)));
}

/** Name key for duplicate detection: NFC, no dots/commas, collapsed spaces, lower-cased. */
export function normalizeName(name: string): string {
  return name
    .normalize("NFC")
    .replace(/[.,·।]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Mobile key: digits only (Bangla digits accepted). Bangladeshi numbers are reduced
 * to the 11-digit local form (01XXXXXXXXX) so "+880 1711-000000" matches "01711000000".
 * Returns null for empty input.
 */
export function normalizeMobile(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  let d = bnToEnDigits(String(raw)).replace(/\D/g, "");
  if (!d) return null;
  if (d.startsWith("880") && d.length === 13) d = d.slice(2);
  else if (d.startsWith("88") && d.length === 13) d = d.slice(2);
  else if (d.length === 10 && d.startsWith("1")) d = "0" + d;
  return d;
}

export function isPlausibleMobile(normalized: string): boolean {
  return /^\d{6,15}$/.test(normalized);
}
