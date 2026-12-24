"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/cn";

/**
 * A download (PDF / Excel) that shows it is working: the button spins and a
 * "তৈরি হচ্ছে…" toast stays up until the file has arrived, then the browser saves it.
 * Without JavaScript the plain link still downloads the file.
 */
export function DownloadLink({
  href,
  className,
  children,
  label = "ফাইল",
  ...rest
}: {
  href: string;
  className?: string;
  children: React.ReactNode;
  /** What is being prepared, e.g. "PDF" or "Excel" (used in the toast). */
  label?: string;
} & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "className" | "children">) {
  const [busy, setBusy] = useState(false);

  async function download(e: React.MouseEvent<HTMLAnchorElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const t = toast.loading(`${label} তৈরি হচ্ছে… একটু অপেক্ষা করুন`);
    try {
      const res = await fetch(href, { credentials: "same-origin" });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error?.message ?? body?.message ?? "ডাউনলোড করা যায়নি");
      }
      const blob = await res.blob();
      const name = /filename="?([^";]+)"?/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "download";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      toast.success(`${label} ডাউনলোড হয়েছে`, { id: t });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "ডাউনলোড করা যায়নি", { id: t });
    } finally {
      setBusy(false);
    }
  }

  return (
    <a href={href} onClick={download} aria-busy={busy} data-busy={busy || undefined} className={cn(className, busy && "pointer-events-none opacity-80")} {...rest}>
      {busy ? (
        <>
          <Loader2 className="size-4 animate-spin" /> তৈরি হচ্ছে…
        </>
      ) : (
        children
      )}
    </a>
  );
}
