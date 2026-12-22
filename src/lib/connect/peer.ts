import type { PEER_APPS } from "@/db/schema";
import { resolvePublicHost } from "@/lib/net-guard";
import type { ClientDeps } from "@/lib/ocean/client";
import { OCEAN_TEST_BASE_URL, OCEAN_TEST_HOSTS } from "./test-hooks";

export type PeerApp = (typeof PEER_APPS)[number];

/** The address the other app calls. */
export const OWN_URL = new URL(OCEAN_TEST_BASE_URL ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3000").origin;
export const client: ClientDeps = { resolvePublicHost: (host) => resolvePublicHost(host), testHosts: OCEAN_TEST_HOSTS };
