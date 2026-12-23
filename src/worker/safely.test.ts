import { expect, it } from "vitest";
import { safely } from "./safely";

it("keeps of a failed job its kind, its code and the places in our code, and nothing it read", async () => {
  const fails = Object.assign(new TypeError('Key (email)=(jan@example.com) already exists.\n    at jan@example.com'), { code: "23505", detail: "Jan Kowalski", cause: new Error("+48 600 100 200") });
  const kept: Error = await safely(() => Promise.reject(fails))().catch((error) => error);
  expect([kept.message, kept.cause, Object.keys(kept)]).toEqual(["TypeError (23505)", undefined, []]);
  expect(kept.stack).toMatch(/^TypeError \(23505\)\n {4}at /);
  expect(kept.stack).not.toMatch(/jan@|Kowalski|600/);
  const query: Error = await safely(() => Promise.reject(new Error("database query failed (57P01)")))().catch((error) => error);
  expect(query.message).toBe("Error (57P01)");
  expect(await safely(async (n: number) => n + 1)(1)).toBe(2);
});
