"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { setTaskDoneAction } from "./actions";

/** Marks a task done (or open again); the list refreshes once the server agrees. */
export function TaskCheckbox({ taskId, done, label }: { taskId: string; done: boolean; label: string }) {
  const router = useRouter();
  const [checked, setChecked] = useState(done);
  const [pending, startTransition] = useTransition();
  return (
    <Checkbox
      aria-label={label}
      checked={checked}
      disabled={pending}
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
