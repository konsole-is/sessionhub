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

/** A path with the home folder shown as "~". */
export function shortPath(path: string, home: string | null): string {
  return home && path.startsWith(home) ? '~' + path.slice(home.length) : path;
}

export function basename(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
