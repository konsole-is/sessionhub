import { z } from 'zod';

/** The platform this code runs on. The renderer has no `process`, and uses the Linux defaults. */
const platform = (globalThis as { process?: { platform?: string } }).process?.platform;

const defaultExternalTerminal =
  platform === 'darwin'
    ? 'open -a Terminal {dir}'
    : 'x-terminal-emulator --working-directory={dir}';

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
});

/** The speech to text models that the app can download, by setting value. */
export const speechModelIds = ['moonshine-base', 'parakeet-tdt-0.6b'] as const;
export type SpeechModelId = (typeof speechModelIds)[number];

function renameShellColumns(terminal: unknown): unknown {
  if (!terminal || typeof terminal !== 'object' || !('shellColumns' in terminal)) return terminal;
  const { shellColumns, ...rest } = terminal as Record<string, unknown>;
  return 'shellRows' in rest ? rest : { ...rest, shellRows: shellColumns };
}

export const configSchema = z.object({
  /** Folders that the launcher searches for repositories. */
  roots: z.array(z.string()).default(['~/Documents']),
  /** How many folder levels below a root the launcher searches. */
  scanDepth: z.number().int().min(1).max(6).default(3),
  /** Folders that the launcher always lists, git repositories or not. */
  pinned: z.array(z.string()).default([]),
  agents: z.record(z.string(), agentConfigSchema).default({
    claude: { command: 'claude', resume: 'claude --resume {id}', prompt: '-- {prompt}' },
    codex: { command: 'codex', resume: 'codex resume {id}' },
    gemini: { command: 'gemini', resume: null },
  }),
  defaultAgent: z.string().default('claude'),
  /** `{file}` and `{line}` are replaced. */
  editor: z.string().default('code -g {file}:{line}'),
  /** `{dir}` is replaced. */
  externalTerminal: z.string().default(defaultExternalTerminal),
  /** Claude configuration folders whose sessions sessionhub reads. */
  claudeConfigDirs: z.array(z.string()).default(['~/.claude']),
  github: z
    .object({
      enabled: z.boolean().default(true),
      liveIntervalMinutes: z.number().positive().default(2),
      idleIntervalMinutes: z.number().positive().default(15),
    })
    .default({ enabled: true, liveIntervalMinutes: 2, idleIntervalMinutes: 15 }),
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
    })
    .default({ model: 'moonshine-base' }),
  /** Minimizing the main window shows the floating panel. */
  panelOnMinimize: z.boolean().default(true),
  /**
   * The keys of the app's shortcuts, by action name, such as `"rename": "Alt+R"`. `Mod` is Ctrl
   * on Linux and Command on macOS. `null` turns a shortcut off, and a missing action keeps its
   * default. The daemon does not read it. The app ignores an unknown action name, a key that
   * it cannot read, and a value that is neither a string nor null, so such a value never makes
   * the file invalid.
   */
  shortcuts: z.record(z.string(), z.unknown()).default({}),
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
});

export type AgentConfig = z.infer<typeof agentConfigSchema>;
export type Config = z.infer<typeof configSchema>;

export function defaultConfig(): Config {
  return configSchema.parse({});
}
