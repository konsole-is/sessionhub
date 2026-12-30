import type { ProjectAlertItem } from '@sessionhub/protocol';

/** A place of the project page that can hold what an alert is about. */
export type ProjectPlace =
  { kind: 'overview' } | { kind: 'decision'; decisionId: string; revision: number };

/** What a clicked alert opens. A new click is a new object. */
export interface ProjectTarget {
  item: ProjectAlertItem;
}

/** Whether `place` shows what the alert about `item` tells the owner to look at. */
export function showsItem(place: ProjectPlace, item: ProjectAlertItem): boolean {
  if (item.kind === 'planChange') return place.kind === 'overview';
  if (place.kind !== 'decision' || place.decisionId !== item.decisionId) return false;
  // The discussion is the same on each revision.
  return item.kind === 'answer' || place.revision === item.revision;
}
