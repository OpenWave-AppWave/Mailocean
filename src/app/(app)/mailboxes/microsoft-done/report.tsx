"use client";

import { useEffect } from "react";

/** Sends the result to the bulk import that opened this window (only pages of this address hear it), then closes it. */
export function ReportToImport({ status, email }: { status: string; email: string }) {
  useEffect(() => {
    const channel = new BroadcastChannel("mo-microsoft");
    channel.postMessage({ status, email });
    channel.close();
    window.close();
  }, [status, email]);
  return null;
}
