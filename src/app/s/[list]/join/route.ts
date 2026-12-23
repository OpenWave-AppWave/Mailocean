import { after } from "next/server";
import { z } from "zod";
import { isValidEmail, normaliseEmail, toStorable } from "@/lib/contact-import";
import { db, withoutQueryValues } from "@/lib/db";
import { checkDomains } from "@/lib/email-check";
import { sendDueMail } from "@/lib/mailing/send";
import { plainName, publicList, requestSignup } from "@/lib/mailing/subscribers";
import { readBody } from "@/lib/ocean/signature";
import { allow, clientIp, network48 } from "@/lib/rate-limit";

const TEN_MINUTES = 10 * 60_000;
const PER_VISITOR = 10;
const PER_NETWORK = 50;
const PER_LIST_HOUR = 300;

/**
 * The form of a list, on our page or on another site. Always the same answer for an address that looks right: the work
 * comes after it, so neither the words nor the time tell whether we know the address.
 */
export async function POST(request: Request, { params }: RouteContext<"/s/[list]/join">) {
  const { list } = await params;
  const id = z.uuid().toLowerCase().safeParse(list);
  if (!id.success) return new Response(null, { status: 404 });
  const back = (query: string) => new Response(null, { status: 303, headers: { Location: new URL(`/s/${id.data}?${query}`, process.env.BETTER_AUTH_URL).href, "Cache-Control": "no-store" } });
  const visitor = clientIp(request.headers);
  const network = network48(visitor);
  if (!allow(`signup-ip:${visitor}`, PER_VISITOR, TEN_MINUTES) || (network && !allow(`signup-ip:${network}`, PER_NETWORK, TEN_MINUTES))) return back("error=busy");
  const body = await readBody(request, 8 * 1024);
  if (!body) return new Response(null, { status: 413 });
  const form = new URLSearchParams(Buffer.from(body).toString("utf8"));
  const email = normaliseEmail(toStorable((form.get("email") ?? "").slice(0, 320)));
  if (!isValidEmail(email)) return back("error=email");
  if (form.get("consent") !== "yes") return back("error=consent");
  if (form.get("nickname")) return back("sent");
  const firstName = plainName(form.get("firstName") ?? "");
  after(async () => {
    try {
      if (!(await withoutQueryValues(publicList(id.data))) || !allow(`signup-list:${id.data}`, PER_LIST_HOUR, 3_600_000)) return;
      // An address nobody can have would only bounce.
      const domain = email.slice(email.lastIndexOf("@") + 1);
      if ((await checkDomains([domain])).get(domain) === false) return;
      const asked = await withoutQueryValues(db.transaction((tx) => requestSignup(tx, id.data, { email, firstName })));
      if (asked.ok) await sendDueMail();
      else console.warn(`signup: no confirmation for list ${id.data} (${asked.error})`);
    } catch (error) {
      console.error(`signup: list ${id.data} failed (${error instanceof Error ? error.name : "unknown"})`);
    }
  });
  return back("sent");
}
