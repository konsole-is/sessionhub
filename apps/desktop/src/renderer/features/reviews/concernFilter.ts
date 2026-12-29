import { useEffect, useState } from 'react';
import type { ConcernGroup, ReviewConcern } from '@sessionhub/protocol';

/** The filter of the list of concerns. */
export interface ConcernFilter {
  chosen: ConcernGroup | 'all';
  choose: (chosen: ConcernGroup | 'all') => void;
  /** Keeps the concern where it is after the owner replies, until they decide on it or choose a filter. */
  hold: (concern: ReviewConcern) => void;
  /** The group that the concern is listed in. */
  placeOf: (concern: ReviewConcern) => ConcernGroup;
  shows: (concern: ReviewConcern) => boolean;
}

type Listener = (sessionId: string, id: string) => void;
const listeners = new Set<Listener>();

/** Lists the concern `id` in its own group again, after the owner decided on it in any tab. */
export function releaseConcern(sessionId: string, id: string) {
  for (const listener of listeners) listener(sessionId, id);
}

export function useConcernFilter(sessionId: string): ConcernFilter {
  const [chosen, setChosen] = useState<ConcernGroup | 'all'>('all');
  const [held, setHeld] = useState<ReadonlyMap<string, ConcernGroup>>(new Map());
  useEffect(() => {
    const release: Listener = (session, id) => {
      if (session === sessionId)
        setHeld((now) => new Map([...now].filter(([held]) => held !== id)));
    };
    listeners.add(release);
    return () => {
      listeners.delete(release);
    };
  }, [sessionId]);
  const placeOf = ({ id, group }: ReviewConcern) =>
    group === 'needs_you' ? group : (held.get(id) ?? group);
  return {
    chosen,
    choose: (next) => {
      setChosen(next);
      setHeld(new Map());
    },
    hold: (concern) => setHeld((now) => new Map(now).set(concern.id, placeOf(concern))),
    placeOf,
    shows: (concern) => chosen === 'all' || chosen === placeOf(concern),
  };
}
