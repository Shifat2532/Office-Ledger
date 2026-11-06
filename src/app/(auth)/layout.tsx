import { redirect } from "next/navigation";
import { BookOpenCheck } from "lucide-react";
import { getPageAuth } from "@/server/auth/page-auth";

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  if (await getPageAuth()) redirect("/dashboard");
  return (
    <div className="min-h-dvh bg-gradient-to-br from-brand-50 via-white to-slate-100">
      <header className="mx-auto flex max-w-5xl items-center gap-2 px-4 py-5">
        <div className="flex size-9 items-center justify-center rounded-lg bg-brand-700 text-white">
          <BookOpenCheck className="size-5" aria-hidden />
        </div>
        <span className="text-lg font-semibold text-slate-800">অফিস লেজার</span>
      </header>
      <main className="mx-auto max-w-5xl px-4 pb-16">{children}</main>
    </div>
  );
}
