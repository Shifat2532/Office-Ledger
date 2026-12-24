/**
 * আনুগত্যের হার: of the programmes where the person's attendance was recorded,
 * the share where they were present (late included) or on leave. Only absence
 * without leave counts against it; a programme not yet marked counts neither way.
 * Whole percent; null when nothing is recorded for the period.
 */
export function obedienceRate(t: { present: number; leave: number; absent: number }): number | null {
  const recorded = t.present + t.leave + t.absent;
  if (!recorded) return null;
  return Math.round(((t.present + t.leave) * 100) / recorded);
}
