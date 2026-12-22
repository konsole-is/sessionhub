import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { shellQuote } from '@sessionhub/protocol/node';
import { makePrivateDir } from '../private-dir.ts';

export interface ShellStateFiles {
  /** The start file of the bash of one terminal. */
  rcFile: string;
  /** The file where that bash writes whether it runs a command. */
  stateFile: string;
}

const inBash = (path: string) => shellQuote(path.replaceAll('\\', '/'));

const releaseAfterPrompt = (folder: string) => `__sessionhub_release() {
  builtin cd -- ${inBash(folder)} || exit 1
  PROMPT_COMMAND[-1]=__sessionhub_idle
  __sessionhub_idle
}
PROMPT_COMMAND+=(__sessionhub_release)`;

/**
 * The start file of a bash that reports its state. Windows does not tell which program of a
 * terminal runs in the foreground, so bash does: PS0 expands before each command, and
 * PROMPT_COMMAND runs before each prompt. The owner's own start files run first, as in a
 * window of Git Bash, and sessionhub does not change them.
 */
const rcText = (
  stateFile: string,
  checkout?: string,
) => `# sessionhub writes this file for each terminal.
${checkout ? `builtin cd -- ${inBash(checkout)} || exit 1` : ''}
CHERE_INVOKING=1
[ -f /etc/profile ] && . /etc/profile
if [ -f ~/.bash_profile ]; then . ~/.bash_profile
elif [ -f ~/.bash_login ]; then . ~/.bash_login
elif [ -f ~/.profile ]; then . ~/.profile
elif [ -f ~/.bashrc ]; then . ~/.bashrc
fi
unset CHERE_INVOKING
__sessionhub_state=${inBash(stateFile)}
__sessionhub_idle() { local status=$?; printf idle >| "$__sessionhub_state"; return $status; }
PS0='$(printf busy >| "$__sessionhub_state")'"\${PS0-}"
${checkout ? releaseAfterPrompt(dirname(stateFile)) : 'PROMPT_COMMAND="__sessionhub_idle${PROMPT_COMMAND:+; $PROMPT_COMMAND}"'}
`;

/** Bash enters the optional checkout before profiles and leaves it after the first prompt hooks. */
export function shellStateFiles(
  dir: string,
  terminalId: string,
  checkout?: string,
): ShellStateFiles {
  makePrivateDir(dir);
  const files = {
    rcFile: join(dir, `${terminalId}.bashrc`),
    stateFile: join(dir, `${terminalId}.state`),
  };
  rmSync(files.stateFile, { force: true });
  writeFileSync(files.rcFile, rcText(files.stateFile, checkout), {
    mode: 0o600,
  });
  return files;
}

/** Removes the files of a terminal that ended. */
export function removeShellState(stateFile: string): void {
  for (const file of [stateFile, stateFile.replace(/\.state$/, '.bashrc')])
    rmSync(file, { force: true });
}

/**
 * Whether the bash that writes `stateFile` runs a command in the foreground, or null before
 * its first prompt and when the file cannot be read.
 */
export function readShellState(stateFile: string): 'busy' | 'idle' | null {
  // Bash empties the file and then writes it, so a read between the two finds no word.
  for (let tries = 0; tries < 20; tries++) {
    let text: string;
    try {
      text = readFileSync(stateFile, 'utf8');
    } catch {
      return null;
    }
    if (text === 'mcp') return 'busy';
    if (text === 'busy' || text === 'idle') return text;
  }
  return null;
}

/**
 * The variable that makes Git Bash give the prompt to the agent as it is. Without it, Git
 * Bash takes a prompt such as `/review` for a path, and changes it to
 * `C:/Program Files/Git/review`. It names only the start of the prompt, because the agent
 * inherits the variable, and the other conversions must stay on for its commands.
 */
export function excludePrompt(env: Record<string, string>, prompt: string): Record<string, string> {
  const start = prompt.split(/[\s;]/, 1)[0];
  if (!start) return {};
  const own = env.MSYS2_ARG_CONV_EXCL;
  return { MSYS2_ARG_CONV_EXCL: own ? `${own};${start}` : start };
}
