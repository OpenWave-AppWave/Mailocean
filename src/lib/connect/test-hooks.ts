// Local tests of two apps only (compose.dev.yaml): exact host names that may be private and use http, and the address this
// app gives the other one instead of its own. The migrator, which runs before the web server, and the worker import this
// file, so neither starts with them on a public server. Not an exception: Next.js would log it and go on.
export const OCEAN_TEST_HOSTS: readonly string[] = (process.env.OCEAN_TEST_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean);
export const OCEAN_TEST_BASE_URL = process.env.OCEAN_TEST_BASE_URL || null;

if ((OCEAN_TEST_HOSTS.length || OCEAN_TEST_BASE_URL) && process.env.BETTER_AUTH_URL?.trim().toLowerCase().startsWith("https:")) {
  console.error("OCEAN_TEST_HOSTS and OCEAN_TEST_BASE_URL are for local tests only: remove them");
  process.exit(1);
}
