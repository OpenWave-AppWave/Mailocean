"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setTaskDoneAction } from "./actions";

/** Marks a task done (or open again); the list refreshes once the server agrees. */
export function TaskCheckbox({ taskId, done, label }: { taskId: string; done: boolean; label: string }) {
  const router = useRouter();
  const [checked, setChecked] = useState(done);
  const [pending, startTransition] = useTransition();
  return (
    <input
      type="checkbox"
      aria-label={label}
      checked={checked}
      disabled={pending}
      className="size-4 shrink-0 accent-[var(--brand-ink)]"
      onChange={(e) => {
        const next = e.target.checked;
        setChecked(next);
        startTransition(async () => {
          const result = await setTaskDoneAction(taskId, next);
          if (!result.ok) setChecked(!next);
          router.refresh();
        });
      }}
    />
  );
}
