import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { requireMember } from "@/lib/session";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { user } = await requireMember();
  return <AppShell user={{ name: user.name, email: user.email }}>{children}</AppShell>;
}
