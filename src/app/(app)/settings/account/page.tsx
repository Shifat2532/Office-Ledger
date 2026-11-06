import type { Metadata } from "next";
import { requirePageAuth } from "@/server/auth/page-auth";
import { ChangePasswordForm } from "./change-password-form";

export const metadata: Metadata = { title: "অ্যাকাউন্ট সেটিংস" };

export default async function AccountSettingsPage() {
  const auth = await requirePageAuth();
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">অ্যাকাউন্ট সেটিংস</h1>
        <p className="text-sm text-slate-500">ইউজারনেম: {auth.username}</p>
      </div>
      <ChangePasswordForm />
    </div>
  );
}
