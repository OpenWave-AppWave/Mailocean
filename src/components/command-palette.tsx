"use client";

import { Command } from "cmdk";
import { BookUser, FileUp, Mail, MailPlus, Plus, Search, Send, UserPlus, UserRound } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { NAV_GROUPS } from "@/components/nav-links";
import { Button } from "@/components/ui/button";
import type { SearchResults } from "@/app/api/search/search";

type Page = (typeof NAV_GROUPS)[number]["items"][number] | { href: "/account"; key: "account"; icon: typeof UserRound };
const PAGES: Page[] = [...NAV_GROUPS.flatMap((g): readonly Page[] => g.items), { href: "/account", key: "account", icon: UserRound }];
// `focus`: the field a keyboard user wants next (the new campaign form sits on the campaign list).
const ACTIONS = [
  { key: "newCampaign", href: "/campaigns", focus: "campaign-name", icon: Plus },
  { key: "addMailbox", href: "/mailboxes/new", icon: MailPlus },
  { key: "importContacts", href: "/contacts/import", icon: FileUp },
  { key: "newContact", href: "/contacts/new", icon: UserPlus },
] as const;

const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const noSubscribe = () => () => {};

/** Focuses the element once the navigated-to page renders it. */
function focusWhenReady(id: string) {
  const tryFocus = () => {
    const element = document.getElementById(id);
    element?.focus();
    return element !== null;
  };
  if (tryFocus()) return;
  const observer = new MutationObserver(() => tryFocus() && observer.disconnect());
  observer.observe(document.body, { childList: true, subtree: true });
  setTimeout(() => observer.disconnect(), 5000);
}

function Item({ value, icon, onSelect, children }: { value: string; icon: ReactNode; onSelect: () => void; children: ReactNode }) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      className="flex min-w-0 cursor-default items-center gap-2.5 rounded-md px-2 py-2 text-sm text-text-secondary data-[selected=true]:bg-accent data-[selected=true]:text-foreground [&_svg]:size-4 [&_svg]:shrink-0"
    >
      {icon}
      {children}
    </Command.Item>
  );
}

/** Ctrl+K / Cmd+K: go to any page, start common actions, find contacts, campaigns and mailboxes. */
export function CommandPalette() {
  const t = useTranslations("palette");
  const nav = useTranslations("nav");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ q: string; results: SearchResults | null }>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const request = useRef<AbortController>(undefined);
  const focusAfter = useRef<string>(undefined);
  const mac = useSyncExternalStore(noSubscribe, () => /Mac|iPhone|iPad/.test(navigator.userAgent), () => false);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) return;
    clearTimeout(timer.current);
    request.current?.abort();
    setQuery("");
  }

  function onQuery(value: string) {
    setQuery(value);
    clearTimeout(timer.current);
    request.current?.abort();
    const q = value.trim();
    if (q.length < 2) return;
    timer.current = setTimeout(async () => {
      const controller = new AbortController();
      request.current = controller;
      try {
        const response = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: controller.signal });
        const body = await response.json();
        setFound({ q, results: response.ok && body.ok ? body : null });
      } catch {
        if (!controller.signal.aborted) setFound({ q, results: null });
      }
    }, 200);
  }

  function go(href: string, focus?: string) {
    focusAfter.current = focus;
    onOpenChange(false);
    router.push(href);
  }

  const q = query.trim();
  const matches = (label: string) => fold(label).includes(fold(q));
  const pages = PAGES.filter((p) => matches(nav(p.key)));
  const actions = ACTIONS.filter((a) => matches(t(`actions.${a.key}`)));
  const searching = q.length >= 2;
  const current = searching && found?.q === q ? found : undefined;
  const results = current?.results;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Trigger asChild>
        <Button
          variant="ghost"
          aria-keyshortcuts={mac ? "Meta+K" : "Control+K"}
          className="h-9 gap-2 border border-border bg-field px-2.5 text-text-secondary shadow-xs sm:w-64 sm:justify-start sm:px-3"
        >
          <Search aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">{t("open")}</span>
          <kbd aria-hidden="true" className="ml-auto hidden rounded-sm border border-border bg-muted px-1.5 font-sans text-xs font-medium sm:inline">
            {mac ? "⌘ K" : "Ctrl K"}
          </kbd>
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-(--scrim) backdrop-blur-[4px] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <Dialog.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            if (!focusAfter.current) return;
            event.preventDefault();
            focusWhenReady(focusAfter.current);
            focusAfter.current = undefined;
          }}
          className="glass-float fixed top-[12dvh] left-1/2 z-50 w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-xl border data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <Dialog.Title className="sr-only">{t("title")}</Dialog.Title>
          <Command
            label={t("label")}
            shouldFilter={false}
            loop
            className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground"
          >
            <div className="flex items-center gap-2 border-b border-border px-4">
              <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <Command.Input
                value={query}
                onValueChange={onQuery}
                maxLength={100}
                placeholder={t("placeholder")}
                className="h-12 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-hidden placeholder:text-muted-foreground"
              />
            </div>
            <Command.List className="max-h-[min(60dvh,26rem)] scroll-py-2 overflow-y-auto p-2">
              {searching && !current && (
                <Command.Loading label={t("searching")}>
                  <p className="px-2 py-2 text-sm text-text-secondary">{t("searching")}</p>
                </Command.Loading>
              )}
              {current && !results && (
                <p role="status" className="px-2 py-2 text-sm text-destructive">
                  {t("failed")}
                </p>
              )}
              {(current || !searching) && (
                <Command.Empty className="px-2 py-6 text-center text-sm text-text-secondary">{t("empty")}</Command.Empty>
              )}
              {pages.length > 0 && (
                <Command.Group heading={t("pages")}>
                  {pages.map(({ href, key, icon: Icon }) => (
                    <Item key={href} value={`page:${href}`} icon={<Icon aria-hidden="true" />} onSelect={() => go(href)}>
                      {nav(key)}
                    </Item>
                  ))}
                </Command.Group>
              )}
              {actions.length > 0 && (
                <Command.Group heading={t("actionsHeading")}>
                  {actions.map((a) => (
                    <Item key={a.key} value={`action:${a.key}`} icon={<a.icon aria-hidden="true" />} onSelect={() => go(a.href, "focus" in a ? a.focus : undefined)}>
                      {t(`actions.${a.key}`)}
                    </Item>
                  ))}
                </Command.Group>
              )}
              {results && results.contacts.length > 0 && (
                <Command.Group heading={nav("contacts")}>
                  {results.contacts.map((c) => (
                    <Item key={c.id} value={`contact:${c.id}`} icon={<BookUser aria-hidden="true" />} onSelect={() => go(`/contacts/${c.id}`)}>
                      <span className="truncate">{c.name ?? c.email}</span>
                      {c.name && <span className="ml-auto truncate text-xs text-muted-foreground">{c.email}</span>}
                    </Item>
                  ))}
                </Command.Group>
              )}
              {results && results.campaigns.length > 0 && (
                <Command.Group heading={nav("campaigns")}>
                  {results.campaigns.map((c) => (
                    <Item key={c.id} value={`campaign:${c.id}`} icon={<Send aria-hidden="true" />} onSelect={() => go(`/campaigns/${c.id}`)}>
                      <span className="truncate">{c.name}</span>
                    </Item>
                  ))}
                </Command.Group>
              )}
              {results && results.mailboxes.length > 0 && (
                <Command.Group heading={nav("mailboxes")}>
                  {results.mailboxes.map((m) => (
                    <Item key={m.id} value={`mailbox:${m.id}`} icon={<Mail aria-hidden="true" />} onSelect={() => go(`/mailboxes/${m.id}`)}>
                      <span className="truncate">{m.email}</span>
                    </Item>
                  ))}
                </Command.Group>
              )}
            </Command.List>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
