import { expect, it } from "vitest";
import { keptAfter, type Order, orderFor } from "./order";

it("buys once, however often the same choice is confirmed after a lost answer", () => {
  const taken = new Set<string>();
  let kept: Order | null = null;
  const confirm = (what: string, lost = false) => {
    const order = orderFor(kept, what);
    const error = taken.has(order.id) ? "already_ordered" : undefined;
    taken.add(order.id);
    kept = keptAfter(order, lost ? "network" : error);
    return error ?? "bought";
  };
  expect([confirm("list,a,b", true), confirm("list,a,b"), confirm("list,a,b"), confirm("list,a,b", true), confirm("list,a,b")]).toEqual(["bought", ...Array(4).fill("already_ordered")]);
  expect(taken.size).toBe(1);
  // Other people are another purchase, and so are the same ones after a clear answer.
  expect([confirm("list,c"), confirm("list,c")]).toEqual(["bought", "bought"]);
  expect(taken.size).toBe(3);
});
