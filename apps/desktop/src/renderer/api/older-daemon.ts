import type { ChangesView, Config, Message, Thread } from '@sessionhub/protocol';
import { DEFAULT_REVIEW_INSTRUCTIONS } from '@sessionhub/protocol/auto-fix';

/** A thread as a daemon of the release before the code host rename sends it. */
type OlderThread = Omit<Thread, 'host' | 'messages' | 'fix'> & {
  host?: Thread['host'];
  fix?: boolean;
  github?: { prUrl: string; threadId: string; outdated: boolean } | null;
  messages: Array<
    Omit<Message, 'author' | 'postedToHost'> & {
      author: Message['author'] | 'github';
      postedToHost?: boolean;
      postedToGithub?: boolean;
    }
  >;
};

/** A thread in the names of this release. The daemon of the release before sends GitHub names. */
export function fromOlderDaemon(thread: OlderThread): Thread {
  const { github, ...rest } = thread;
  const host = thread.host ?? (github ? { host: 'github', hostName: 'GitHub', ...github } : null);
  return {
    ...rest,
    host,
    fix: thread.fix ?? false,
    messages: thread.messages.map(({ postedToGithub, ...message }) => ({
      ...message,
      author: message.author === 'github' ? 'host' : message.author,
      postedToHost: message.postedToHost ?? postedToGithub ?? false,
    })),
  };
}

/** A Changes view in the names of this release, also from a daemon of the release before. */
export function changesFromOlderDaemon(view: ChangesView): ChangesView {
  return { ...view, threads: (view.threads as OlderThread[]).map(fromOlderDaemon) };
}

type Reviews = Config['reviews'];

/** The Review alerts of a configuration that a daemon of an earlier release sends, in part or not at all. */
type OlderReviews = Omit<Reviews, 'notifications'> & Partial<Pick<Reviews, 'notifications'>>;

/**
 * A configuration with the Review alerts of this release, also from a daemon of a release
 * before them, which sends none or no notification settings. A save then writes them into
 * the file.
 */
export function configFromOlderDaemon(
  config: Omit<Config, 'reviews'> & { reviews?: OlderReviews },
): Config {
  const reviews = config.reviews ?? {
    waits: { threads: true, comments: true, conflicts: true },
    autoFix: false,
    sendWhen: 'idle',
    instructions: DEFAULT_REVIEW_INSTRUCTIONS,
  };
  return {
    ...config,
    reviews: {
      ...reviews,
      notifications: reviews.notifications ?? {
        enabled: true,
        sound: true,
        soundName: 'chime',
        notWhileLooking: true,
      },
    },
  };
}
