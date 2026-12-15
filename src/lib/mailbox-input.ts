import { z } from "zod";
import { toStorable } from "@/lib/contact-import";
import { HOSTNAME } from "@/lib/net-guard";

// Shared by the mailbox actions and the bulk import route: what members may type for a mailbox.
export const hostname = z.string().trim().toLowerCase().max(253).regex(HOSTNAME);
export const port = z.coerce.number().int().min(1).max(65535);
// Free text from a form or a CSV cell: no NUL or broken surrogates before Postgres.
export const text = (max: number) => z.string().transform(toStorable).pipe(z.string().trim().min(1).max(max));
export const email = z.email().max(254);
