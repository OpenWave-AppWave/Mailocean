const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function parts(timeZone: string, at: Date) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
  });
  return Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
}

/** Weekday (0 = Sunday) and minutes after midnight in a time zone. */
export function localClock(timeZone: string, at: Date) {
  const p = parts(timeZone, at);
  return { weekday: WEEKDAYS.indexOf(p.weekday), minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/** The instant the current day began in a time zone (DST changes on that day are ignored). */
export function startOfDay(timeZone: string, at: Date) {
  const p = parts(timeZone, at);
  const wall = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
  const offset = wall - Math.floor(at.getTime() / 60_000) * 60_000;
  return new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)) - offset);
}

/** The instant a wall clock ("2027-01-05T09:00") shows in a time zone; null when it shows no time, or skips it in spring. */
export function atLocal(timeZone: string, wall: string): Date | null {
  const asked = Date.parse(`${wall}Z`);
  if (Number.isNaN(asked)) return null;
  const shown = (at: number) => {
    const p = parts(timeZone, new Date(at));
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
  };
  // The offset there, looked up twice: near a change of the clocks the first look may be on the other side of it.
  const guess = asked - (shown(asked) - asked);
  const at = asked - (shown(guess) - guess);
  return shown(at) === asked ? new Date(at) : null;
}

/** Whether a sending window (days, minutes from-to) is open at `at` in its time zone. */
export function windowOpen(window: { timeZone: string; sendDays: number[]; windowStart: number; windowEnd: number }, at: Date) {
  const { weekday, minutes } = localClock(window.timeZone, at);
  return window.sendDays.includes(weekday) && minutes >= window.windowStart && minutes < window.windowEnd;
}
