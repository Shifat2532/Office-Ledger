"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api";
import { Alert, Button, Card, Field, Input } from "@/components/ui";

export function LoginForm({ allowSignup }: { allowSignup: boolean }) {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await api("/api/auth/login", { body: { username, password } });
      router.replace("/dashboard");
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "লগইন করা যায়নি");
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto mt-8 max-w-md">
      <Card className="p-6 sm:p-8">
        <h1 className="text-2xl font-semibold text-slate-900">স্বাগতম</h1>
        <p className="mt-1 text-sm text-slate-500">আপনার অ্যাকাউন্টে লগইন করুন</p>
        <form onSubmit={onSubmit} className="mt-6 space-y-4" noValidate>
          {error && <Alert>{error}</Alert>}
          <Field label="ইউজারনেম" htmlFor="username">
            <Input id="username" autoComplete="username" autoCapitalize="none" value={username} onChange={(e) => setUsername(e.target.value)} required />
          </Field>
          <Field label="পাসওয়ার্ড" htmlFor="password">
            <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </Field>
          <Button type="submit" size="lg" className="w-full" loading={loading}>
            লগইন
          </Button>
        </form>
        {allowSignup && (
          <p className="mt-6 text-center text-sm text-slate-600">
            নতুন ব্যবহারকারী?{" "}
            <Link href="/signup" className="font-medium text-brand-700 hover:underline">
              অ্যাকাউন্ট তৈরি করুন
            </Link>
          </p>
        )}
      </Card>
    </div>
  );
}
