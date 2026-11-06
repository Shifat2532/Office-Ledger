import { requirePageAuth } from "@/server/auth/page-auth";
import { AppShell } from "./app-shell";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const auth = await requirePageAuth();
  return (
    <AppShell accountName={auth.accountName} username={auth.username} level={auth.scopeLevel}>
      {children}
    </AppShell>
  );
}
