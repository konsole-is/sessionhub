/**
 * The entry of a menu that `key` moves the focus to from `current`: Up and Down go around, Home and
 * End go to the ends. Null for another key.
 */
export function menuStep<T>(key: string, entries: T[], current: T | null): T | null {
  const index = current === null ? -1 : entries.indexOf(current);
  const last = entries.length - 1;
  if (key === 'Home') return entries[0] ?? null;
  if (key === 'End') return entries[last] ?? null;
  if (key === 'ArrowDown') return entries[index === last ? 0 : index + 1] ?? null;
  if (key === 'ArrowUp') return entries[index <= 0 ? last : index - 1] ?? null;
  return null;
}
