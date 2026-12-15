"use client";

import { Keyboard } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Popover } from "radix-ui";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { HELP as HELP_POPOVER, neighbour, OVERLAY, shortcutFor } from "./shortcuts";

const HELP = [
  ["j", "next"],
  ["k", "prev"],
  ["e", "handled"],
  ["r", "reply"],
  ["?", "help"],
] as const;

/**
 * Mail-client keys for Replies: j/k open the next/previous conversation of the list, e marks the open one handled
 * (through its own button, so the optimistic path and the toast are the same), r jumps to the answer, ? shows help.
 */
export function InboxKeys({ ids, current, query }: { ids: string[]; current?: string; query: string }) {
  const t = useTranslations("inbox.shortcuts");
  const router = useRouter();
  const [help, setHelp] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = shortcutFor(e, {
        // Another overlay (account menu, mobile navigation, command palette) is open, wherever focus is.
        overlayOpen: document.querySelector(`${OVERLAY}[data-state="open"]:not(${HELP_POPOVER})`) !== null,
        draft: document.querySelector("[data-draft]") !== null,
      });
      if (!action) return;
      if (action === "next" || action === "prev") {
        const id = neighbour(ids, current, action === "next" ? 1 : -1);
        if (!id) return;
        router.push(`/inbox/${id}${query}`);
        document.querySelector(`[data-reply-id="${id}"]`)?.scrollIntoView({ block: "nearest" });
      } else if (action === "handled") {
        const button = document.querySelector<HTMLButtonElement>('[data-shortcut="handled"]');
        if (!button || button.disabled) return;
        button.click();
      } else if (action === "reply") {
        const field = document.querySelector<HTMLTextAreaElement>("#reply-body");
        if (!field) return;
        field.focus();
        field.scrollIntoView({ block: "center" });
      } else setHelp((open) => !open);
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [ids, current, query, router]);

  return (
    <Popover.Root open={help} onOpenChange={setHelp}>
      <Popover.Trigger asChild>
        {/* Shortcuts need a keyboard: the hint shows from tablet width up. */}
        <Button variant="ghost" size="sm" className="hidden text-text-secondary md:inline-flex">
          <Keyboard aria-hidden="true" />
          {t("button")}
          <kbd aria-hidden="true" className="rounded border border-border px-1.5 font-sans text-xs">
            ?
          </kbd>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          aria-label={t("title")}
          data-shortcut-help=""
          className="glass-float z-50 grid w-72 gap-3 rounded-lg p-4 text-sm shadow-lg data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <p className="font-semibold">{t("title")}</p>
          <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
            {HELP.map(([key, label]) => (
              <div key={key} className="contents">
                <dt>
                  <kbd className="inline-grid min-w-6 place-items-center rounded border border-border bg-muted px-1.5 font-sans text-xs font-medium">{key}</kbd>
                </dt>
                <dd className="text-text-secondary">{t(label)}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-muted-foreground">{t("typing")}</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
