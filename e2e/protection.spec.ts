import { expect, test } from "@playwright/test";

const PROTECTED_PAGES = ["/", "/team", "/account", "/new-password"];

test("every application page redirects to sign-in without a session", async ({ request }) => {
  for (const path of PROTECTED_PAGES) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(307);
    expect(response.headers().location, path).toMatch(/^\/sign-in/);
  }
});

test("server actions are unreachable without a session", async ({ request }) => {
  const response = await request.post("/team", { headers: { "Next-Action": "0".repeat(42) }, data: "[]", maxRedirects: 0 });
  expect(response.status()).toBe(307);
});

test("a forged session cookie is rejected by the server-side check", async ({ request }) => {
  const response = await request.get("/team", { headers: { cookie: "better-auth.session_token=forged.value" }, maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(response.headers().location).toMatch(/^\/sign-in/);
});

test("public routes stay reachable", async ({ request }) => {
  for (const path of ["/sign-in", "/invite/not-a-real-token", "/api/health", "/robots.txt"]) {
    expect((await request.get(path, { maxRedirects: 0 })).status(), path).toBe(200);
  }
});

test("public sign-up is disabled", async ({ request }) => {
  const response = await request.post("/api/auth/sign-up/email", {
    data: { email: "intruder@example.com", password: "a-long-enough-password", name: "Intruder" },
  });
  expect(response.ok()).toBe(false);
});
