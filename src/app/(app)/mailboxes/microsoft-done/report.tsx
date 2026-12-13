"use client";

import { useEffect } from "react";

/** Sends the result to the bulk import that opened this window (same origin only), then closes it. */
export function ReportToOpener({ status, email }: { status: string; email: string }) {
  useEffect(() => {
    if (!window.opener) return;
    window.opener.postMessage({ type: "mo-microsoft", status, email }, window.location.origin);
    window.close();
  }, [status, email]);
  return null;
}
