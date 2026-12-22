// The API shares the web process's database connections with the panel: a few answers are prepared at a time, the rest wait.
const AT_ONCE = 3;
const MAX_WAITING = 60;
let running = 0;
const waiting: (() => void)[] = [];

/** So many wait already that a new request is better refused than queued. */
export const tooBusy = () => waiting.length >= MAX_WAITING;

export async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try {
    return await work();
  } finally {
    // The place goes to the next one directly, so nobody can slip in between.
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}
