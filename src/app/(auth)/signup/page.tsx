import type { Metadata } from "next";
import Link from "next/link";
import { Card } from "@/components/ui";
import { signupAllowed } from "@/server/signup-policy";
import { SimpleSignup } from "./simple-signup";

export const metadata: Metadata = { title: "অ্যাকাউন্ট তৈরি" };
export const dynamic = "force-dynamic";

export default function SignupPage() {
  if (!signupAllowed()) {
    return (
      <div className="mx-auto mt-8 max-w-md">
        <Card className="p-6 text-center" >
          <h1 className="text-xl font-semibold">নতুন অ্যাকাউন্ট খোলা বন্ধ</h1>
          <p className="mt-2 text-sm text-slate-600">এই সার্ভারে নতুন অ্যাকাউন্ট খোলার সুবিধা বর্তমানে বন্ধ আছে। প্রয়োজনে সিস্টেম পরিচালকের সাথে যোগাযোগ করুন।</p>
          <Link href="/login" className="mt-4 inline-block text-sm font-medium text-brand-700 hover:underline">
            লগইন পাতায় যান
          </Link>
        </Card>
      </div>
    );
  }
  return <SimpleSignup />;
}
