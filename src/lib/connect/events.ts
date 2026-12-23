import { eq } from "drizzle-orm";
import { appConnection } from "@/db/schema";
import { db, type Tx } from "@/lib/db";
import { CONNECTION_HEADER, CONTRACT_VERSION, type EventData, type EventReply, isQuery, parseEvent } from "@/lib/ocean/contract";
import { deliveryFrom, readBody } from "@/lib/ocean/signature";
import { close, json, parseJson, refuse, signedBy } from "./connections";
import { campaignOptions, enroll } from "./enroll";
import { applyErased } from "./erased";
import { once } from "./inbox";
import { applyStatus } from "./status";
import { lookups } from "./turns";

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const reply = (status: EventReply["status"], result: unknown = {}) => json(200, { status, result } satisfies EventReply);

/** `POST /api/v1/connections/events`: signed with the secret of the connection it names. */
export async function handleEvent(request: Request): Promise<Response> {
  // Who it says it is comes first: a stranger's body is not even read.
  const id = request.headers.get(CONNECTION_HEADER) ?? "";
  const [row] = UUID.test(id) ? await db.select().from(appConnection).where(eq(appConnection.id, id)) : [];
  if (row?.state === "closed") return refuse(410, "closed", "This connection was closed");
  if (!row) return refuse(401, "unauthorized", "The signature does not match");
  const bytes = await readBody(request);
  if (!bytes) return refuse(413, "too_large", "The event is too large");
  const delivery = deliveryFrom(request.headers, bytes);
  if (!signedBy(row, delivery)) return refuse(401, "unauthorized", "The signature does not match");
  const parsed = parseEvent(parseJson(bytes));
  if (!parsed.ok) return parsed.error === "unknown_type" && row.state === "active" ? reply("ignored") : refuse(400, "invalid", "The event does not fit the contract");
  const { type, event } = parsed;
  if (event.id !== delivery.id || event.origin !== row.app) return refuse(400, "invalid", "The event does not fit its signature");
  if (type === "connection.verify") return reply("applied", { app: "mailocean", contractVersion: CONTRACT_VERSION, baseUrl: row.baseUrl });
  // Until the pairing is done the other app may only check that we are who it was told.
  if (row.state !== "active") return refuse(401, "unauthorized", "This connection is not open yet");
  if (type === "connection.closed") {
    await close(row.id, null);
    return reply("applied");
  }
  if (type === "options.get" && row.app === "adtsunami" && (event.data as EventData<"options.get">).kind === "campaigns") return reply("applied", await campaignOptions(row));
  // Sent again later by the other app.
  if (type === "campaign.enroll" && lookups.full(row.id)) return refuse(429, "rate_limited", "Too many addresses are being checked");
  const effect =
    type === "record.status" && row.app === "hydrophone"
      ? (tx: Tx) => applyStatus(tx, row, event.data as EventData<"record.status">)
      : type === "campaign.enroll" && row.app === "adtsunami"
        ? await enroll(row, parsed.event as Parameters<typeof enroll>[1])
        : type === "record.erased"
          ? (tx: Tx) => applyErased(tx, row, event.data as EventData<"record.erased">)
          : null;
  if (!effect) return refuse(422, "unsupported", isQuery(type) ? "This question is not answered here" : "This event is not accepted here");
  const outcome = await once<object>(row.id, event.id, type, null, effect);
  return outcome.ok ? reply(outcome.repeated ? "duplicate" : "applied", outcome.value) : refuse(outcome.code === "closed" ? 410 : outcome.status, outcome.code, outcome.message);
}
