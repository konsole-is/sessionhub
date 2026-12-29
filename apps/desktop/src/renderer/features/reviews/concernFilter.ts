import { useState } from 'react';
import type { ConcernGroup, ReviewConcern } from '@sessionhub/protocol';

/** The filter of the list of concerns. */
export interface ConcernFilter {
  chosen: ConcernGroup | 'all';
  choose: (chosen: ConcernGroup | 'all') => void;
  /** Keeps the concern where it is after the owner replies, until they decide on it or choose a filter. */
  hold: (concern: ReviewConcern) => void;
  /** Lists the concern in its own group again. */
  release: (concern: ReviewConcern) => void;
  /** The group that the concern is listed in. */
  placeOf: (concern: ReviewConcern) => ConcernGroup;
  shows: (concern: ReviewConcern) => boolean;
}

export function useConcernFilter(): ConcernFilter {
  const [chosen, setChosen] = useState<ConcernGroup | 'all'>('all');
  const [held, setHeld] = useState<ReadonlyMap<string, ConcernGroup>>(new Map());
  const placeOf = ({ id, group }: ReviewConcern) =>
    group === 'needs_you' ? group : (held.get(id) ?? group);
  return {
    chosen,
    choose: (next) => {
      setChosen(next);
      setHeld(new Map());
    },
    hold: (concern) => setHeld((now) => new Map(now).set(concern.id, placeOf(concern))),
    release: ({ id }) => setHeld((now) => new Map([...now].filter(([held]) => held !== id))),
    placeOf,
    shows: (concern) => chosen === 'all' || chosen === placeOf(concern),
  };
}
