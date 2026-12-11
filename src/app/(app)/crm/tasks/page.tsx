import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { cn } from "cn";
import { openTasks, todayIn } from "@/lib/crm";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { TaskCheckbox } from "../task-checkbox";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("crm"))("tabs.tasks") };
}

export default async function TasksPage({ searchParams }: PageProps<"/crm/tasks">) {
  const [{ user }, query, t, format] = await Promise.all([requireMember(), searchParams, getTranslations("crm"), getFormatter()]);
  const everyone = query.who === "all";
  const tasks = await withoutQueryValues(openTasks(everyone ? undefined : user.id));
  const today = todayIn();
  const groups = [
    { key: "overdue", items: tasks.filter((x) => x.dueOn < today) },
    { key: "today", items: tasks.filter((x) => x.dueOn === today) },
    { key: "upcoming", items: tasks.filter((x) => x.dueOn > today) },
  ] as const;
  return (
    <div className="grid gap-4">
      <nav aria-label={t("filter")} className="flex gap-2">
        {[
          { href: "/crm/tasks", label: t("mine"), current: !everyone },
          { href: "/crm/tasks?who=all", label: t("everyone"), current: everyone },
        ].map((f) => (
          <Link
            key={f.href}
            href={f.href}
            aria-current={f.current ? "page" : undefined}
            className="rounded-full border border-border px-3 py-1 text-sm transition-colors hover:bg-accent aria-[current=page]:border-brand-ink aria-[current=page]:bg-brand/15 aria-[current=page]:font-medium"
          >
            {f.label}
          </Link>
        ))}
      </nav>
      {tasks.length === 0 ? (
        <p className="glass-dense rounded-lg p-5 text-sm text-muted-foreground">{t("noTasks")}</p>
      ) : (
        groups
          .filter((g) => g.items.length > 0)
          .map((g) => (
            <section key={g.key} aria-labelledby={`tasks-${g.key}`} className="glass-dense grid gap-3 rounded-lg p-5">
              <h2 id={`tasks-${g.key}`} className={cn("text-base font-semibold", g.key === "overdue" && "text-destructive")}>
                {t(`groups.${g.key}`)} <span className="font-normal text-muted-foreground tabular-nums">{g.items.length}</span>
              </h2>
              <ul className="grid gap-2">
                {g.items.map((task) => {
                  const name = [task.firstName, task.lastName].filter(Boolean).join(" ") || task.email;
                  return (
                    <li key={task.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-muted/60 px-3 py-2 text-sm">
                      <TaskCheckbox taskId={task.id} done={false} label={t("taskDone", { title: task.title })} />
                      <span className="min-w-0 flex-1 truncate font-medium">{task.title}</span>
                      <Link href={`/contacts/${task.contactId}`} className="max-w-56 truncate text-text-secondary hover:underline">
                        {[name, task.company].filter(Boolean).join(" · ")}
                      </Link>
                      <span className="text-xs text-text-secondary tabular-nums">{format.dateTime(new Date(`${task.dueOn}T12:00:00Z`), { day: "numeric", month: "short" })}</span>
                      {everyone && task.assignee && <span className="text-xs text-text-secondary">{task.assignee}</span>}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
      )}
    </div>
  );
}
