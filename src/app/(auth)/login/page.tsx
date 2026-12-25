import type { Metadata } from "next";
import { signupAllowed } from "@/server/signup-policy";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "লগইন" };
export const dynamic = "force-dynamic";

export default function LoginPage() {
  return <LoginForm allowSignup={signupAllowed()} />;
}
