import { configSchema, type Config } from '@sessionhub/protocol';
import type { SaveConfigResult } from '../shared/bridge.ts';

/** A command setting whose value changed. A null value is a command that is not set. */
export interface CommandChange {
  label: string;
  before: string | null;
  after: string | null;
}

/** The daemon calls that saving needs. */
export interface ConfigStore {
  getConfig(): Promise<Config>;
  setConfig(config: Config): Promise<Config>;
}

function commands(config: Config): Array<[string, string | null]> {
  return Object.entries(config.agents).flatMap(([name, agent]): Array<[string, string | null]> => [
    [`${name} start command`, agent.command],
    [`${name} resume command`, agent.resume],
    [`${name} prompt arguments`, agent.prompt ?? null],
  ]);
}

const globalCommands = (config: Config): Array<[string, string | null]> => [
  ['Editor command', config.editor],
  ['External terminal command', config.externalTerminal],
];

/**
 * The settings that sessionhub runs as programs and that differ between the two
 * configurations: the start command, the resume command and the prompt arguments of each
 * agent, the editor command and the external terminal command. An agent that one side lacks
 * counts as a change of each command that the other side sets. The agents of `before` come
 * first, then the agents that `after` adds, then the editor and the external terminal.
 */
export function changedCommands(before: Config, after: Config): CommandChange[] {
  const old = new Map([...commands(before), ...globalCommands(before)]);
  const next = new Map([...commands(after), ...globalCommands(after)]);
  const labels = new Set([
    ...commands(before).map(([label]) => label),
    ...commands(after).map(([label]) => label),
    ...globalCommands(after).map(([label]) => label),
  ]);
  const changes: CommandChange[] = [];
  for (const label of labels) {
    const was = old.get(label) ?? null;
    const now = next.get(label) ?? null;
    if (was !== now) changes.push({ label, before: was, after: now });
  }
  return changes;
}

/** The text of the confirmation dialog: each change with its old and its new command. */
export function describeChanges(changes: CommandChange[]): string {
  return changes
    .map(
      ({ label, before, after }) =>
        `${label}\nOld: ${before ?? '(none)'}\nNew: ${after ?? '(none)'}`,
    )
    .join('\n\n');
}

/**
 * Saves a configuration that the renderer sent. A value that the configuration schema refuses
 * is not saved, and the result gives the schema's message and the dotted path of the field,
 * such as `terminal.fontSize`. When a command setting changed (see changedCommands), it saves
 * only after `confirm` resolves true. The result holds the configuration that is in force
 * afterwards, or null when the daemon did not give it. It never rejects: a failed read or
 * write comes back as an error.
 */
export async function saveConfig(
  daemon: ConfigStore,
  next: unknown,
  confirm: (changes: CommandChange[]) => Promise<boolean>,
): Promise<SaveConfigResult> {
  let current: Config;
  try {
    current = await daemon.getConfig();
  } catch (error) {
    return { saved: false, config: null, error: (error as Error).message };
  }
  const parsed = configSchema.safeParse(next);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      saved: false,
      config: current,
      error: issue?.message ?? parsed.error.message,
      ...(issue && issue.path.length > 0 ? { field: issue.path.join('.') } : {}),
    };
  }
  const changes = changedCommands(current, parsed.data);
  if (changes.length > 0 && !(await confirm(changes))) return { saved: false, config: current };
  try {
    return { saved: true, config: await daemon.setConfig(parsed.data) };
  } catch (error) {
    return { saved: false, config: current, error: (error as Error).message };
  }
}
