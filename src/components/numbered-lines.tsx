"use client";

import { useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { toBnDigits } from "@/lib/bn";

/**
 * A list written one item per box, numbered ১. ২. ৩. …
 * The value is the same newline-separated text a textarea would give, so callers
 * keep their existing parsing. Enter adds a box below, Backspace in an empty box
 * removes it, pasting several lines fills several boxes.
 */
export function NumberedLines({
  id,
  value,
  onChange,
  placeholder,
  addLabel = "আরেকটি যোগ করুন",
  disabled,
  testId,
  className,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  /** Placeholder for each box; may use {n} for the item number. */
  placeholder?: string;
  addLabel?: string;
  disabled?: boolean;
  testId?: string;
  className?: string;
}) {
  const items = value === "" ? [""] : value.split("\n");
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const [focusAt, setFocusAt] = useState<number | null>(null);

  useEffect(() => {
    if (focusAt === null) return;
    refs.current[focusAt]?.focus();
    setFocusAt(null);
  }, [focusAt, value]);

  const commit = (next: string[]) => onChange(next.length === 1 && next[0] === "" ? "" : next.join("\n"));
  const setAt = (i: number, text: string) => commit(items.map((x, k) => (k === i ? text : x)));
  const insertAfter = (i: number) => {
    commit([...items.slice(0, i + 1), "", ...items.slice(i + 1)]);
    setFocusAt(i + 1);
  };
  const removeAt = (i: number, focus: number) => {
    const next = items.filter((_, k) => k !== i);
    commit(next.length ? next : [""]);
    setFocusAt(Math.max(0, Math.min(focus, next.length - 1)));
  };

  if (disabled) {
    const filled = items.map((x) => x.trim()).filter(Boolean);
    return (
      <ol className={cn("space-y-1 text-sm", className)} data-testid={testId} data-value={value}>
        {filled.length ? (
          filled.map((x, i) => (
            <li key={i} className="flex gap-2 rounded-lg bg-slate-50 px-3 py-2 text-slate-700">
              <span className="font-medium text-slate-500">{toBnDigits(i + 1)}.</span>
              {x}
            </li>
          ))
        ) : (
          <li className="px-1 text-slate-400">—</li>
        )}
      </ol>
    );
  }

  return (
    <div className={cn("space-y-2", className)} data-testid={testId} data-value={value}>
      <ol className="space-y-2">
        {items.map((text, i) => (
          <li key={i} className="flex items-center gap-2">
            <span className="w-7 shrink-0 text-right text-sm font-semibold text-brand-700" aria-hidden>
              {toBnDigits(i + 1)}.
            </span>
            <input
              ref={(el) => {
                refs.current[i] = el;
              }}
              id={i === 0 ? id : undefined}
              value={text}
              aria-label={`${toBnDigits(i + 1)} নম্বর`}
              placeholder={placeholder?.replace("{n}", toBnDigits(i + 1))}
              onChange={(e) => setAt(i, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  insertAfter(i);
                } else if (e.key === "Backspace" && text === "" && items.length > 1) {
                  e.preventDefault();
                  removeAt(i, i - 1);
                }
              }}
              onPaste={(e) => {
                const pasted = e.clipboardData.getData("text");
                if (!pasted.includes("\n")) return;
                e.preventDefault();
                const lines = pasted.replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
                const next = [...items.slice(0, i), ...(text.trim() ? [text] : []), ...lines, ...items.slice(i + 1)];
                commit(next);
                setFocusAt(i + lines.length - (text.trim() ? 0 : 1));
              }}
              className="h-10 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm shadow-sm placeholder:text-slate-400 focus:border-brand-600 focus:ring-2 focus:ring-brand-600/20 focus:outline-none"
              data-testid={testId ? `${testId}-item` : undefined}
            />
            {(items.length > 1 || text !== "") && (
              <button
                type="button"
                onClick={() => removeAt(i, i)}
                className="shrink-0 rounded-md p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                aria-label={`${toBnDigits(i + 1)} নম্বর মুছুন`}
              >
                <X className="size-4" />
              </button>
            )}
          </li>
        ))}
      </ol>
      <button
        type="button"
        onClick={() => insertAfter(items.length - 1)}
        className="ml-9 inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-brand-700 hover:bg-brand-50"
        data-testid={testId ? `${testId}-more` : undefined}
      >
        <Plus className="size-4" /> {addLabel}
      </button>
    </div>
  );
}
