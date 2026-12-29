import { homedir } from 'node:os';
import { shellQuote, type CliCommand } from '@sessionhub/protocol/node';

export function geminiHome(env: NodeJS.ProcessEnv, platform = process.platform) {
  return (platform === 'win32' && env.USERPROFILE) || env.HOME || homedir();
}

export function geminiCommand(cli: CliCommand, platform: NodeJS.Platform) {
  const env = Object.entries(cli.env ?? {});
  for (const [name] of env) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
      throw new Error('Invalid CLI environment variable name.');
  }
  const argv = [cli.command, ...cli.args];
  if (platform === 'win32') {
    for (const value of [...argv, ...Object.values(cli.env ?? {})]) {
      if (/["%!\r\n\0]/.test(value))
        throw new Error(
          'cmd.exe cannot safely quote this CLI path, argument or environment value.',
        );
    }
    const assignments = env.map(([name, value]) => 'set "' + name + '=' + value + '"');
    const command = argv.map((arg) => '"' + arg.replace(/(\\+)$/, '$1$1') + '"').join(' ');
    return ['set "NoDefaultCurrentDirectoryInExePath=1"', ...assignments, command].join(' && ');
  }
  return [
    ...env.map(([name, value]) => name + '=' + shellQuote(value)),
    ...argv.map(shellQuote),
  ].join(' ');
}
