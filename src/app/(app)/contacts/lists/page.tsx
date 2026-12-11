import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { listLists } from "@/lib/contacts";
import { requireMember } from "@/lib/session";
import { ListsManager } from "./lists-manager";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("contacts.tabs"))("lists") };
}

export default async function ListsPage() {
  await requireMember();
  const [lists, format] = await Promise.all([listLists(), getFormatter()]);
  return (
    <ListsManager
      lists={lists.map((l) => ({ id: l.id, name: l.name, size: l.size, createdBy: l.createdBy, created: format.dateTime(l.createdAt, { dateStyle: "short" }) }))}
    />
  );
}
