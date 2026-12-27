import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { cn } from "cn";
import { EmptyState } from "@/components/empty-state";
import { SegmentedControl } from "@/components/segmented-control";
import { SteadyList } from "@/components/steady-list";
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
    <div className="grid max-w-work gap-8">
      <SegmentedControl
        label={t("filter")}
        value={everyone ? "all" : "me"}
        items={[
          { value: "me", href: "/crm/tasks", label: t("mine") },
          { value: "all", href: "/crm/tasks?who=all", label: t("everyone") },
        ]}
      />
      {tasks.length === 0 ? (
        <EmptyState title={t("noTasks")} />
      ) : (
        // Around all of them: with its last task a group leaves, and the next one takes its place.
        <SteadyList className="grid gap-8">
          {groups
            .filter((g) => g.items.length > 0)
            .map((g) => (
              <section key={g.key} aria-labelledby={`tasks-${g.key}`} className="surface-panel grid gap-3 p-5">
                <h2 id={`tasks-${g.key}`} className={cn("text-base font-medium", g.key === "overdue" && "text-destructive")}>
                  {t(`groups.${g.key}`)} <span className="font-normal text-text-secondary tabular-nums">{g.items.length}</span>
                </h2>
                <ul className="grid">
                  {g.items.map((task) => {
                    const name = [task.firstName, task.lastName].filter(Boolean).join(" ") || task.email;
                    return (
                      <li key={task.id} className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm shadow-[inset_0_-1px_0_var(--border)] last:shadow-none">
                        <TaskCheckbox taskId={task.id} done={false} label={t("taskDone", { title: task.title })} />
                        <span className="min-w-0 flex-1 truncate font-medium">{task.title}</span>
                        <Link href={`/contacts/${task.contactId}`} className="max-w-56 truncate text-text-secondary hover:underline">
                          {[name, task.company].filter(Boolean).join(", ")}
                        </Link>
                        <span className="text-xs text-muted-foreground tabular-nums">{format.dateTime(new Date(`${task.dueOn}T12:00:00Z`), { day: "numeric", month: "short" })}</span>
                        {everyone && task.assignee && <span className="text-xs text-text-secondary">{task.assignee}</span>}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
        </SteadyList>
      )}
    </div>
  );
}
