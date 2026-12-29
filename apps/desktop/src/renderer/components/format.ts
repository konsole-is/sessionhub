/** "now", "4m", "3h", "2d": how long ago a time was. */
export function ago(at: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return 'now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** The time of day, such as "10:12". */
export function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * A time that says its day when it is not today: "08:37 PM" today, "Tue 08:37 PM" in the six
 * days before, "Thu Oct 8th 08:37 PM" a week ago or more, with the year when it is not this
 * year's. The time of day is as clock shows it.
 */
export function when(at: number, now = Date.now()): string {
  const date = new Date(at);
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);
  if (days <= 0) return clock(at);
  const weekday = date.toLocaleDateString('en-US', { weekday: 'short' });
  if (days < 7) return `${weekday} ${clock(at)}`;
  const month = date.toLocaleDateString('en-US', { month: 'short' });
  const year = date.getFullYear() === new Date(now).getFullYear() ? '' : ` ${date.getFullYear()}`;
  return `${weekday} ${month} ${ordinal(date.getDate())}${year} ${clock(at)}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Local midnight of the day of `at`. */
function startOfDay(at: number): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** "1st", "2nd", "3rd", "11th", "22nd". */
function ordinal(day: number): string {
  const teen = day % 100 >= 11 && day % 100 <= 13;
  const suffix = teen ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] ?? 'th');
  return `${day}${suffix}`;
}

export { folderName as basename } from '@sessionhub/protocol';

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** An agent id such as "codex" as a name. */
export function agentLabel(agent: string): string {
  return agent.charAt(0).toUpperCase() + agent.slice(1);
}
