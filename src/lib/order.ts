/** One purchase as the page asks for it: `what` names the people and the list, so another choice is another order. */
export type Order = { id: string; what: string };

/** The order under way when it is for the same thing, else a new one. */
export const orderFor = (kept: Order | null, what: string): Order => (kept?.what === what ? kept : { id: crypto.randomUUID(), what });

/** Kept while nobody can say that it is over: the answer was lost, or the server took it before. */
export const keptAfter = (order: Order, error?: string) => (error && /^(network$|http_|already_ordered$)/.test(error) ? order : null);
