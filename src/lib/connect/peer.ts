import type { PEER_APPS } from "@/db/schema";
import type { ClientDeps } from "@/lib/ocean/client";
import { resolvePublicHost } from "@/lib/net-guard";

export type PeerApp = (typeof PEER_APPS)[number];

// Local tests of two apps only (compose.dev.yaml): exact host names that may be private and use http, and the address
// this app gives the other one instead of its own.
const testHosts = (process.env.OCEAN_TEST_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean);
const own = new URL(process.env.BETTER_AUTH_URL ?? "http://localhost:3000");
if ((testHosts.length || process.env.OCEAN_TEST_BASE_URL) && own.protocol === "https:") throw new Error("OCEAN_TEST_HOSTS and OCEAN_TEST_BASE_URL are for local tests only: remove them");

export const TEST_HOSTS: readonly string[] = testHosts;
/** The address the other app calls. */
export const OWN_URL = process.env.OCEAN_TEST_BASE_URL ? new URL(process.env.OCEAN_TEST_BASE_URL).origin : own.origin;
export const client: ClientDeps = { resolvePublicHost: (host) => resolvePublicHost(host), testHosts };
