"use client";

import { type CSSProperties, useState, useTransition } from "react";
import { BUTTON } from "../../brand-page";
import { confirmSignupAction } from "./actions";

export function ConfirmButton({ token, style, labels }: { token: string; style: CSSProperties; labels: { button: string; done: string; failed: string } }) {
  const [done, setDone] = useState<boolean | null>(null);
  const [pending, start] = useTransition();
  if (done)
    return (
      <p role="status" className="font-bold">
        {labels.done}
      </p>
    );
  return (
    <div className="grid gap-3">
      <button type="button" className={BUTTON} style={style} disabled={pending} onClick={() => start(async () => setDone((await confirmSignupAction(token)).ok))}>
        {labels.button}
      </button>
      {done === false && <p role="alert">{labels.failed}</p>}
    </div>
  );
}
