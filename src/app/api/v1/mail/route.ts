import { after } from "next/server";
import { sendApi } from "@/lib/connect/mail";
import { sendDueMail } from "@/lib/mailing/send";

/** Sends right after the answer; what does not go out then goes with the worker's next minute. */
export async function POST(request: Request) {
  const response = await sendApi.handle(request);
  if (response.status === 201) after(() => sendDueMail());
  return response;
}
