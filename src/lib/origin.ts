import type { ORIGIN_KINDS } from "@/db/schema";

/** An outside caller. The name is stored with the change, so the history still reads after a key is removed. */
export type Origin = { kind: (typeof ORIGIN_KINDS)[number]; id: string; name: string; /** The member who approved what it proposed: the change is theirs, and the origin says whose idea it was. */ approvedBy?: string };
/** Who makes a change: a member (their id) or an outside caller. An outside change names a member as its author only when one approved it. */
export type Actor = string | Origin;

export const memberOf = (actor: Actor | null) => (typeof actor === "string" ? actor : (actor?.approvedBy ?? null));
export const originOf = (actor: Actor | null) =>
  actor && typeof actor !== "string"
    ? { originKind: actor.kind, originId: actor.id, originName: actor.name }
    : { originKind: null, originId: null, originName: null };

/** The part of a stored origin the panel shows (as `origin.<kind>` in the messages). */
export type ShownOrigin = { kind: Origin["kind"]; name: string };
export const shownOrigin = (row: { originKind: Origin["kind"] | null; originName: string | null }): ShownOrigin | null =>
  row.originKind && row.originName ? { kind: row.originKind, name: row.originName } : null;
