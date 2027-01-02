import { Icon } from './Icon.tsx';
import { folderName } from '@sessionhub/protocol';
import { agentMarks } from '../../shared/agent-marks.ts';

type Provider = keyof typeof agentMarks;

/** Programs that run the program that a later word names, each with its options that take a value. */
const launchers: ReadonlyMap<string, readonly string[]> = new Map([
  ['env', ['-u', '--unset', '-C', '--chdir']],
  ['exec', ['-a']],
  ['command', []],
  ['npx', ['-p', '--package']],
  ['bunx', ['-p', '--package']],
  ['pnpx', ['--package']],
  ['pnpm', ['-C', '--dir', '--filter', '--package']],
  ['yarn', ['--cwd']],
  ['dlx', ['-p', '--package']],
]);

/** The last part of a path, such as `claude` of `~/bin/claude` or of `C:\\bin\\claude.exe`. */
const baseName = (path: string) => folderName(path).replace(/\.exe$/i, '');

/** The program that a start command runs, without its folder, or an empty text for none. */
function programOf(command: string): string {
  const words = command.match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g) ?? [];
  let withValue: readonly string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!.replace(/["']/g, '');
    if (withValue.includes(word)) i++;
    else if (!/^(\w+=|-)/.test(word)) {
      const name = baseName(word);
      const options = launchers.get(name);
      if (!options) return name;
      withValue = options;
    }
  }
  return '';
}

/** The provider that a name starts with, such as `claude` or `gemini-cli`. */
function providerOf(name: string): Provider | null {
  const match = /^(claude|codex|gemini)(?![a-z])/i.exec(name);
  return match ? (match[1]!.toLowerCase() as Provider) : null;
}

/**
 * The logo of the provider behind an agent. The start command decides, so an agent with a name
 * of its own gets the logo too. Without a command that names a provider, the name of the agent
 * decides. Any other agent gets a terminal icon. Hidden from screen readers: show the name of
 * the agent beside it.
 */
export function AgentIcon({
  agent,
  command = '',
  size = 14,
}: {
  agent: string;
  command?: string;
  size?: number;
}) {
  const provider = providerOf(programOf(command)) ?? providerOf(agent);
  return (
    <span data-provider={provider ?? 'other'} style={{ display: 'inline-flex', flex: 'none' }}>
      {provider ? (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill={agentMarks[provider].color}
          fillRule={agentMarks[provider].fillRule}
          aria-hidden="true"
        >
          <path d={agentMarks[provider].path} />
        </svg>
      ) : (
        <Icon name="terminal" size={size} />
      )}
    </span>
  );
}
