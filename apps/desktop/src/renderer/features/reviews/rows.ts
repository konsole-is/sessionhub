import { useState } from 'react';

/** Which rows of the Reviews tab are open, by an id. */
export interface Rows {
  isOpen: (id: string) => boolean;
  setOpen: (id: string, open: boolean) => void;
}

/** The rows that the owner opened or closed. Each other row is open when `initial` says so. */
export function useRows(initial: (id: string) => boolean): Rows & {
  openAll: (ids: string[]) => void;
} {
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map());
  return {
    isOpen: (id) => chosen.get(id) ?? initial(id),
    setOpen: (id, open) => setChosen((now) => new Map(now).set(id, open)),
    openAll: (ids) =>
      setChosen((now) => new Map([...now, ...ids.map((id) => [id, true] as const)])),
  };
}
