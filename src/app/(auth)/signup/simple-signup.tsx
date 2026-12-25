"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { Alert, Button, Card, Field, Input } from "@/components/ui";

/**
 * One-step sign-up: the organisation's name and a login. No থানা / ওয়ার্ড levels;
 * units are added afterwards per ledger (সদস্য / সাথী / কর্মী) on the ইউনিট page.
 */
export function SimpleSignup() {
  const router = useRouter();
  const [rootName, setRootName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const f: Record<string, string> = {};
    if (!rootName.trim()) f.rootName = "প্রতিষ্ঠানের নাম দিন";
    if (password.length < 8) f.password = "পাসওয়ার্ড কমপক্ষে ৮ অক্ষরের হতে হবে";
    if (password !== confirmPassword) f.confirmPassword = "পাসওয়ার্ড ও কনফার্ম পাসওয়ার্ড মেলেনি";
    setFields(f);
    if (Object.keys(f).length) return;
    setLoading(true);
    try {
      await api("/api/auth/signup", { body: { level: "SHAKHA", rootName, children: [], username, password, confirmPassword } });
      toast.success("অ্যাকাউন্ট তৈরি হয়েছে। এবার প্রতিটি খাতার ইউনিট যোগ করুন।");
      router.replace("/settings/structure");
      router.refresh();
    } catch (err) {
      setLoading(false);
      if (err instanceof ApiError) {
        setFields(err.fields);
        setError(err.message);
      } else setError("অ্যাকাউন্ট তৈরি করা যায়নি");
    }
  }

  return (
    <div className="mx-auto mt-4 max-w-md">
      <Card className="p-5 sm:p-8">
        <h1 className="text-xl font-semibold">নতুন অ্যাকাউন্ট</h1>
        <p className="mt-1 text-sm text-slate-600">অ্যাকাউন্ট খোলার পর সদস্য, সাথী ও কর্মী খাতার ইউনিট যোগ করবেন।</p>
        <form onSubmit={submit} className="mt-5 space-y-4" noValidate>
          {error && <Alert tone="rose">{error}</Alert>}
          <Field label="প্রতিষ্ঠান / শাখার নাম" htmlFor="rootName" error={fields.rootName}>
            <Input id="rootName" value={rootName} onChange={(e) => setRootName(e.target.value)} autoComplete="organization" />
          </Field>
          <Field label="ইউজারনেম" htmlFor="su-username" error={fields.username}>
            <Input id="su-username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
          </Field>
          <Field label="পাসওয়ার্ড" htmlFor="su-password" error={fields.password}>
            <Input id="su-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </Field>
          <Field label="পাসওয়ার্ড আবার লিখুন" htmlFor="su-confirm" error={fields.confirmPassword}>
            <Input id="su-confirm" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} autoComplete="new-password" />
          </Field>
          <Button type="submit" className="w-full" loading={loading}>
            অ্যাকাউন্ট তৈরি করুন
          </Button>
        </form>
        <p className="mt-4 text-center text-sm text-slate-600">
          আগেই অ্যাকাউন্ট আছে?{" "}
          <Link href="/login" className="font-medium text-brand-700 hover:underline">
            লগইন করুন
          </Link>
        </p>
      </Card>
    </div>
  );
}
