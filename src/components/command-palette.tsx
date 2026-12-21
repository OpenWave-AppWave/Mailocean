"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { NAV_GROUPS } from "@/components/nav-links";
import { PaletteDialog, PaletteGroup, PaletteItem, PaletteNote, PaletteTrigger } from "@/components/command-palette-frame";
import type { SearchResults } from "@/app/api/search/search";

type Page = { href: string; key: (typeof NAV_GROUPS)[number]["items"][number]["key"] | "account" };
const PAGES: Page[] = [...NAV_GROUPS.flatMap((g): readonly Page[] => g.items), { href: "/account", key: "account" }];
// `focus`: the field a keyboard user wants next (the new campaign form sits on the campaign list).
const ACTIONS = [
  { key: "newCampaign", href: "/campaigns", focus: "campaign-name" },
  { key: "addMailbox", href: "/mailboxes/new" },
  { key: "importContacts", href: "/contacts/import" },
  { key: "newContact", href: "/contacts/new" },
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

/** Ctrl+K / Cmd+K: go to any page, start common actions, find contacts, campaigns and mailboxes. */
export function CommandPalette({ listen = true, compact = false }: { listen?: boolean; compact?: boolean }) {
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
    if (!listen) return;
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [listen]);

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
    <PaletteDialog
      open={open}
      onOpenChange={onOpenChange}
      trigger={<PaletteTrigger label={t("open")} shortcut={mac ? "⌘ K" : "Ctrl K"} keyshortcuts={mac ? "Meta+K" : "Control+K"} compact={compact} />}
      title={t("title")}
      label={t("label")}
      placeholder={t("placeholder")}
      query={query}
      onQueryChange={onQuery}
      onCloseAutoFocus={(event) => {
        if (!focusAfter.current) return;
        event.preventDefault();
        focusWhenReady(focusAfter.current);
        focusAfter.current = undefined;
      }}
    >
      {searching && !current && <PaletteNote status>{t("searching")}</PaletteNote>}
      {current && !results && <PaletteNote status>{t("failed")}</PaletteNote>}
      {(current || !searching) && <PaletteNote empty>{t("empty")}</PaletteNote>}
      {pages.length > 0 && (
        <PaletteGroup heading={t("pages")}>
          {pages.map(({ href, key }) => (
            <PaletteItem key={href} value={`page:${href}`} onSelect={() => go(href)}>
              {nav(key)}
            </PaletteItem>
          ))}
        </PaletteGroup>
      )}
      {actions.length > 0 && (
        <PaletteGroup heading={t("actionsHeading")}>
          {actions.map((a) => (
            <PaletteItem key={a.key} value={`action:${a.key}`} onSelect={() => go(a.href, "focus" in a ? a.focus : undefined)}>
              {t(`actions.${a.key}`)}
            </PaletteItem>
          ))}
        </PaletteGroup>
      )}
      {results && results.contacts.length > 0 && (
        <PaletteGroup heading={nav("contacts")}>
          {results.contacts.map((c) => (
            <PaletteItem key={c.id} value={`contact:${c.id}`} hint={c.name ? c.email : undefined} onSelect={() => go(`/contacts/${c.id}`)}>
              {c.name ?? c.email}
            </PaletteItem>
          ))}
        </PaletteGroup>
      )}
      {results && results.campaigns.length > 0 && (
        <PaletteGroup heading={nav("campaigns")}>
          {results.campaigns.map((c) => (
            <PaletteItem key={c.id} value={`campaign:${c.id}`} onSelect={() => go(`/campaigns/${c.id}`)}>
              {c.name}
            </PaletteItem>
          ))}
        </PaletteGroup>
      )}
      {results && results.mailboxes.length > 0 && (
        <PaletteGroup heading={nav("mailboxes")}>
          {results.mailboxes.map((m) => (
            <PaletteItem key={m.id} value={`mailbox:${m.id}`} onSelect={() => go(`/mailboxes/${m.id}`)}>
              {m.email}
            </PaletteItem>
          ))}
        </PaletteGroup>
      )}
    </PaletteDialog>
  );
}
