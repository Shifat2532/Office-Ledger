"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCheck, ListChecks, MessageSquare, Plus, Users } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { BN_MONTHS, toBnDigits } from "@/lib/bn";
import { endOfNextMonthISO, todayISO } from "@/lib/dates";
import { LEDGER_LABEL, LEDGER_TITLE, type LedgerKey } from "@/lib/org-levels";
import { Alert, Button, Card, DateInput, Field, Input, Modal, Select, Spinner } from "@/components/ui";
import { ledgerApi } from "@/components/ledger/shared";

type Status = "PRESENT" | "LATE" | "LEAVE" | "ABSENT";
type Mark = "PRESENT" | "LEAVE" | "ABSENT" | null;
type Row = { memberId: string; code: string; name: string; unitId: string; status: Status | null; note: string | null; version: string | null };
type Sheet = {
  sessionId: string | null;
  programme: { id: string; name: string } | null;
  date: string;
  readOnly: "LOCKED" | "FUTURE" | null;
  units: { id: string; path: string; name: string }[];
  rows: Row[];
  notes: Record<NoteKind, string[]>;
};
type NoteKind = "KORMOSUCHI" | "PORAMORSHO" | "SIDDHANTO";
const NOTE_BOXES: { key: NoteKind; title: string }[] = [
  { key: "KORMOSUCHI", title: "কর্মসূচি" },
  { key: "PORAMORSHO", title: "পরামর্শসমূহ" },
  { key: "SIDDHANTO", title: "সিদ্ধান্তসমূহ" },
];
const noteText = (lines: string[]) => lines.join("\n");
const noteLines = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
type Edit = { mark: Mark; late: boolean; note: string };
type Programme = { id: string; name: string };

const MARKS: { key: Exclude<Mark, null>; label: string; on: string; off: string }[] = [
  { key: "PRESENT", label: "উপস্থিত", on: "bg-emerald-600 text-white border-emerald-600", off: "border-emerald-300 text-emerald-800 hover:bg-emerald-50" },
  { key: "LEAVE", label: "ছুটি", on: "bg-sky-600 text-white border-sky-600", off: "border-sky-300 text-sky-800 hover:bg-sky-50" },
  { key: "ABSENT", label: "অনুপস্থিত", on: "bg-rose-600 text-white border-rose-600", off: "border-rose-300 text-rose-800 hover:bg-rose-50" },
];

const fromStatus = (s: Status | null, note: string | null): Edit => ({
  mark: s === "LATE" ? "PRESENT" : s,
  late: s === "LATE",
  note: note ?? "",
});
const toStatus = (e: Edit): Status | null => (e.mark === "PRESENT" && e.late ? "LATE" : e.mark);
const monthOf = (iso: string) => iso.slice(0, 7);
const lastDay = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return `${ym}-${String(new Date(y!, m!, 0).getDate()).padStart(2, "0")}`;
};

const NEW_PROGRAMME = "__new__";

/**
 * "উপস্থিতি নিন": the ledger's main page. It opens with the list of people only; once a
 * programme is picked (or added from the same dropdown) each person can be marked
 * person উপস্থিত / ছুটি / অনুপস্থিত (+ লেট as a marker on উপস্থিত) with an optional
 * মন্তব্য; nothing is stored until "সংরক্ষণ করুন". Opening the page always starts a
 * new selection; a programme + date that was already taken opens for correction.
 */
/** "ক, খ, গ ও আরও ৩ জন" (up to five names). */
function namesText(names: string[]) {
  const shown = names.slice(0, 5).join(", ");
  return names.length > 5 ? `${shown} ও আরও ${toBnDigits(names.length - 5)} জন` : shown;
}

export function TakeAttendance({ ledger, initial }: { ledger: LedgerKey; initial?: { programmeId: string; date: string } }) {
  const label = LEDGER_LABEL[ledger];
  const today = todayISO();
  // Attendance can be taken for any earlier month and ahead up to the end of next month.
  const latest = endOfNextMonthISO(today);
  // "আগের উপস্থিতি" opens a saved programme + date here; otherwise a fresh selection.
  const start = initial && initial.date <= latest ? initial : null;
  const [month, setMonth] = useState(monthOf(start?.date ?? today));
  const [date, setDate] = useState(start?.date ?? today);
  const [programmeId, setProgrammeId] = useState(start?.programmeId ?? "");
  const [programmes, setProgrammes] = useState<Programme[] | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [loading, setLoading] = useState(false);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [notes, setNotes] = useState<Record<NoteKind, string>>({ KORMOSUCHI: "", PORAMORSHO: "", SIDDHANTO: "" });
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState<string | null>(null); // name of a new programme being typed
  const [addBusy, setAddBusy] = useState(false);
  // On a phone the মন্তব্য box opens only when asked for (or when it has text).
  const [noteOpen, setNoteOpen] = useState<Set<string>>(() => new Set());
  // People still unmarked when "সংরক্ষণ" was pressed (highlighted until they are marked).
  const [missing, setMissing] = useState<Set<string>>(() => new Set());
  // After a successful save: the closing dua of the programme.
  const [dua, setDua] = useState(false);

  // Next month, the current one and the 24 before it.
  const months = useMemo(() => {
    const out: string[] = [];
    const [y, m] = monthOf(latest).split("-").map(Number);
    for (let i = 0; i < 26; i++) {
      const d = new Date(y!, m! - 1 - i, 1);
      out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
    }
    if (!out.includes(month)) out.push(month);
    return out;
  }, [latest, month]);
  // A saved session of a programme that is no longer active still opens (read or correct).
  const options = useMemo(() => {
    const list = programmes ?? [];
    return sheet?.programme && !list.some((p) => p.id === sheet.programme!.id) ? [...list, sheet.programme] : list;
  }, [programmes, sheet]);

  const loadProgrammes = useCallback(
    () =>
      api<{ programmes: Programme[] }>(`${ledgerApi(ledger)}/programmes?status=ACTIVE`)
        .then((r) => setProgrammes(r.programmes))
        .catch(() => setProgrammes([])),
    [ledger],
  );
  useEffect(() => {
    void loadProgrammes();
  }, [loadProgrammes]);

  // Without a programme the API returns the list of people only (nothing can be marked).
  const load = useCallback(async () => {
    if (!date) return setSheet(null);
    setLoading(true);
    try {
      const s = await api<Sheet>(`${ledgerApi(ledger)}/take?${programmeId ? `programmeId=${programmeId}&` : ""}date=${date}`);
      setSheet(s);
      setMissing(new Set());
      setEdits(Object.fromEntries(s.rows.map((r) => [r.memberId, fromStatus(r.status, r.note)])));
      setNotes({ KORMOSUCHI: noteText(s.notes.KORMOSUCHI), PORAMORSHO: noteText(s.notes.PORAMORSHO), SIDDHANTO: noteText(s.notes.SIDDHANTO) });
    } catch (e) {
      setSheet(null);
      toast.error(e instanceof ApiError ? e.message : "তালিকা লোড করা যায়নি");
    } finally {
      setLoading(false);
    }
  }, [ledger, programmeId, date]);
  useEffect(() => {
    void load();
  }, [load]);

  const changed = useMemo(() => {
    if (!sheet) return [];
    return sheet.rows.filter((r) => {
      const e = edits[r.memberId]!;
      return toStatus(e) !== r.status || (e.mark ? e.note.trim() : "") !== (r.note ?? "");
    });
  }, [sheet, edits]);
  // Boxes whose lines differ from what is saved (blank lines and spaces don't count).
  const notesChanged = useMemo(
    () => (sheet ? NOTE_BOXES.map((b) => b.key).filter((k) => noteText(noteLines(notes[k])) !== noteText(sheet.notes[k])) : []),
    [sheet, notes],
  );
  const dirty = changed.length > 0 || notesChanged.length > 0;

  useEffect(() => {
    if (!dirty) return;
    const warn = (ev: BeforeUnloadEvent) => ev.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const counts = useMemo(() => {
    const c = { present: 0, late: 0, leave: 0, absent: 0, none: 0 };
    for (const e of Object.values(edits)) {
      if (e.mark === "PRESENT") {
        c.present++;
        if (e.late) c.late++;
      } else if (e.mark === "LEAVE") c.leave++;
      else if (e.mark === "ABSENT") c.absent++;
      else c.none++;
    }
    return c;
  }, [edits]);

  const marking = !!sheet?.programme;
  const readOnly = !sheet || !marking || !!sheet.readOnly;
  const set = (id: string, patch: Partial<Edit>) => {
    if (patch.mark && missing.has(id))
      setMissing((m) => {
        const n = new Set(m);
        n.delete(id);
        return n;
      });
    setEdits((all) => {
      const cur = all[id]!;
      const next = { ...cur, ...patch };
      if (next.mark !== "PRESENT") next.late = false;
      return { ...all, [id]: next };
    });
  };
  const markRest = (mark: Exclude<Mark, null>) => {
    setMissing(new Set());
    setEdits((all) => Object.fromEntries(Object.entries(all).map(([id, e]) => [id, e.mark ? e : { ...e, mark }])));
  };

  const pickMonth = (ym: string) => {
    setMonth(ym);
    setDate(ym === monthOf(today) ? today : `${ym}-01`);
  };
  const confirmLeave = () => !dirty || window.confirm("সংরক্ষণ না করা পরিবর্তন আছে। বাদ দিয়ে এগোবেন?");

  const pickProgramme = (id: string) => {
    if (id === NEW_PROGRAMME) return setAdding("");
    if (confirmLeave()) setProgrammeId(id);
  };
  const addProgramme = async () => {
    const name = (adding ?? "").trim();
    if (!name) return;
    setAddBusy(true);
    try {
      const p = await api<Programme>(`${ledgerApi(ledger)}/programmes`, { body: { name } });
      await loadProgrammes();
      toast.success("প্রোগ্রাম যোগ হয়েছে");
      setAdding(null);
      if (confirmLeave()) setProgrammeId(p.id);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "প্রোগ্রাম যোগ করা যায়নি");
    } finally {
      setAddBusy(false);
    }
  };

  const save = async () => {
    if (!sheet?.programme || !dirty) return;
    // Everyone on the list must be marked before saving.
    const pending = sheet.rows.filter((r) => !edits[r.memberId]?.mark);
    if (pending.length) {
      setMissing(new Set(pending.map((r) => r.memberId)));
      toast.error(`সংরক্ষণ হয়নি: ${namesText(pending.map((r) => r.name))} — এখনো উপস্থিতি নেওয়া বাকি`, { id: "take-missing" });
      document.querySelector(`[data-member="${pending[0]!.memberId}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    setSaving(true);
    try {
      const r = await api<{ conflicts: unknown[]; created: boolean }>(`${ledgerApi(ledger)}/take`, {
        body: {
          programmeId: sheet.programme.id,
          heldOn: sheet.date,
          changes: changed.map((row) => {
            const e = edits[row.memberId]!;
            return { memberId: row.memberId, status: toStatus(e), note: e.mark ? e.note : null, expectedVersion: row.version };
          }),
          ...(notesChanged.length ? { notes: Object.fromEntries(notesChanged.map((k) => [k, notes[k]])) } : {}),
        },
      });
      if (r.conflicts.length) toast.warning(`${toBnDigits(r.conflicts.length)} জনের তথ্য এর মধ্যে অন্য কেউ বদলেছেন। সর্বশেষ তথ্য দেখানো হলো, আবার দেখে নিন।`);
      else {
        toast.dismiss("take-missing");
        toast.success("উপস্থিতি সংরক্ষিত হয়েছে");
        setDua(true);
      }
      await load();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "সংরক্ষণ করা যায়নি");
    } finally {
      setSaving(false);
    }
  };

  const unitName = new Map(sheet?.units.map((u) => [u.id, u.name]) ?? []);
  let serial = 0;
  let lastUnit = "";

  return (
    <div className="space-y-3">
      <h1 className="sr-only">{LEDGER_TITLE[ledger]} লেজার — উপস্থিতি</h1>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-[11rem_11rem_minmax(0,1fr)]" data-testid="take-controls">
        <label className="sr-only" htmlFor="ta-month">
          মাস
        </label>
        <Select id="ta-month" value={month} onChange={(e) => confirmLeave() && pickMonth(e.target.value)}>
          {months.map((ym) => (
            <option key={ym} value={ym}>
              {BN_MONTHS[Number(ym.slice(5, 7)) - 1]} {toBnDigits(ym.slice(0, 4))}
            </option>
          ))}
        </Select>
        <label className="sr-only" htmlFor="ta-date">
          তারিখ
        </label>
        <DateInput id="ta-date" value={date} min={`${month}-01`} max={lastDay(month)} onChange={(e) => confirmLeave() && setDate(e.target.value)} />
        <label className="sr-only" htmlFor="ta-programme">
          প্রোগ্রাম
        </label>
        <Select id="ta-programme" className="col-span-2 sm:col-span-1" value={programmeId} onChange={(e) => pickProgramme(e.target.value)}>
          <option value="">— প্রোগ্রাম নির্বাচন করুন —</option>
          {options.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value={NEW_PROGRAMME}>+ নতুন প্রোগ্রাম যোগ করুন</option>
        </Select>
      </div>

      {adding !== null && (
        <form
          className="flex flex-wrap items-center gap-2 rounded-xl border border-brand-200 bg-brand-50 p-2"
          onSubmit={(e) => {
            e.preventDefault();
            void addProgramme();
          }}
          data-testid="add-programme"
        >
          <label className="sr-only" htmlFor="ta-new-programme">
            নতুন প্রোগ্রামের নাম
          </label>
          <Input
            id="ta-new-programme"
            autoFocus
            className="min-w-0 flex-1"
            maxLength={120}
            value={adding}
            placeholder="নতুন প্রোগ্রামের নাম"
            onChange={(e) => setAdding(e.target.value)}
          />
          <Button type="submit" size="sm" loading={addBusy} disabled={!adding.trim()}>
            <Plus className="size-4" /> যোগ করুন
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setAdding(null)}>
            বাতিল
          </Button>
        </form>
      )}

      {loading && !sheet ? (
        <Spinner />
      ) : sheet ? (
        <>
          {!marking && (
            <p className="flex items-center gap-1.5 text-sm text-slate-500" data-testid="pick-hint">
              <ListChecks className="size-4 shrink-0" /> উপস্থিতি নিতে উপরে প্রোগ্রাম নির্বাচন করুন।
            </p>
          )}
          {sheet.sessionId && !sheet.readOnly && (
            <Alert tone="brand">এই প্রোগ্রাম ও তারিখের উপস্থিতি আগেই নেওয়া হয়েছে — এখন সংশোধন করছেন।</Alert>
          )}
          {sheet.readOnly === "LOCKED" && <Alert tone="amber">পুরোনো মাসের উপস্থিতি শুধু দেখা যায়, পরিবর্তন করা যায় না (ইতিহাস লক)।</Alert>}
          {marking && sheet.readOnly === "FUTURE" && <Alert tone="amber">এই তারিখের উপস্থিতি এখনো নেওয়া যায় না — পরের মাসের শেষ দিন পর্যন্ত আগাম নেওয়া যায়।</Alert>}

          {sheet.rows.length === 0 ? (
            <Card className="flex flex-col items-center gap-2 py-12 text-center text-sm text-slate-500">
              <Users className="size-8 text-slate-300" />
              এই তারিখে কোনো সক্রিয় {label} নেই।
            </Card>
          ) : (
            <>
              {marking && !readOnly && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => markRest("PRESENT")} data-testid="rest-present">
                    <CheckCheck className="size-4" /> বাকি সবাই উপস্থিত
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => markRest("ABSENT")} data-testid="rest-absent">
                    বাকি সবাই অনুপস্থিত
                  </Button>
                </div>
              )}
              <Card className={cn("overflow-hidden", loading && "opacity-60")}>
                <div className={cn("hidden grid-cols-[minmax(0,1.4fr)_auto_auto_minmax(0,1fr)] gap-3 border-b border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-500", marking && "md:grid")}>
                  <span>নাম</span>
                  <span>উপস্থিতি</span>
                  <span>লেট</span>
                  <span>মন্তব্য</span>
                </div>
                <ul data-testid={marking ? "take-sheet" : "roster"}>
                  {sheet.rows.map((r) => {
                    serial++;
                    const e = edits[r.memberId]!;
                    const header = r.unitId !== lastUnit;
                    lastUnit = r.unitId;
                    return (
                      <li key={r.memberId} data-testid={marking ? "take-row" : "roster-row"} data-member={r.memberId} data-missing={missing.has(r.memberId) || undefined}>
                        {header && (sheet.units.length > 1 || unitName.get(r.unitId)) && (
                          <div className="border-y border-slate-200 bg-slate-100 px-3 py-1.5 text-sm font-semibold text-slate-700" data-testid="take-unit">
                            {unitName.get(r.unitId)}
                          </div>
                        )}
                        <div
                          className={cn(
                            "grid gap-x-2 gap-y-1.5 border-b border-slate-100 px-3 py-1.5",
                            missing.has(r.memberId) && "bg-rose-50 ring-1 ring-rose-300 ring-inset",
                            marking && "grid-cols-[minmax(0,1fr)_auto_auto] items-center md:grid-cols-[minmax(0,1.4fr)_auto_auto_minmax(0,1fr)] md:gap-3 md:py-2",
                          )}
                        >
                          <span className="min-w-0 text-sm md:text-base">
                            <span className="mr-1 text-slate-400">{toBnDigits(serial)}.</span>
                            <span className="font-medium text-slate-900" data-testid="take-name">
                              {r.name}
                            </span>
                          </span>
                          {marking && (
                          <>
                          <span className="order-4 col-span-3 flex gap-1.5 md:order-none md:col-span-1" role="radiogroup" aria-label={`${r.name}: উপস্থিতি`}>
                            {MARKS.map((m) => (
                              <button
                                key={m.key}
                                type="button"
                                role="radio"
                                aria-checked={e.mark === m.key}
                                disabled={readOnly}
                                onClick={() => set(r.memberId, { mark: e.mark === m.key ? null : m.key })}
                                className={cn("h-10 flex-1 rounded-lg border px-2 text-sm font-medium disabled:opacity-60 md:flex-none md:px-3", e.mark === m.key ? m.on : m.off)}
                                data-testid={`mark-${m.key}`}
                              >
                                {m.label}
                              </button>
                            ))}
                          </span>
                          <label className={cn("flex items-center gap-1.5 text-sm", e.mark !== "PRESENT" && "text-slate-400")}>
                            <input
                              type="checkbox"
                              className="size-5 accent-amber-500"
                              checked={e.late}
                              disabled={readOnly || e.mark !== "PRESENT"}
                              onChange={(ev) => set(r.memberId, { late: ev.target.checked })}
                              aria-label={`${r.name}: লেট`}
                              data-testid="mark-late"
                            />
                            <span>লেট</span>
                          </label>
                          <button
                            type="button"
                            className={cn(
                              "flex size-8 items-center justify-center rounded-lg border text-slate-500 md:hidden",
                              noteOpen.has(r.memberId) || e.note ? "border-brand-300 bg-brand-50 text-brand-700" : "border-slate-200",
                            )}
                            onClick={() =>
                              setNoteOpen((o) => {
                                const n = new Set(o);
                                if (n.has(r.memberId)) n.delete(r.memberId);
                                else n.add(r.memberId);
                                return n;
                              })
                            }
                            aria-label={`${r.name}: মন্তব্য লিখুন`}
                            aria-expanded={noteOpen.has(r.memberId) || !!e.note}
                            data-testid="note-toggle"
                          >
                            <MessageSquare className="size-4" />
                          </button>
                          <Input
                            className={cn("order-5 col-span-3 h-9 md:order-none md:col-span-1 md:block", !(noteOpen.has(r.memberId) || e.note) && "hidden")}
                            value={e.note}
                            maxLength={200}
                            disabled={readOnly || !e.mark}
                            placeholder={e.mark ? "মন্তব্য (ঐচ্ছিক)" : "আগে উপস্থিতি দিন"}
                            onChange={(ev) => set(r.memberId, { note: ev.target.value })}
                            aria-label={`${r.name}: মন্তব্য`}
                            data-testid="mark-note"
                          />
                          </>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </Card>

              {marking && (
              <>
              <div data-testid="take-notes">
                <Card className="space-y-3 p-3">
                  <div>
                    <h2 className="font-semibold">কর্মসূচি, পরামর্শ ও সিদ্ধান্ত</h2>
                    <p className="text-xs text-slate-500">এই প্রোগ্রামের জন্য; প্রতি লাইনে একটি বিষয় লিখুন। উপস্থিতির সাথে একই বোতামে সংরক্ষিত হবে এবং রিপোর্টে দেখাবে।</p>
                  </div>
                  <div className="grid gap-3 md:grid-cols-3">
                    {NOTE_BOXES.map((b) => (
                      <Field key={b.key} label={b.title} htmlFor={`ta-note-${b.key}`}>
                        <textarea
                          id={`ta-note-${b.key}`}
                          rows={4}
                          value={notes[b.key]}
                          disabled={readOnly}
                          placeholder={readOnly ? "—" : "প্রতি লাইনে একটি…"}
                          onChange={(ev) => setNotes((n) => ({ ...n, [b.key]: ev.target.value }))}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm leading-relaxed shadow-sm focus:border-brand-600 focus:ring-2 focus:ring-brand-600/20 focus:outline-none disabled:bg-slate-50 disabled:text-slate-600"
                          data-testid={`take-note-${b.key}`}
                        />
                      </Field>
                    ))}
                  </div>
                </Card>
              </div>

              <div className="sticky bottom-0 z-30 -mx-4 border-t border-slate-200 bg-white/95 px-4 py-2 sm:py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.05)] backdrop-blur sm:mx-0 sm:rounded-xl sm:border">
                {missing.size > 0 && (
                  <p className="mb-1.5 text-xs font-medium text-rose-700 sm:text-sm" role="alert" data-testid="take-missing">
                    সংরক্ষণ হয়নি: {namesText(sheet.rows.filter((r) => missing.has(r.memberId)).map((r) => r.name))} — এখনো বাকি আছে
                  </p>
                )}
                <div className="flex items-center justify-between gap-2 sm:gap-3">
                  <span className="min-w-0 text-xs text-slate-600 sm:text-sm" data-testid="take-summary">
                    উপস্থিত {toBnDigits(counts.present)} (লেট {toBnDigits(counts.late)}) · ছুটি {toBnDigits(counts.leave)} · অনুপস্থিত {toBnDigits(counts.absent)} · বাকি {toBnDigits(counts.none)}
                    {dirty && <span className="ml-2 font-medium text-amber-700">· সংরক্ষণ করা হয়নি</span>}
                  </span>
                  <Button className="shrink-0" onClick={() => void save()} disabled={readOnly || !dirty} loading={saving} data-testid="take-save">
                    সংরক্ষণ করুন
                  </Button>
                </div>
              </div>
              </>
              )}
            </>
          )}
        </>
      ) : null}
      <ClosingDua open={dua} onClose={() => setDua(false)} />
    </div>
  );
}

/** Shown after attendance is saved: the dua for the end of a gathering (কাফফারাতুল মাজলিস). */
function ClosingDua({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="উপস্থিতি সংরক্ষিত হয়েছে"
      footer={
        <Button onClick={onClose} data-testid="closing-dua-ok">
          আমীন
        </Button>
      }
    >
      <div className="space-y-3 text-center" data-testid="closing-dua">
        <p className="text-lg font-semibold text-brand-800">জাযাকাল্লাহু খাইরান!</p>
        <p className="text-sm text-slate-500">প্রোগ্রাম শেষের দোয়া</p>
        <p lang="ar" dir="rtl" className="text-2xl leading-loose text-slate-900">
          سُبْحَانَكَ اللَّهُمَّ وَبِحَمْدِكَ، أَشْهَدُ أَنْ لَا إِلَٰهَ إِلَّا أَنْتَ، أَسْتَغْفِرُكَ وَأَتُوبُ إِلَيْكَ
        </p>
        <p className="font-medium text-slate-800">সুবহানাকা আল্লাহুম্মা ওয়া বিহামদিকা, আশহাদু আল্লা ইলাহা ইল্লা আনতা, আসতাগফিরুকা ওয়া আতুবু ইলাইক।</p>
        <p className="text-sm text-slate-600">অর্থ: হে আল্লাহ, আপনি পবিত্র, সকল প্রশংসা আপনার। আমি সাক্ষ্য দিচ্ছি, আপনি ছাড়া কোনো ইলাহ নেই। আমি আপনার কাছে ক্ষমা চাই এবং আপনার দিকেই ফিরে আসি।</p>
      </div>
    </Modal>
  );
}
