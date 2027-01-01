import { z } from 'zod';
import {
  DEFAULT_AGENT_INSTRUCTIONS,
  DEFAULT_AUTO_FIX_RULE,
  DEFAULT_CI_INSTRUCTIONS,
  DEFAULT_CI_RULE,
} from './agent-instructions.ts';
import { ALERT_SOUNDS, DEFAULT_REVIEW_INSTRUCTIONS } from './auto-fix-messages.ts';
import {
  DEFAULT_AUTOREVIEW_INSTRUCTIONS,
  DEFAULT_FOLLOW_INSTRUCTIONS,
  DEFAULT_REMINDER,
  FOLLOW_INSTRUCTIONS_LIMIT,
} from './review-messages.ts';
import { themeSettingsSchema } from './themes/settings.ts';

/** The platform this code runs on. The renderer has no `process`, and uses the Linux defaults. */
const platform = (globalThis as { process?: { platform?: string } }).process?.platform;

const defaultExternalTerminal =
  platform === 'darwin'
    ? 'open -a Terminal {dir}'
    : 'x-terminal-emulator --working-directory={dir}';

/** A model name that the agent can take as one argument. */
export const modelNameSchema = z
  .string()
  .max(200, 'the model must not be longer than 200 characters')
  .regex(/^\P{Cc}*$/u, 'the model must not hold control characters')
  .trim()
  .min(1, 'the model must not be empty')
  .refine((name) => !name.startsWith('-'), 'the model must not start with "-"');

export const MIN_ZOOM = 75;
export const MAX_ZOOM = 200;
export const ZOOM_STEP = 5;
export const DEFAULT_ZOOM = 100;

/** The size of everything in the desktop app, in percent. */
export const zoomSchema = z
  .number()
  .min(MIN_ZOOM)
  .max(MAX_ZOOM)
  .multipleOf(ZOOM_STEP)
  .default(DEFAULT_ZOOM);

/** The zoom one step above (1) or below (-1) `zoom`, or `zoom` itself at the end of the range. */
export function stepZoom(zoom: number, step: 1 | -1): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom + step * ZOOM_STEP));
}

export const agentConfigSchema = z.object({
  /** The command typed into the shell to start the agent. */
  command: z.string().min(1),
  /** The command that resumes a session. `{id}` is the agent's session id. */
  resume: z.string().nullable().default(null),
  /**
   * The arguments that give the agent its start prompt, such as `-- {prompt}`. Without
   * it, the prompt is the only argument, and a prompt that starts with `-` is refused.
   */
  prompt: z.string().optional(),
  /**
   * Model arguments such as `--model {model}`. A matching built-in name and command
   * inherit their defaults. The legacy `gemini` command keeps `--model {model}` too.
   * Other profiles need explicit arguments to start with a model.
   */
  model: z.string().optional(),
  /** The model for new sessions that request none. Without it, the agent chooses. */
  defaultModel: modelNameSchema.optional(),
});

/**
 * The agents of a new configuration. A configured agent with the same name and command, but
 * without `model`, takes `model` from here.
 */
export const DEFAULT_AGENTS: Readonly<Record<string, AgentConfig>> = {
  claude: {
    command: 'claude',
    resume: 'claude --resume {id}',
    prompt: '-- {prompt}',
    model: '--model {model}',
  },
  codex: { command: 'codex', resume: 'codex resume {id}', model: '--model {model}' },
  gemini: {
    command: 'agy --server',
    resume: 'agy --server --conversation {id}',
    prompt: '--prompt-interactive {prompt}',
    model: '--model {model}',
  },
};

/** The model arguments for a launch, or undefined if this command cannot take a model. */
export function modelTemplate(agent: string, settings: AgentConfig): string | undefined {
  if (settings.model?.includes('{model}')) return settings.model;
  // Edited Gemini CLI profiles can still rely on the implicit model flag.
  if (agent === 'gemini' && settings.command === 'gemini') return '--model {model}';
  const builtIn = Object.hasOwn(DEFAULT_AGENTS, agent) ? DEFAULT_AGENTS[agent] : undefined;
  return builtIn?.command === settings.command ? builtIn.model : undefined;
}

const defaultWaits = { threads: true, comments: true, conflicts: true };

const defaultNotifications = {
  enabled: true,
  sound: true,
  soundName: 'chime' as const,
  notWhileLooking: true,
};

/**
 * Desktop notifications for session prompts and review feedback. Auto-fix limits review
 * alerts to questions.
 */
const notificationsSchema = z
  .object({
    enabled: z.boolean().default(true),
    sound: z.boolean().default(true),
    soundName: z.enum(ALERT_SOUNDS).default('chime'),
    /** No notification about a session that the owner looks at in the focused main window. */
    notWhileLooking: z.boolean().default(true),
  })
  .default(() => ({ ...defaultNotifications }));

const previousAgentInstructions = [
  'You run inside sessionhub, a desktop app in which the owner follows the work of each session.',
  'Keep that view current with the sessionhub MCP tools, as the sessionhub skill describes:',
  'report your status, explain the files you change, and add the pull requests and issues you open.',
  'Where these instructions and your global instructions disagree, follow these instructions.',
].join(' ');

const previousAutoFixRule = [
  'sessionhub watches the pull requests and issues of this session, and sends new review feedback',
  'to this session as messages that start with [sessionhub comment N ...].',
  'Do not run a review loop of your own: do not request reviews, and do not read the pull request',
  'again and again for new comments. Answer each entry with reply_to_comment, or with ask_owner',
  'when it needs the decision of the owner.',
].join(' ');

const defaultFollow = {
  instructions: DEFAULT_FOLLOW_INSTRUCTIONS,
  approve: true,
  approveWithoutReview: false,
  autoreview: false,
  autoreviewInstructions: DEFAULT_AUTOREVIEW_INSTRUCTIONS,
  remind: true,
  reminder: DEFAULT_REMINDER,
};

const followInstructions = z
  .string()
  .max(
    FOLLOW_INSTRUCTIONS_LIMIT,
    `the instructions must not be longer than ${FOLLOW_INSTRUCTIONS_LIMIT} characters`,
  );

/** What a review session does after the owner submitted a review. */
const followSchema = z
  .object({
    /** The end of each message about a change of the pull request. */
    instructions: followInstructions.default(DEFAULT_FOLLOW_INSTRUCTIONS),
    /** Submit starts with the choice to approve when the concerns are settled. */
    approve: z.boolean().default(true),
    /** A new review starts with the choice to approve when the agent finds nothing. */
    approveWithoutReview: z.boolean().default(false),
    /** A new review starts with the choice to let the agent run it. */
    autoreview: z.boolean().default(false),
    /** The end of each message in place of `instructions` while the agent runs the review. */
    autoreviewInstructions: followInstructions.default(DEFAULT_AUTOREVIEW_INSTRUCTIONS),
    /** Submit starts with the choice to remind the author of open concerns. */
    remind: z.boolean().default(true),
    /** The text of that reminder, as `reminderText` takes it. */
    reminder: z.string().default(DEFAULT_REMINDER),
  })
  .default(() => ({ ...defaultFollow }));

/** Review feedback on the pull requests and issues of the sessions, and the review sessions. */
const reviewsSchema = z
  .object({
    /** The kinds of entries that wait for the owner, and that auto-fix sends. */
    waits: z
      .object({
        threads: z.boolean().default(true),
        comments: z.boolean().default(true),
        conflicts: z.boolean().default(true),
      })
      .default(defaultWaits),
    /** The logins of the bots whose plain comments wait. A review by a bot always waits. */
    waitingBots: z.array(z.string()).default([]),
    /** Send each new entry to the owning session to fix, with the owner's instructions. */
    autoFix: z.boolean().default(false),
    /** "idle": when the agent waits for input. "now": as soon as a read finds it. */
    sendWhen: z.enum(['idle', 'now']).default('idle'),
    instructions: z.string().default(DEFAULT_REVIEW_INSTRUCTIONS),
    /** Added to the instructions of each agent session that starts while auto-fix is on. */
    autoFixRule: z
      .string()
      .overwrite((rule) => (rule === previousAutoFixRule ? DEFAULT_AUTO_FIX_RULE : rule))
      .default(DEFAULT_AUTO_FIX_RULE),
    /** Tell the owning session when all checks on the head commit of its pull request finish. */
    ciResults: z.boolean().default(true),
    /** Added to the instructions of each agent session that starts while CI results are on. */
    ciRule: z.string().default(DEFAULT_CI_RULE),
    /** The text under each CI result message. */
    ciInstructions: z.string().default(DEFAULT_CI_INSTRUCTIONS),
    /** Added to the end of the first prompt of each review session. Empty adds nothing. */
    startInstructions: z.string().default(''),
    follow: followSchema,
    notifications: notificationsSchema,
  })
  // A new object for each parse, so that a change to one configuration reaches no other.
  .default(() => ({
    waits: { ...defaultWaits },
    waitingBots: [],
    autoFix: false,
    sendWhen: 'idle' as const,
    instructions: DEFAULT_REVIEW_INSTRUCTIONS,
    autoFixRule: DEFAULT_AUTO_FIX_RULE,
    ciResults: true,
    ciRule: DEFAULT_CI_RULE,
    ciInstructions: DEFAULT_CI_INSTRUCTIONS,
    startInstructions: '',
    follow: { ...defaultFollow },
    notifications: { ...defaultNotifications },
  }));

/** The speech to text models that the app can download, by setting value. */
export const speechModelIds = ['moonshine-base', 'parakeet-tdt-0.6b', 'parakeet-ultra'] as const;
export type SpeechModelId = (typeof speechModelIds)[number];

/** The polling of one code host. */
const hostPollSchema = z
  .object({
    enabled: z.boolean().default(true),
    liveIntervalMinutes: z.number().positive().default(2),
    idleIntervalMinutes: z.number().positive().default(15),
  })
  .default({ enabled: true, liveIntervalMinutes: 2, idleIntervalMinutes: 15 });

/**
 * Moves the `github` block of a file from before the rename into `hosts.github`, when the
 * file has no `hosts.github`.
 */
function renameGithubBlock(config: unknown): unknown {
  if (!config || typeof config !== 'object' || !('github' in config)) return config;
  const { github, ...rest } = config as Record<string, unknown>;
  const hosts = (rest.hosts ?? {}) as Record<string, unknown>;
  if (typeof hosts !== 'object' || 'github' in hosts) return rest;
  return { ...rest, hosts: { ...hosts, github } };
}

function renameShellColumns(terminal: unknown): unknown {
  if (!terminal || typeof terminal !== 'object' || !('shellColumns' in terminal)) return terminal;
  const { shellColumns, ...rest } = terminal as Record<string, unknown>;
  return 'shellRows' in rest ? rest : { ...rest, shellRows: shellColumns };
}

// A file from before the rename can still hold a `github` block. It counts as hosts.github
// when the file has no hosts.github.
export const configSchema = z.preprocess(
  renameGithubBlock,
  z.object({
    /** Folders that the launcher searches for repositories. */
    roots: z.array(z.string()).default(['~/Documents']),
    /** How many folder levels below a root the launcher searches. */
    scanDepth: z.number().int().min(1).max(6).default(3),
    /** Folders that the launcher always lists, git repositories or not. */
    pinned: z.array(z.string()).default([]),
    agents: z
      .record(z.string(), agentConfigSchema)
      .superRefine((agents, context) => {
        for (const [name, settings] of Object.entries(agents)) {
          if (settings.defaultModel && !modelTemplate(name, settings))
            context.addIssue({
              code: 'custom',
              path: [name, 'defaultModel'],
              message: `Set Model arguments for ${name} (for example, --model {model}) or clear its default model.`,
            });
        }
      })
      .default(() =>
        Object.fromEntries(
          Object.entries(DEFAULT_AGENTS).map(([name, agent]) => [name, { ...agent }]),
        ),
      ),
    defaultAgent: z.string().default('claude'),
    autopilotPrompt: z.string().default(''),
    /**
     * The instructions that each agent session gets in its system prompt when sessionhub starts
     * or reopens it, for agents that can take them.
     */
    agentInstructions: z
      .string()
      .overwrite((text) => (text === previousAgentInstructions ? DEFAULT_AGENT_INSTRUCTIONS : text))
      .default(DEFAULT_AGENT_INSTRUCTIONS),
    /** `{file}` and `{line}` are replaced. */
    editor: z.string().default('code -g {file}:{line}'),
    /** `{dir}` is replaced. */
    externalTerminal: z.string().default(defaultExternalTerminal),
    /** Claude configuration folders whose sessions sessionhub reads. */
    claudeConfigDirs: z.array(z.string()).default(['~/.claude']),
    /** Extra Codex folders to check alongside those that sessionhub finds automatically. */
    codexConfigDirs: z.array(z.string().trim().min(1)).default([]),
    /** The code hosts whose pull requests the daemon polls, by host id. */
    hosts: z
      .object({ github: hostPollSchema })
      // A new object for each parse, so that a change to one configuration reaches no other.
      .default(() => ({
        github: { enabled: true, liveIntervalMinutes: 2, idleIntervalMinutes: 15 },
      })),
    // A file from before the rename can still hold shellColumns. It counts as shellRows when
    // the file has no shellRows.
    terminal: z.preprocess(
      renameShellColumns,
      z
        .object({
          fontSize: z.number().int().min(8).max(32).default(13),
          /** Right-click without a selection: "paste" pastes, "menu" does nothing. */
          rightClick: z.enum(['paste', 'menu']).default('paste'),
          scrollback: z.number().int().min(1000).max(200000).default(10000),
          /**
           * The most shell rows, stacked beside the agent terminal. More shells open as tabs in
           * them.
           */
          shellRows: z.number().int().min(1).max(4).default(2),
        })
        .default({ fontSize: 13, rightClick: 'paste', scrollback: 10000, shellRows: 2 }),
    ),
    /** Linux only: run the app under XWayland, so the floating panel can stay on top. */
    floatingPanelX11: z.boolean().default(true),
    /**
     * At the end of a turn, a Claude Code agent that changed files without explaining them,
     * or without a status report, is asked to report before it stops, once a turn.
     */
    remindToReport: z.boolean().default(true),
    speech: z
      .object({
        /** The model that turns speech into text, downloaded on first use. */
        model: z.enum(speechModelIds).default('moonshine-base'),
        /** Linux only: silence other apps while the microphone is open. */
        muteOthers: z.boolean().default(true),
      })
      .default({ model: 'moonshine-base', muteOthers: true }),
    reviews: reviewsSchema,
    sessionLoadingAnimations: z.boolean().default(true),
    /** Minimizing the main window shows the floating panel. */
    panelOnMinimize: z.boolean().default(true),
    /** Closing the main window keeps the app in the tray, on a desktop that has one. */
    closeToTray: z.boolean().default(true),
    /**
     * The keys of the app's shortcuts, by action name, such as `"rename": "Alt+R"`. `Mod` is Ctrl
     * on Linux and Command on macOS. `null` turns a shortcut off, and a missing action keeps its
     * default. The daemon does not read it. The app ignores an unknown action name, a key that
     * it cannot read, and a value that is neither a string nor null, so such a value never makes
     * the file invalid.
     */
    shortcuts: z.record(z.string(), z.unknown()).default({}),
    /**
     * The saved prompts that the prompt bar sends to an agent, in the order that the bar shows
     * them. The bar leaves out a prompt whose name or text is empty, which Settings keeps while
     * the owner types it. The daemon does not read it.
     */
    prompts: z.array(z.object({ name: z.string(), text: z.string() })).default([]),
    zoom: zoomSchema,
    /** How the app looks. */
    theme: themeSettingsSchema,
    /** Where new sessions in a git repository start. */
    worktrees: z
      .object({
        /** A new session in a main checkout starts in a new session worktree. */
        startSessionsInWorktree: z.boolean().default(true),
        /**
         * The folder of a new session worktree. `{repo}` is the folder name of the main
         * checkout, `{repoParent}` the folder that holds it, and `{id}` the session's short id.
         */
        path: z.string().min(1).default('{repoParent}/{repo}-{id}'),
        /**
         * Patterns, relative to the repository root and in git's syntax, of the ignored files
         * of the main checkout that sessionhub copies into a new session worktree.
         */
        copyFiles: z.array(z.string()).default(['.env', '.env.*']),
        /**
         * Settings of single repositories, by the real path of their main checkout. A missing
         * value follows the global one, and `copyFiles` adds to the global list.
         */
        repositories: z
          .record(
            z.string(),
            z.object({
              startSessionsInWorktree: z.boolean().optional(),
              copyFiles: z.array(z.string()).optional(),
            }),
          )
          .default({}),
      })
      .default({
        startSessionsInWorktree: true,
        path: '{repoParent}/{repo}-{id}',
        copyFiles: ['.env', '.env.*'],
        repositories: {},
      }),
  }),
);

export type AgentConfig = z.infer<typeof agentConfigSchema>;
export type Config = z.infer<typeof configSchema>;

export function defaultConfig(): Config {
  return configSchema.parse({});
}
