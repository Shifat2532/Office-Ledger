import { toBnDigits } from "./bn";

type S = { programmeName: string; heldOn: string };

/**
 * One person's মন্তব্য for a report row, e.g. "০৫/১২: অসুস্থ; ১২/১২: ১০ মিনিট দেরি".
 * The programme name is added only when the report has more than one programme.
 */
export function commentText(sessions: S[], comments: { i: number; note: string }[]): string {
  if (!comments.length) return "";
  const several = new Set(sessions.map((s) => s.programmeName)).size > 1;
  return comments
    .map(({ i, note }) => {
      const s = sessions[i];
      if (!s) return note;
      const d = toBnDigits(`${s.heldOn.slice(8)}/${s.heldOn.slice(5, 7)}`);
      return `${d}${several ? ` ${s.programmeName}` : ""}: ${note}`;
    })
    .join("; ");
}
