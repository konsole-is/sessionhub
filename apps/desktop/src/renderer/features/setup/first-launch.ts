import type { Project, Session } from '@sessionhub/protocol';

const SETUP = 'walkthrough.setup';
export const LAST_SESSION = 'sessionhub.lastSession';

/** What the window stored on earlier launches. */
export interface StoredLaunch {
  setup: string | null;
  lastSession: string | null;
}

export const readStoredLaunch = (): StoredLaunch => ({
  setup: localStorage.getItem(SETUP),
  lastSession: localStorage.getItem(LAST_SESSION),
});

export const storeSetup = (result: 'done' | 'skipped') => localStorage.setItem(SETUP, result);

/**
 * Whether the app must show the welcome screen: nobody finished or skipped setup, and nobody used
 * sessionhub before. An `outside` session is no use of sessionhub, because `sessionhub install`
 * reports each session that the user runs in a terminal.
 */
export const isFirstLaunch = ({
  sessions,
  projects,
  stored,
}: {
  sessions: Array<Pick<Session, 'outside'>>;
  projects: Project[];
  stored: StoredLaunch;
}): boolean =>
  stored.setup === null &&
  stored.lastSession === null &&
  projects.length === 0 &&
  sessions.every(({ outside }) => outside);
