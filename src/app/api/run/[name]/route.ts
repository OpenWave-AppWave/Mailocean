import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { LONG_ACTIONS } from "../registry";

// The same ceiling as Server Action bodies (next.config.ts).
const MAX_BODY = 3 * 1024 * 1024;

/** Runs one slow Server Action outside the per-tab action queue; arguments arrive as a JSON array. */
export async function POST(request: Request, { params }: RouteContext<"/api/run/[name]">) {
  if (!(await memberForRequest(request))) return unauthorized();
  const { name } = await params;
  if (!Object.hasOwn(LONG_ACTIONS, name)) return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return Response.json({ ok: false, error: "too_large" }, { status: 413 });
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BODY) return Response.json({ ok: false, error: "too_large" }, { status: 413 });
  let args: unknown;
  try {
    args = JSON.parse(new TextDecoder().decode(body));
  } catch {
    args = null;
  }
  if (!Array.isArray(args)) return Response.json({ ok: false, error: "invalid" }, { status: 400 });
  const action = LONG_ACTIONS[name as keyof typeof LONG_ACTIONS] as (...input: unknown[]) => Promise<unknown>;
  return Response.json(await action(...args));
}
