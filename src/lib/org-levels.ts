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

export const LEDGER_TYPES = ["SODOSSO", "SATHI", "KORMI"] as const;
export type LedgerKey = (typeof LEDGER_TYPES)[number];

export const LEDGER_LABEL: Record<LedgerKey, string> = {
  SODOSSO: "সদস্য",
  SATHI: "সাথী",
  KORMI: "কর্মী",
};

/** শাখা/থানা accounts see all three ledgers; ওয়ার্ড/উপশাখা see only কর্মী. */
export function ledgersForLevel(level: OrgLevelKey): LedgerKey[] {
  return level === "SHAKHA" || level === "THANA" ? ["SODOSSO", "SATHI", "KORMI"] : ["KORMI"];
}

export const LEDGER_SLUG: Record<LedgerKey, string> = { SODOSSO: "sodosso", SATHI: "sathi", KORMI: "kormi" };

export function ledgerFromSlug(slug: string): LedgerKey | null {
  const k = (Object.keys(LEDGER_SLUG) as LedgerKey[]).find((l) => LEDGER_SLUG[l] === slug);
  return k ?? null;
}
