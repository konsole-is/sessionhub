import { createContext, use } from 'react';
import type { ReviewView } from '@sessionhub/protocol';
import type { KeptTexts } from './keptTexts.ts';

/** What the blocks of a review share: the view, and the comment that is open for editing. */
export interface ReviewState {
  view: ReviewView;
  /** The id of the comment whose text field is open, or null. */
  editing: number | null;
  setEditing: (id: number | null) => void;
  /** The name of the agent of the session, as the texts show it. */
  agent: string;
  /** The ids of the threads on GitHub to open in Changes. A new set asks again. */
  openThreads?: ReadonlySet<string> | undefined;
  /** The ids of the comments that show as new. */
  fresh?: ReadonlySet<string>;
  /** Absent where a field stays mounted, and so keeps its text itself. */
  texts?: KeptTexts;
}

export const ReviewContext = createContext<ReviewState | null>(null);

export function useReviewState(): ReviewState {
  const state = use(ReviewContext);
  if (!state) throw new Error('A review block needs a ReviewContext.');
  return state;
}

/** Focuses the block around `element`, for a control that goes away with its own action. */
export const focusBlock = (element: Element | null) =>
  element?.parentElement?.closest<HTMLElement>('[tabindex="-1"]')?.focus();
