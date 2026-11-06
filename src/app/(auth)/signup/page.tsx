import type { Metadata } from "next";
import { SignupWizard } from "./signup-wizard";

export const metadata: Metadata = { title: "অ্যাকাউন্ট তৈরি" };

export default function SignupPage() {
  return <SignupWizard />;
}
