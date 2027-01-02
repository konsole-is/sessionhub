import type { ReactNode } from 'react';
import type { FakeBridge, FakeHandlers } from '../../demo/fake-bridge.ts';
import type { ReviewEntry } from '@sessionhub/protocol';
import type { OpenGit } from '../git/target.ts';
import type { Tab } from '../session/SessionView.tsx';
import type { SectionId } from '../settings/tabs.ts';
import type { Side } from '../terminal/side.ts';

/** A place in the app that a stop opens. */
export type TourPlace =
  /** The dialog that starts a session in a repository, or a review of a pull request. */
  | { kind: 'launcher'; starts: 'session' | 'review' }
  | {
      kind: 'session';
      sessionId: string;
      tab: Tab;
      reviewPanel?: 'files' | 'review';
      /** What the column beside the terminal shows. */
      side: Side;
      /** For the Git tab: the item and the entry that it opens. */
      git?: Parameters<OpenGit>[0];
      /** For the Reviews tab of a review session: the entry that it opens. */
      review?: ReviewEntry;
    };

/** A button of a stop that leaves the tour for a place in the real app. */
export interface TourAction {
  label: string;
  /** The tab of Settings that it opens. */
  settings: SectionId;
}

/** A mark of the app, such as the dot of a session, and what it means. */
export interface LegendRow {
  mark: ReactNode;
  label: string;
  text: string;
}

export interface TourStop {
  id: string;
  place: TourPlace;
  /** The `data-tour` value of the element that the stop explains, which stays bright. */
  target: string;
  /** Which bottom corner the card covers when `target` leaves no room beside it. */
  corner?: 'left' | 'right';
  title: string;
  /** At most two short sentences. */
  text: string;
  legend?: LegendRow[];
  /** The `data-tour` value of the one element that takes clicks and keys. It can be inside `target`. */
  live?: string;
  /** Restrict clicks and keyboard focus to these parts of the live area. */
  liveParts?: string[];
  /** The invitation to use the `live` element, such as "Try it: pick an answer." */
  tryIt?: string;
  action?: TourAction;
}

export interface Tour {
  stops: TourStop[];
  /** Makes the demo data of one run. The handlers change it, and `emit` tells the app. */
  world: (emit: FakeBridge['emit']) => FakeHandlers;
}
