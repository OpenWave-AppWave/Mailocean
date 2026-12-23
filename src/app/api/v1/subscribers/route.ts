import { after } from "next/server";
import { subscriberApi } from "@/lib/connect/mail";
import { sendDueMail } from "@/lib/mailing/send";

/** The confirmation, when one is needed, goes right after the answer. */
export async function POST(request: Request) {
  const response = await subscriberApi.handle(request);
  if (response.status === 201) after(() => sendDueMail());
  return response;
}
