/** Lets `atOnce` pieces of work run at a time; the rest wait in order. */
function gate(atOnce: number) {
  let running = 0;
  const waiting: { by: string; go: () => void }[] = [];
  return {
    /** Whether `by` (or everyone together) has so much waiting already that more is better refused than queued. */
    full: (by: string) => waiting.length >= 60 || waiting.filter((w) => w.by === by).length >= 15,
    async run<T>(by: string, work: () => Promise<T>): Promise<T> {
      if (running >= atOnce) await new Promise<void>((go) => waiting.push({ by, go }));
      else running++;
      try {
        return await work();
      } finally {
        // The place goes to the next one directly, so nobody can slip in between.
        const next = waiting.shift();
        if (next) next.go();
        else running--;
      }
    },
  };
}

/** The API shares the web process's database connections with the panel. */
export const answers = gate(3);
/** And its DNS lookups with imports and saved contacts. */
export const lookups = gate(3);
