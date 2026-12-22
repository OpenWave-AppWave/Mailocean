import { withoutQueryValues } from "@/lib/db";
import { errorBody } from "@/lib/ocean/contract";
import { allow, clientIp, secondsLeft } from "@/lib/rate-limit";

/** A route the other apps call: limited per address each minute, and an error says nothing about its cause. */
export async function limited(name: string, request: Request, perMinute: number, answer: () => Promise<Response>): Promise<Response> {
  const key = `${name}:${clientIp(request.headers)}`;
  if (!allow(key, perMinute, 60_000)) return Response.json(errorBody("rate_limited", "Too many requests"), { status: 429, headers: { "Retry-After": String(secondsLeft(key)) } });
  try {
    return await withoutQueryValues(answer());
  } catch (error) {
    console.error(`${name} failed (${error instanceof Error ? error.name : "unknown"})`);
    return Response.json(errorBody("internal", "Something went wrong"), { status: 500 });
  }
}
