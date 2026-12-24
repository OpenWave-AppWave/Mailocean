"use client";

import { BookUser, Contact, Globe, House, Inbox, KanbanSquare, LayoutTemplate, ListChecks, Mail, Newspaper, Plug, ScrollText, Send, Stamp, UserSearch, Users, Workflow } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** The navigation by work stage; the command palette lists the same pages. */
export const NAV_GROUPS = [
  { key: null, items: [{ href: "/", key: "home", icon: House }] },
  {
    key: "find",
    items: [
      { href: "/prospects", key: "prospects", icon: UserSearch },
      { href: "/contacts", key: "contacts", icon: BookUser },
    ],
  },
  {
    key: "send",
    items: [
      { href: "/campaigns", key: "campaigns", icon: Send },
      { href: "/mailboxes", key: "mailboxes", icon: Mail },
      { href: "/domains", key: "domains", icon: Globe },
    ],
  },
  {
    key: "marketing",
    items: [
      { href: "/marketing/newsletters", key: "newsletters", icon: Newspaper },
      { href: "/marketing/series", key: "series", icon: Workflow },
      { href: "/marketing/subscribers", key: "subscribers", icon: Contact },
      { href: "/marketing/templates", key: "templates", icon: LayoutTemplate },
      { href: "/marketing/log", key: "mailLog", icon: ScrollText },
      { href: "/marketing/brands", key: "brands", icon: Stamp },
    ],
  },
  {
    key: "sell",
    items: [
      { href: "/inbox", key: "inbox", icon: Inbox },
      { href: "/crm", key: "crm", icon: KanbanSquare },
      { href: "/decisions", key: "decisions", icon: ListChecks },
    ],
  },
  {
    key: "settings",
    items: [
      { href: "/integrations", key: "integrations", icon: Plug },
      { href: "/team", key: "team", icon: Users },
    ],
  },
] as const;

/** A tooltip to the right of an icon-only control in the collapsed rail. */
export function RailTip({ label, children }: { label: ReactNode; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}
