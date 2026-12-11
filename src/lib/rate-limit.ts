// shortcut: in-memory fixed window, correct for the single web container; move to Postgres if web scales out.
const windows = new Map<string, { start: number; count: number }>();

/** True while `key` has made fewer than `limit` calls in the current window. */
export function allow(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
  const current = windows.get(key);
  if (!current || now - current.start >= windowMs) {
    windows.set(key, { start: now, count: 1 });
    return true;
  }
  current.count += 1;
  return current.count <= limit;
}
