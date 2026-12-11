import { Resolver } from "node:dns/promises";

type Dns = {
  resolveMx(name: string): Promise<{ exchange: string; priority: number }[]>;
  resolve4(name: string): Promise<string[]>;
  resolve6(name: string): Promise<string[]>;
  cancel?(): void;
};

const TTL_MS = 60 * 60 * 1000;
const MAX_CACHE = 20_000;
const CONCURRENCY = 10;
const CALL_BUDGET_MS = 60_000;
// Insertion order doubles as recency: a hit is re-inserted, the oldest key is evicted first.
const cache = new Map<string, { valid: boolean; at: number }>();
// Process-wide, so parallel imports together never run more than ten lookups.
let active = 0;
const waiting: (() => void)[] = [];

async function withSlot<T>(task: () => Promise<T>): Promise<T> {
  if (active < CONCURRENCY) active++;
  else {
    // The releasing caller hands its slot over directly, so nobody can slip in between.
    const { promise, resolve } = Promise.withResolvers<void>();
    waiting.push(resolve);
    await promise;
  }
  try {
    return await task();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

const codeOf = (error: unknown) => (error as { code?: string } | null)?.code;
// "This name has no such records" vs "could not ask": only the first may mark an address invalid.
const isAbsent = (error: unknown) => ["ENODATA", "ENOTFOUND"].includes(codeOf(error) ?? "");
// Private zones are never public mail domains; refusing them also keeps the resolver from answering about them.
const INTERNAL = /(^|\.)(local|localhost|internal|lan|corp|arpa|intranet)$/;

/** Whether a domain can receive mail (RFC 5321 §5.1, RFC 7505 null MX). Lookup failures count as valid. */
export async function domainAcceptsMail(domain: string, dns: Dns): Promise<boolean> {
  if (!domain.includes(".") || INTERNAL.test(domain)) return false;
  try {
    const mx = await dns.resolveMx(domain);
    if (mx.length > 0) return !mx.every((r) => r.exchange === "" || r.exchange === ".");
  } catch (error) {
    if (codeOf(error) === "ENOTFOUND") return false;
    if (!isAbsent(error)) return true;
  }
  // No MX: the domain's own address records act as an implicit MX.
  const any = async (query: Promise<string[]>) => query.then((r) => r.length > 0).catch((e: unknown) => !isAbsent(e));
  const [v4, v6] = await Promise.all([any(dns.resolve4(domain)), any(dns.resolve6(domain))]);
  return v4 || v6;
}

/**
 * Checks each distinct domain once (cached for an hour). Lookups share ten process-wide slots; a call that
 * runs past its budget cancels what is left, and those domains count as valid without being cached.
 */
export async function checkDomains(domains: Iterable<string>, dns: Dns = new Resolver({ timeout: 3000, tries: 1 }), now = Date.now()) {
  const result = new Map<string, boolean>();
  const pending: string[] = [];
  for (const domain of new Set(domains)) {
    const hit = cache.get(domain);
    if (hit && now - hit.at < TTL_MS) {
      cache.delete(domain);
      cache.set(domain, hit);
      result.set(domain, hit.valid);
    } else pending.push(domain);
  }
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    dns.cancel?.();
  }, CALL_BUDGET_MS);
  let next = 0;
  const lane = async () => {
    while (next < pending.length && !expired) {
      const domain = pending[next++];
      const valid = await withSlot(() => (expired ? Promise.resolve(true) : domainAcceptsMail(domain, dns)));
      result.set(domain, valid);
      if (expired) continue;
      if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string);
      cache.set(domain, { valid, at: now });
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, lane));
  } finally {
    clearTimeout(timer);
  }
  for (const domain of pending) if (!result.has(domain)) result.set(domain, true);
  return result;
}
