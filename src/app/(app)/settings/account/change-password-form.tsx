"use client";

import { useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { toBnDigits } from "@/lib/bn";
import { Alert, Button, Card, Field, Input } from "@/components/ui";

export function ChangePasswordForm() {
  const [form, setForm] = useState({ currentPassword: "", newPassword: "", confirmPassword: "" });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setFields({});
    try {
      const r = await api<{ otherSessionsSignedOut: number }>("/api/auth/password", { body: form });
      toast.success(`পাসওয়ার্ড পরিবর্তন হয়েছে${r.otherSessionsSignedOut ? ` · অন্য ${toBnDigits(r.otherSessionsSignedOut)}টি ডিভাইস থেকে লগআউট করা হয়েছে` : ""}`);
      setForm({ currentPassword: "", newPassword: "", confirmPassword: "" });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        setFields(err.fields);
      } else setError("পরিবর্তন করা যায়নি");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card className="p-5">
      <h2 className="font-semibold">পাসওয়ার্ড পরিবর্তন</h2>
      <p className="mb-4 text-xs text-slate-500">পরিবর্তনের পর অন্য সব ডিভাইস থেকে স্বয়ংক্রিয়ভাবে লগআউট হবে।</p>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error && <Alert>{error}</Alert>}
        <Field label="বর্তমান পাসওয়ার্ড" htmlFor="cp-current" error={fields.currentPassword}>
          <Input id="cp-current" type="password" autoComplete="current-password" value={form.currentPassword} onChange={set("currentPassword")} invalid={!!fields.currentPassword} />
        </Field>
        <Field label="নতুন পাসওয়ার্ড" htmlFor="cp-new" error={fields.newPassword} hint="কমপক্ষে ৮ অক্ষর, অক্ষর ও সংখ্যা মিলিয়ে">
          <Input id="cp-new" type="password" autoComplete="new-password" value={form.newPassword} onChange={set("newPassword")} invalid={!!fields.newPassword} />
        </Field>
        <Field label="নতুন পাসওয়ার্ড আবার" htmlFor="cp-confirm" error={fields.confirmPassword}>
          <Input id="cp-confirm" type="password" autoComplete="new-password" value={form.confirmPassword} onChange={set("confirmPassword")} invalid={!!fields.confirmPassword} />
        </Field>
        <Button type="submit" loading={loading}>
          পাসওয়ার্ড পরিবর্তন করুন
        </Button>
      </form>
    </Card>
  );
}
