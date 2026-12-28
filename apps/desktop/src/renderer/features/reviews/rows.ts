import { useState } from 'react';

/** Which rows of the Reviews tab are open, by an id. */
export interface Rows {
  isOpen: (id: string) => boolean;
  setOpen: (id: string, open: boolean) => void;
  /** Whether the owner closed the row, so that nothing else opens it. */
  isFolded: (id: string) => boolean;
}

/** The rows that the owner opened or closed. Each other row is open when `initial` says so. */
export function useRows(initial: (id: string) => boolean): Rows & {
  openAll: (ids: string[]) => void;
} {
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map());
  return {
    isOpen: (id) => chosen.get(id) ?? initial(id),
    setOpen: (id, open) => setChosen((now) => new Map(now).set(id, open)),
    isFolded: (id) => chosen.get(id) === false,
    openAll: (ids) =>
      setChosen((now) => new Map([...now, ...ids.map((id) => [id, true] as const)])),
  };
}
