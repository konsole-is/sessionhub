import { integrationConfigured, type RpcClient } from '@sessionhub/protocol';
import { availableAgents } from '@sessionhub/protocol/node';

export function interactive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY);
}

async function ask(message: string): Promise<string> {
  const { createInterface } = await import('node:readline');
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await new Promise<string>((resolve) => {
      prompt.once('close', () => resolve(''));
      prompt.once('SIGINT', () => resolve(''));
      prompt.question(message + ' ', (answer) => resolve(answer.trim().toLowerCase()));
    });
  } finally {
    prompt.close();
  }
}

export async function chooseInstall(): Promise<'claude' | 'codex' | 'both' | undefined> {
  const agents = availableAgents(process.env);
  if (!agents.length)
    throw new Error(
      'No agents detected. Run sessionhub install --agent claude or sessionhub install --agent codex to choose manually.',
    );
  if (agents.length === 1) {
    const name = agents[0] === 'codex' ? 'Codex' : 'Claude';
    const answer = await ask(
      `Detected ${name}. Install SessionHub hooks, MCP server and skills for ${name}? [y/N]`,
    );
    return answer === 'yes' || answer === 'y' ? agents[0] : undefined;
  }
  const answer = await ask(
    'Detected Claude and Codex. Install SessionHub hooks, MCP server and skills for which agents? [claude/codex/both/Cancel]',
  );
  return answer === 'claude' || answer === 'codex' || answer === 'both' ? answer : undefined;
}

export const codexReminder = 'Review SessionHub hooks in Codex with /hooks and restart Codex.\n';

export async function prepareSession(client: RpcClient, profile: string): Promise<boolean> {
  const statuses = await client.request('install.status', { profile });
  const status = statuses[0];
  // Older daemons ignore profile and return unlabelled Claude homes.
  if (statuses.length !== 1 || !status?.agent || integrationConfigured(status)) return true;
  const { agent, configDir } = status;
  const name = agent === 'codex' ? 'Codex' : 'Claude';
  if (status.problem) process.stderr.write(`${name}: ${status.problem}\n`);
  if (!configDir) {
    return (
      (await ask(
        `Cannot determine the ${name} config directory. Skip setup and open anyway? [skip/Cancel]`,
      )) === 'skip'
    );
  }
  const answer = await ask(
    `SessionHub setup for ${name} is incomplete. Install or repair hooks, MCP server and skills in ${configDir}, skip setup or cancel opening? [install/skip/Cancel]`,
  );
  if (answer !== 'install') return answer === 'skip';
  const result = await client.request('install.run', { agent, configDir }, { timeoutMs: 120_000 });
  if (!integrationConfigured(result))
    throw new Error(
      result.problem || `SessionHub setup for ${name} is still incomplete in ${configDir}.`,
    );
  if (agent === 'codex') process.stdout.write(codexReminder);
  return true;
}
