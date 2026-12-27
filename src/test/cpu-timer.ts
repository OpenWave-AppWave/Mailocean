/**
 * The work done since the call, in milliseconds: a busy machine is not slow code. It counts the whole process, so each test
 * file needs one of its own (`pool: "forks"` in `vitest.config.mts`).
 */
export function cpuTimer() {
  const before = process.cpuUsage();
  return () => process.cpuUsage(before).user / 1000;
}
