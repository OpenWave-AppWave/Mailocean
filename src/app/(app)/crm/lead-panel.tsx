"use client";

import { cn } from "cn";
import { useFormatter, useTranslations } from "next-intl";
import type { HandoverState } from "@/lib/connect/handover";
import type { ShownOrigin } from "@/lib/origin";
import { useErrorText } from "@/lib/error-text";
import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { STAGE_VARIANT } from "@/components/lead-stage";
import { StagePath } from "@/components/stage-path";
import { TimelineList } from "@/components/timeline-list";
import { LEAD_STATUSES } from "@/db/schema";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { Textarea } from "@/components/textarea";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { addNoteAction, addTaskAction, setLeadDetailsAction } from "./actions";
import { Handover } from "./handover";
import { LeadStageSelect } from "./lead-stage-select";
import { TaskCheckbox } from "./task-checkbox";

type Member = { id: string; name: string };
type Task = { id: string; title: string; dueOn: string; doneAt: Date | null; assignee: string | null };
type Note = { id: string; body: string; at: Date; author: string | null; origin: ShownOrigin | null };

/** Stage, owner, value, tasks and notes of a lead, on the contact page. */
export function LeadPanel(props: {
  contactId: string;
  stage: string;
  ownerId: string;
  value: number | null;
  members: Member[];
  me: string;
  today: string;
  tasks: Task[];
  notes: Note[];
  /** Null: no Hydrophone is connected. */
  handover: HandoverState | null;
  name: string;
}) {
  const t = useTranslations("crm");
  const tOrigin = useTranslations("origin");
  const format = useFormatter();
  const router = useRouter();
  const [ownerId, setOwnerId] = useState(props.ownerId);
  // Undefined until the member types: only then is it sent, so a newer amount is not overwritten.
  const [typed, setTyped] = useState<string>();
  const managed = props.handover?.managed ?? false;
  const [task, setTask] = useState({ title: "", dueOn: props.today, assigneeId: props.me });
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<{ part: "details" | "task" | "note"; error?: string; success?: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const errorText = useErrorText("crm");

  const run = (part: "details" | "task" | "note", action: () => Promise<{ ok: boolean; error?: string }>, done: () => void) =>
    startTransition(async () => {
      setMessage(null);
      const result = await action();
      if (!result.ok) return setMessage({ part, error: errorText(result.error ?? "generic") });
      done();
      setMessage({ part, success: t("saved") });
      router.refresh();
    });

  const saveDetails = (e: FormEvent) => {
    e.preventDefault();
    run("details", () => setLeadDetailsAction(props.contactId, { ownerId, value: managed ? undefined : typed }), () => setTyped(undefined));
  };
  const saveTask = (e: FormEvent) => {
    e.preventDefault();
    run("task", () => addTaskAction(props.contactId, task), () => setTask({ ...task, title: "" }));
  };
  const saveNote = (e: FormEvent) => {
    e.preventDefault();
    run("note", () => addNoteAction(props.contactId, note), () => setNote(""));
  };
  const feedback = (part: "details" | "task" | "note") =>
    message?.part === part && <FormMessage error={message.error} success={message.success} />;

  const journey = LEAD_STATUSES.filter((st): st is Exclude<(typeof LEAD_STATUSES)[number], "lost"> => st !== "lost");
  const reached = journey.findIndex((st) => st === props.stage);

  return (
    <div className="grid gap-6">
      {props.stage && (
        <StagePath
          label={t("journey")}
          steps={journey.map((st) => ({ key: st, label: t(`stages.${st}`), tone: STAGE_VARIANT[st] }))}
          // A lost lead's last step is not stored: the exit shows alone rather than a path it may not have taken.
          current={props.stage === "lost" ? -1 : reached}
          exit={props.stage === "lost" ? { label: t("stages.lost"), tone: "danger" } : undefined}
        />
      )}
      <form onSubmit={saveDetails} className="grid items-end gap-4 sm:grid-cols-[1fr_1fr_1fr_auto]">
        <div className="grid gap-1.5">
          <Label htmlFor="lead-stage">{t("stage")}</Label>
          <LeadStageSelect id="lead-stage" contactId={props.contactId} stage={props.stage} disabled={managed} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="lead-owner">{t("owner")}</Label>
          <NativeSelect id="lead-owner" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
            <option value="">{t("noOwner")}</option>
            {props.ownerId && !props.members.some((m) => m.id === props.ownerId) && <option value={props.ownerId}>{t("formerOwner")}</option>}
            {props.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Field
          id="lead-value"
          label={t("value")}
          type="number"
          inputMode="numeric"
          min={0}
          step={1}
          disabled={managed}
          value={(managed ? undefined : typed) ?? props.value ?? ""}
          onChange={(e) => setTyped(e.target.value)}
        />
        <Button type="submit" variant="secondary" pending={pending && message === null}>
          {t("saveDetails")}
        </Button>
      </form>
      {feedback("details")}
      {props.handover && props.stage && <Handover contactId={props.contactId} name={props.name} handover={props.handover} />}

      <section aria-labelledby="lead-tasks" className="grid gap-3">
        <h3 id="lead-tasks" className="text-base font-medium">
          {t("tasks")}
        </h3>
        {props.tasks.length > 0 && (
          <ul className="grid">
            {props.tasks.map((task) => {
              const overdue = !task.doneAt && task.dueOn < props.today;
              return (
                <li key={task.id} className="flex min-h-10 items-center gap-3 py-1 text-sm shadow-[inset_0_-1px_0_var(--border)]">
                  <TaskCheckbox taskId={task.id} done={task.doneAt !== null} label={t("taskDone", { title: task.title })} />
                  <span className={cn("min-w-0 flex-1 truncate", task.doneAt && "text-muted-foreground line-through")}>{task.title}</span>
                  <span className={cn("text-xs tabular-nums", overdue ? "font-medium text-destructive" : "text-text-secondary")}>
                    {format.dateTime(new Date(`${task.dueOn}T12:00:00Z`), { day: "numeric", month: "short" })}
                  </span>
                  {task.assignee && <span className="hidden text-xs text-text-secondary sm:inline">{task.assignee}</span>}
                </li>
              );
            })}
          </ul>
        )}
        <form onSubmit={saveTask} className="grid items-end gap-3 sm:grid-cols-[2fr_1fr_1fr_auto]">
          <Field id="task-title" label={t("taskTitle")} maxLength={200} required value={task.title} onChange={(e) => setTask({ ...task, title: e.target.value })} />
          <Field id="task-due" label={t("taskDue")} type="date" required value={task.dueOn} onChange={(e) => setTask({ ...task, dueOn: e.target.value })} />
          <div className="grid gap-1.5">
            <Label htmlFor="task-assignee">{t("taskAssignee")}</Label>
            <NativeSelect id="task-assignee" value={task.assigneeId} onChange={(e) => setTask({ ...task, assigneeId: e.target.value })}>
              {props.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <Button type="submit" variant="secondary" pending={pending}>
            {t("addTask")}
          </Button>
        </form>
        {feedback("task")}
      </section>

      <section aria-labelledby="lead-notes" className="grid gap-3">
        <h3 id="lead-notes" className="text-base font-medium">
          {t("notes")}
        </h3>
        <form onSubmit={saveNote} className="grid gap-3">
          <Textarea id="note-body" label={t("newNote")} rows={3} maxLength={5000} required value={note} onChange={(e) => setNote(e.target.value)} />
          <Button type="submit" variant="secondary" pending={pending} className="justify-self-start">
            {t("addNote")}
          </Button>
        </form>
        {feedback("note")}
        {props.notes.length > 0 && (
          <TimelineList
            label={t("notes")}
            items={props.notes.map((n) => ({
              id: n.id,
              at: n.at.toISOString(),
              time: format.dateTime(n.at, { dateStyle: "medium", timeStyle: "short" }),
              marker: "note" as const,
              title: [n.author, n.origin && tOrigin(n.origin.kind, { name: n.origin.name })].filter(Boolean).join(", ") || "—",
              comment: n.body,
            }))}
          />
        )}
      </section>
    </div>
  );
}
