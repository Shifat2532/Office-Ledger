-- Optional comment (মন্তব্য) per attendance record. Additive only: a new nullable
-- column with a length limit; no existing row is updated.
ALTER TABLE "attendance" ADD COLUMN "note" TEXT;
ALTER TABLE "attendance" ADD CONSTRAINT attendance_note_length CHECK ("note" IS NULL OR char_length("note") <= 200);
