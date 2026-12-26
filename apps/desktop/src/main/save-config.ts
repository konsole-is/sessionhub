import { configSchema, type Config } from '@sessionhub/protocol';
import { applyConfigChanges } from '@sessionhub/protocol/node';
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
  /** Saves what differs from `base`, and rejects when one of these settings changed since. */
  setConfig(config: Config, base: Config): Promise<Config>;
}

function commands(config: Config): Array<[string, string | null]> {
  return Object.entries(config.agents).flatMap(([name, agent]): Array<[string, string | null]> => [
    [`${name} start command`, agent.command],
    [`${name} resume command`, agent.resume],
    [`${name} prompt arguments`, agent.prompt ?? null],
    [`${name} model arguments`, agent.model ?? null],
  ]);
}

const globalCommands = (config: Config): Array<[string, string | null]> => [
  ['Editor command', config.editor],
  ['External terminal command', config.externalTerminal],
];

/**
 * The settings that sessionhub runs as programs and that differ between the two
 * configurations: the start command, the resume command, the prompt arguments and the model
 * arguments of each agent, the editor command and the external terminal command. An agent that one side lacks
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

/**
 * Saves the settings of `next` that differ from `base`, the configuration that the renderer read.
 * A setting that changed since then is not saved. A value that the configuration schema refuses
 * is not saved, and the error is the schema's message for the first refused value. When a
 * command setting changed (see changedCommands), it saves only after `confirm` resolves true.
 * The result holds the configuration that is in force afterwards, or null when the daemon did
 * not give it. It never rejects: a failed read or write comes back as an error.
 */
export async function saveConfig(
  daemon: ConfigStore,
  next: unknown,
  base: unknown,
  confirm: (changes: CommandChange[]) => Promise<boolean>,
): Promise<SaveConfigResult> {
  // As the daemon sent it: an older one leaves out the settings that it does not know.
  let sent: Config;
  try {
    sent = await daemon.getConfig();
  } catch (error) {
    return { saved: false, config: null, error: (error as Error).message };
  }
  const parsed = configSchema.safeParse(next);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? parsed.error.message;
    return { saved: false, config: sent, error: message };
  }
  try {
    const current = configSchema.parse(sent);
    const config = applyConfigChanges(configSchema.parse(base), parsed.data, current);
    const changes = changedCommands(current, config);
    if (changes.length > 0 && !(await confirm(changes))) return { saved: false, config: sent };
    return { saved: true, config: await daemon.setConfig(config, current) };
  } catch (error) {
    const newest = await daemon.getConfig().catch(() => sent);
    return { saved: false, config: newest, error: (error as Error).message };
  }
}
