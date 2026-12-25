// Shared (client + server) organisation-level metadata.
export const ORG_LEVELS = ["SHAKHA", "THANA", "WARD", "UPOSHAKHA"] as const;
export type OrgLevelKey = (typeof ORG_LEVELS)[number];

export const LEVEL_LABEL: Record<OrgLevelKey, string> = {
  SHAKHA: "শাখা",
  THANA: "থানা",
  WARD: "ওয়ার্ড",
  UPOSHAKHA: "উপশাখা",
};

/** Possessive form used in form labels, e.g. "থানার নাম". */
export const LEVEL_LABEL_POSSESSIVE: Record<OrgLevelKey, string> = {
  SHAKHA: "শাখার",
  THANA: "থানার",
  WARD: "ওয়ার্ডের",
  UPOSHAKHA: "উপশাখার",
};

export function levelRank(level: OrgLevelKey): number {
  return ORG_LEVELS.indexOf(level) + 1;
}

export function childLevel(level: OrgLevelKey): OrgLevelKey | null {
  const i = ORG_LEVELS.indexOf(level);
  return i >= 0 && i < ORG_LEVELS.length - 1 ? ORG_LEVELS[i + 1]! : null;
}

/** Number of levels below (and including) `level`. */
export function levelsFrom(level: OrgLevelKey): OrgLevelKey[] {
  return ORG_LEVELS.slice(ORG_LEVELS.indexOf(level));
}

/** All ledgers in display order. */
export const LEDGER_TYPES = ["SECRETARIAT", "DAYITTOSHIL", "SODOSSO", "SATHI", "KORMI"] as const;

/**
 * Ledgers whose people are checked against each other for duplicates. সদস্য / সাথী /
 * কর্মী are one ladder (a person is on one of them); সেক্রেটারিয়েট and দায়িত্বশীল বৈঠক
 * are separate rosters of people who are also on that ladder, so each is checked alone.
 */
export function duplicateLedgerGroup(ledger: (typeof LEDGER_TYPES)[number]): (typeof LEDGER_TYPES)[number][] {
  return ledger === "SECRETARIAT" || ledger === "DAYITTOSHIL" ? [ledger] : ["SODOSSO", "SATHI", "KORMI"];
}
export type LedgerKey = (typeof LEDGER_TYPES)[number];

/** The ledgers people can be promoted along (কর্মী → সাথী → সদস্য). */
export const PROMOTION_LEDGERS = ["SODOSSO", "SATHI", "KORMI"] as const satisfies readonly LedgerKey[];

/** What one person in the ledger is called ("সাথীদের নাম", "মোট সাথী"). */
export const LEDGER_LABEL: Record<LedgerKey, string> = {
  SECRETARIAT: "সেক্রেটারিয়েট",
  DAYITTOSHIL: "দায়িত্বশীল",
  SODOSSO: "সদস্য",
  SATHI: "সাথী",
  KORMI: "কর্মী",
};

/** The ledger's own name ("দায়িত্বশীল বৈঠক লেজার", "… কার্য বিবরণী"). */
export const LEDGER_TITLE: Record<LedgerKey, string> = { ...LEDGER_LABEL, DAYITTOSHIL: "দায়িত্বশীল বৈঠক" };

/** শাখা/থানা accounts see all ledgers; ওয়ার্ড/উপশাখা see only কর্মী. */
export function ledgersForLevel(level: OrgLevelKey): LedgerKey[] {
  return level === "SHAKHA" || level === "THANA" ? [...LEDGER_TYPES] : ["KORMI"];
}

export const LEDGER_SLUG: Record<LedgerKey, string> = { SECRETARIAT: "secretariat", DAYITTOSHIL: "dayittoshil", SODOSSO: "sodosso", SATHI: "sathi", KORMI: "kormi" };

export function ledgerFromSlug(slug: string): LedgerKey | null {
  const k = (Object.keys(LEDGER_SLUG) as LedgerKey[]).find((l) => LEDGER_SLUG[l] === slug);
  return k ?? null;
}
