import { recordErased } from "./erased";
import { recordSend } from "./handover";
import { deliver } from "./outbox";

/** Sends the waiting events (`ids`: only these). Safe from several processes at once. */
export const deliverEvents = (ids?: string[]) => deliver({ "record.send": recordSend, "record.erased": recordErased }, ids);
