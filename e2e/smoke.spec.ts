import { expect, test } from "@playwright/test";

test("health reports the database as up", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ ok: true, db: "up" });
});

test("home page renders", async ({ request }) => {
  const response = await request.get("/");
  expect(response.status()).toBe(200);
});
