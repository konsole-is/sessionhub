import {
  RpcError,
  type ChangesView,
  type Config,
  type Message,
  type Project,
  type Thread,
} from '@sessionhub/protocol';
import {
  DEFAULT_AGENT_INSTRUCTIONS,
  DEFAULT_AUTO_FIX_RULE,
  DEFAULT_CI_INSTRUCTIONS,
  DEFAULT_CI_RULE,
} from '@sessionhub/protocol/agent-instructions';
import { DEFAULT_REVIEW_INSTRUCTIONS } from '@sessionhub/protocol/auto-fix';
import {
  DEFAULT_AUTOREVIEW_INSTRUCTIONS,
  DEFAULT_FOLLOW_INSTRUCTIONS,
  DEFAULT_REMINDER,
} from '@sessionhub/protocol/review-messages';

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

/**
 * The Review alerts of a configuration that a daemon of an earlier release sends, in part or not
 * at all.
 */
type OlderKeys =
  | 'notifications'
  | 'autoFixRule'
  | 'ciResults'
  | 'ciRule'
  | 'ciInstructions'
  | 'startInstructions'
  | 'follow'
  | 'waitingBots';
type OlderReviews = Omit<Reviews, OlderKeys> &
  Partial<Omit<Pick<Reviews, OlderKeys>, 'follow'>> & { follow?: Partial<Reviews['follow']> };

/**
 * A configuration with the Review alerts and agent instructions of this release, also from a
 * daemon of a release before them, which sends some of them or none. A save then writes them
 * into the file.
 */
export function configFromOlderDaemon(
  config: Omit<Config, 'reviews' | 'agentInstructions'> & {
    reviews?: OlderReviews;
    agentInstructions?: string;
  },
): Config {
  const reviews: OlderReviews = config.reviews ?? {
    waits: { threads: true, comments: true, conflicts: true },
    autoFix: false,
    sendWhen: 'idle',
    instructions: DEFAULT_REVIEW_INSTRUCTIONS,
  };
  return {
    ...config,
    agentInstructions: config.agentInstructions ?? DEFAULT_AGENT_INSTRUCTIONS,
    reviews: {
      ...reviews,
      waitingBots: reviews.waitingBots ?? [],
      autoFixRule: reviews.autoFixRule ?? DEFAULT_AUTO_FIX_RULE,
      ciResults: reviews.ciResults ?? true,
      ciRule: reviews.ciRule ?? DEFAULT_CI_RULE,
      ciInstructions: reviews.ciInstructions ?? DEFAULT_CI_INSTRUCTIONS,
      startInstructions: reviews.startInstructions ?? '',
      follow: {
        instructions: DEFAULT_FOLLOW_INSTRUCTIONS,
        approve: true,
        approveWithoutReview: false,
        autoreview: false,
        autoreviewInstructions: DEFAULT_AUTOREVIEW_INSTRUCTIONS,
        remind: true,
        reminder: DEFAULT_REMINDER,
        ...reviews.follow,
      },
      notifications: reviews.notifications ?? {
        enabled: true,
        sound: true,
        soundName: 'chime',
        notWhileLooking: true,
      },
    },
  };
}

/** The projects of `projects.list`, and no projects from a daemon of a release before them. */
export async function projectsFromOlderDaemon(list: Promise<Project[]>): Promise<Project[]> {
  try {
    return await list;
  } catch (error) {
    if (error instanceof RpcError && error.code === 'unknown_method') return [];
    throw error;
  }
}
