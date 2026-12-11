import type { ReactNode } from "react";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { ThemeToggle } from "@/components/theme-toggle";
import { Wordmark } from "@/components/wave-mark";

/** Centred card for the public pages (sign-in, invite, new password). */
export function AuthLayout({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <div className="grid w-full max-w-sm gap-6">
        <Wordmark large className="justify-self-center" />
        <section className="glass-dense grid animate-enter gap-5 rounded-xl p-6">
          <div className="grid gap-1.5">
            <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
            {description && <p className="text-sm text-text-secondary">{description}</p>}
          </div>
          {children}
        </section>
        <div className="flex items-center justify-center gap-2">
          <LocaleSwitcher />
          <ThemeToggle />
        </div>
      </div>
    </main>
  );
}
