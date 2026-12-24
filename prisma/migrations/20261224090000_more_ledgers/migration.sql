-- Two more ledgers: সেক্রেটারিয়েট and দায়িত্বশীল বৈঠক (listed before সদস্য).
-- Adds enum values only; no existing row, constraint or trigger changes.
ALTER TYPE "LedgerType" ADD VALUE IF NOT EXISTS 'SECRETARIAT' BEFORE 'SODOSSO';
ALTER TYPE "LedgerType" ADD VALUE IF NOT EXISTS 'DAYITTOSHIL' BEFORE 'SODOSSO';
