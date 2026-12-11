import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { listLists } from "@/lib/contacts";
import { requireMember } from "@/lib/session";
import { ImportWizard } from "./import-wizard";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("contacts.import"))("title") };
}

export default async function ImportPage() {
  await requireMember();
  const lists = await listLists();
  return <ImportWizard lists={lists.map((l) => ({ id: l.id, name: l.name }))} />;
}
