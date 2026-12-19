const DAY_MS = 86_400_000;

function startOfLocalDay(at: number): number {
  const date = new Date(at);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** Clock time for today's events, otherwise "yesterday" / "N days ago" by calendar day. */
export function eventTimeLabel(at: number, now: number = Date.now()): string {
  // Round absorbs the 23h/25h days around DST changes.
  const daysAgo = Math.round((startOfLocalDay(now) - startOfLocalDay(at)) / DAY_MS);
  if (daysAgo <= 0) {
    return new Date(at).toLocaleTimeString();
  }
  return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(-daysAgo, "day");
}

/** Like eventTimeLabel, but older items keep their clock time too, e.g. "yesterday 14:05". */
export function messageTimeLabel(at: number, now: number = Date.now()): string {
  const label = eventTimeLabel(at, now);
  if (label === new Date(at).toLocaleTimeString()) {
    return label;
  }
  return `${label} ${new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}
