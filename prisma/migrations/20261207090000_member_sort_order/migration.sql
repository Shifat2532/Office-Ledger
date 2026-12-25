-- Manual display order of people within a ledger (drag to reorder).
-- Additive only: a new column with default 0 and an index. Existing rows are not
-- updated; with every value 0 the order stays exactly as before (unit, then name)
-- until someone reorders a list, which then writes explicit positions.
ALTER TABLE "members" ADD COLUMN "sortOrder" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "members_accountId_ledgerType_sortOrder_idx" ON "members"("accountId", "ledgerType", "sortOrder");
