import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { slashed, windowsLacks } from '../../../../test/platform.ts';
import { withFirstOnPath, writeProgram } from '../../test/fake-program.ts';
import { PROJECT_SKILL_MARKDOWN } from '../agents/project-skill.ts';
import { REVIEW_SKILL_MARKDOWN } from '../agents/review-skill.ts';
import {
  HOOK_EVENTS,
  hookCommandLine,
  install,
  installStatus,
  sessionhubMcpServer,
  skillFile,
  uninstall,
  withHooks,
  withoutHooks,
} from './claude-install.ts';

const cli = (command: string, ...args: string[]) => ({ command, args });
const bare = cli('sessionhub');
/** The command of a packaged app on Windows, in a folder with a space. */
const onWindows = {
  ...cli('C:\\My Apps\\sessionhub\\sessionhub.exe', 'C:\\My Apps\\sessionhub\\cli.js'),
  env: { ELECTRON_RUN_AS_NODE: '1' },
};

/** Puts a fake `claude` first on PATH for the duration of `work`. */
async function withFakeClaude<T>(script: string, work: () => Promise<T>): Promise<T> {
  const bin = mkdtempSync(join(tmpdir(), 'sessionhub-bin-'));
  writeProgram(bin, 'claude', script);
  return withFirstOnPath(bin, work);
}

describe('withHooks', () => {
  it('adds a sessionhub hook for every event and keeps the hooks of other tools', () => {
    const settings = {
      model: 'opus',
      hooks: { Stop: [{ hooks: [{ type: 'command' as const, command: 'notify-send done' }] }] },
    };
    const result = withHooks(settings, bare);
    expect(result.model).toBe('opus');
    expect(Object.keys(result.hooks!).sort()).toEqual([...HOOK_EVENTS].sort());
    expect(
      result.hooks!.Stop!.flatMap((matcher) => matcher.hooks.map((hook) => hook.command)),
    ).toEqual(['notify-send done', 'sessionhub hook claude Stop']);
  });

  it('changes nothing when it runs twice', () => {
    const once = withHooks({}, cli('/usr/bin/node', '/opt/sessionhub.js'));
    expect(withHooks(once, cli('/usr/bin/node', '/opt/sessionhub.js'))).toEqual(once);
  });

  it('quotes a path with a space, so that the shell runs it as one word', () => {
    const app = cli('/Applications/My Apps/sessionhub.app/Contents/Resources/bin/sessionhub');
    const command = withHooks({}, app).hooks!.Stop![0]!.hooks[0]!.command;
    expect(command).toBe(
      "'/Applications/My Apps/sessionhub.app/Contents/Resources/bin/sessionhub' hook claude Stop",
    );
    expect(withHooks(withHooks({}, app), bare).hooks!.Stop).toEqual([
      { hooks: [{ type: 'command', command: 'sessionhub hook claude Stop', timeout: 5 }] },
    ]);
  });

  it('sets the variables of the command before it, and finds its own hook again', () => {
    const once = withHooks({}, onWindows);
    expect(once.hooks!.Stop![0]!.hooks[0]!.command).toBe(
      "ELECTRON_RUN_AS_NODE=1 'C:\\My Apps\\sessionhub\\sessionhub.exe' " +
        "'C:\\My Apps\\sessionhub\\cli.js' hook claude Stop",
    );
    expect(withHooks(once, onWindows)).toEqual(once);
    expect(withoutHooks(once)).toEqual({});
  });

  it('writes a hook line that the shell runs from a folder with a space', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub my apps-'));
    const script = join(dir, 'sessionhub.js');
    writeFileSync(script, 'console.log(process.env.SESSIONHUB_TEST, ...process.argv.slice(2));\n');
    const command = { ...cli(process.execPath, script), env: { SESSIONHUB_TEST: 'a b' } };
    expect(execFileSync('sh', ['-c', hookCommandLine(command, 'Stop')], { encoding: 'utf8' })).toBe(
      'a b hook claude Stop\n',
    );
  });

  it('replaces and removes the hooks of an app in a folder with a space on Windows', () => {
    const folder = 'C:\\My Apps\\sessionhub preview';
    const app = {
      ...cli(`${folder}\\sessionhub.exe`, `${folder}\\resources\\app\\out\\main\\cli.js`),
      env: { ELECTRON_RUN_AS_NODE: '1' },
    };
    const once = withHooks({}, app);
    expect(withHooks(once, app)).toEqual(once);
    expect(withHooks(once, bare)).toEqual(withHooks({}, bare));
    expect(withoutHooks(once)).toEqual(withoutHooks({}));
  });

  it('keeps a matcher that has no hooks array', () => {
    const settings = { hooks: { Stop: [{ matcher: 'x' }] } } as never;
    expect(withHooks(settings, bare).hooks!.Stop![0]).toEqual({ matcher: 'x' });
  });
});

describe('installStatus', () => {
  it('reports hooks as installed only when every event has one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(withHooks({}, bare)));
    expect(installStatus(dir, bare)).toEqual({
      configDir: dir,
      managed: true,
      hooks: true,
      mcp: false,
      skills: false,
    });

    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ hooks: {} }));
    expect(installStatus(dir, bare).hooks).toBe(false);
  });

  it('keeps a single hook or skill directory removable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const settings = join(dir, 'settings.json');
    const partial = { managed: true, hooks: false, skills: false, mcp: false };
    writeFileSync(settings, JSON.stringify({ hooks: { Stop: withHooks({}, bare).hooks?.Stop } }));
    expect(installStatus(dir, bare)).toMatchObject(partial);
    writeFileSync(settings, '{}');
    mkdirSync(dirname(skillFile(dir)), { recursive: true });
    expect(installStatus(dir, bare)).toMatchObject(partial);
  });

  it('reports a skill of another version as missing until an install replaces it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const app = cli('node', '/cli.js');
    writeFileSync(
      join(dir, '.claude.json'),
      JSON.stringify({ mcpServers: { sessionhub: { command: 'node', args: ['/cli.js', 'mcp'] } } }),
    );
    expect((await install(dir, app)).skills).toBe(true);
    writeFileSync(skillFile(dir), 'the text of an older version');
    expect(installStatus(dir, app).skills).toBe(false);
    expect((await install(dir, app)).skills).toBe(true);
  });

  it('reports a skill that cannot be read as missing, without an error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    mkdirSync(skillFile(dir), { recursive: true });
    expect(installStatus(dir, bare)).toMatchObject({ managed: true, skills: false });
  });

  it('reports hooks as missing, without an error, when a matcher has no hooks array', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ hooks: { Stop: [{ matcher: '' }] } }),
    );
    expect(installStatus(dir, bare).hooks).toBe(false);
  });

  it('reports hooks that run another copy of the CLI as missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify(withHooks({}, cli('/usr/bin/node', '/old/checkout/bin/sessionhub.js'))),
    );
    expect(installStatus(dir, cli('/opt/sessionhub/resources/bin/sessionhub')).hooks).toBe(false);
  });

  it('reads the MCP registration from .claude.json in the configuration folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    writeFileSync(
      join(dir, '.claude.json'),
      JSON.stringify({ mcpServers: { sessionhub: { command: 'node', args: ['/cli.js', 'mcp'] } } }),
    );
    expect(installStatus(dir, cli('node', '/cli.js')).mcp).toBe(true);
    expect(installStatus(dir, cli('node /cli.js')).mcp).toBe(false);
    expect(installStatus(dir, cli('/opt/sessionhub/resources/bin/sessionhub')).mcp).toBe(false);
  });
});

describe('install', () => {
  it('writes the hooks and the skill, and registers the MCP server with claude', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const calls = join(dir, 'calls.log');
    const status = await withFakeClaude(`echo "$CLAUDE_CONFIG_DIR $*" >> '${slashed(calls)}'`, () =>
      install(dir, cli('/opt/sessionhub/bin/sessionhub')),
    );
    expect(status.hooks).toBe(true);
    expect(status.skills).toBe(true);
    expect(readFileSync(skillFile(dir), 'utf8')).toMatch(/^---\nname: sessionhub\n/);
    expect(readFileSync(join(dir, 'skills', 'sessionhub-project', 'SKILL.md'), 'utf8')).toBe(
      PROJECT_SKILL_MARKDOWN,
    );
    expect(readFileSync(join(dir, 'skills', 'sessionhub-review', 'SKILL.md'), 'utf8')).toBe(
      REVIEW_SKILL_MARKDOWN,
    );
    expect(readFileSync(calls, 'utf8')).toContain(
      `${dir} mcp add --scope user sessionhub -- /opt/sessionhub/bin/sessionhub mcp`,
    );
  });

  it('registers the variables of the command with claude, and reports them when they miss', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const calls = join(dir, 'args.log');
    await withFakeClaude(`for arg in "$@"; do echo "$arg" >> '${slashed(calls)}'; done`, () =>
      install(dir, onWindows),
    );
    expect(readFileSync(calls, 'utf8')).toContain(
      ['sessionhub', '--env', 'ELECTRON_RUN_AS_NODE=1', '--', onWindows.command].join('\n'),
    );

    const register = (server: object) =>
      writeFileSync(
        join(dir, '.claude.json'),
        JSON.stringify({ mcpServers: { sessionhub: server } }),
      );
    register(sessionhubMcpServer(onWindows));
    expect(installStatus(dir, onWindows).mcp).toBe(true);
    register({ ...sessionhubMcpServer(onWindows), env: {} });
    expect(installStatus(dir, onWindows).mcp).toBe(false);
  });

  it('passes a CLI path with a space to claude as one argument', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const calls = join(dir, 'args.log');
    await withFakeClaude(`for arg in "$@"; do echo "$arg" >> '${slashed(calls)}'; done`, () =>
      install(dir, cli('/opt/my apps/node', '/opt/my apps/sessionhub.js')),
    );
    expect(readFileSync(calls, 'utf8').split('\n')).toEqual(
      expect.arrayContaining(['--', '/opt/my apps/node', '/opt/my apps/sessionhub.js', 'mcp']),
    );
  });

  it('fails and leaves settings.json byte for byte as it was when it is not valid JSON', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const invalid = '{\n  "model": "opus",\n}\n';
    writeFileSync(join(dir, 'settings.json'), invalid);
    await expect(withFakeClaude('exit 0', () => install(dir, bare))).rejects.toMatchObject({
      code: 'invalid_settings',
    });
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe(invalid);
  });

  it.skipIf(windowsLacks('file modes'))(
    'keeps the permissions of settings.json, whatever the umask',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
      writeFileSync(join(dir, 'settings.json'), '{}');
      chmodSync(join(dir, 'settings.json'), 0o664);
      const umask = process.umask(0o077);
      try {
        await withFakeClaude('exit 0', () => install(dir, bare));
      } finally {
        process.umask(umask);
      }
      expect(statSync(join(dir, 'settings.json')).mode & 0o777).toBe(0o664);
    },
  );

  it('writes the file that a symlinked settings.json names, and keeps the link', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const target = join(mkdtempSync(join(tmpdir(), 'sessionhub-dotfiles-')), 'settings.json');
    writeFileSync(target, JSON.stringify({ model: 'opus' }));
    symlinkSync(target, join(dir, 'settings.json'));
    await withFakeClaude('exit 0', () => install(dir, bare));
    expect(lstatSync(join(dir, 'settings.json')).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(target, 'utf8'))).toMatchObject({
      model: 'opus',
      hooks: { Stop: [{ hooks: [{ command: hookCommandLine(bare, 'Stop') }] }] },
    });
  });

  it('puts the previous MCP registration back when claude mcp add fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const calls = join(dir, 'calls.log');
    const previous = { command: 'node', args: ['/old/cli.js', 'mcp'] };
    writeFileSync(
      join(dir, '.claude.json'),
      JSON.stringify({ mcpServers: { sessionhub: previous } }),
    );
    const script = `echo "$*" >> '${slashed(calls)}'; [ "$2" = add ] && exit 1; exit 0`;
    await expect(withFakeClaude(script, () => install(dir, bare))).rejects.toMatchObject({
      code: 'install_failed',
    });
    expect(readFileSync(calls, 'utf8')).toContain(
      `mcp add-json --scope user sessionhub ${JSON.stringify(previous)}`,
    );
  });

  it('does not run claude when the MCP server is registered already', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const calls = join(dir, 'calls.log');
    writeFileSync(
      join(dir, '.claude.json'),
      JSON.stringify({ mcpServers: { sessionhub: { command: 'sessionhub', args: ['mcp'] } } }),
    );
    const status = await withFakeClaude(`echo "$*" >> '${slashed(calls)}'`, () =>
      install(dir, bare),
    );
    expect(status.mcp).toBe(true);
    expect(() => readFileSync(calls, 'utf8')).toThrow();
  });
});

describe('withoutHooks', () => {
  it('removes the sessionhub hooks of any CLI path and keeps the hooks of other tools', () => {
    const other = { hooks: [{ type: 'command' as const, command: 'notify-send done' }] };
    const installed = withHooks(
      { model: 'opus', hooks: { Stop: [other] } },
      cli('/opt/x/sessionhub'),
    );
    expect(withoutHooks(installed)).toEqual({ model: 'opus', hooks: { Stop: [other] } });
    expect(withoutHooks(withHooks({ model: 'opus' }, bare))).toEqual({ model: 'opus' });
  });
});

describe('uninstall', () => {
  it('removes the hooks, the skill and the MCP server, and keeps the file mode', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const calls = join(dir, 'calls.log');
    writeFileSync(
      join(dir, '.claude.json'),
      JSON.stringify({ mcpServers: { sessionhub: { command: 'sessionhub', args: ['mcp'] } } }),
    );
    await withFakeClaude('exit 0', () => install(dir, bare));
    chmodSync(join(dir, 'settings.json'), 0o664);
    expect(existsSync(skillFile(dir))).toBe(true);

    expect(await withFakeClaude(`echo "$*" >> '${slashed(calls)}'`, () => uninstall(dir))).toEqual({
      configDir: dir,
      found: true,
      hooks: true,
      skill: true,
      mcp: true,
      mcpLeftIn: null,
      mcpError: null,
    });
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))).toEqual({});
    if (!windowsLacks('file modes'))
      expect(statSync(join(dir, 'settings.json')).mode & 0o777).toBe(0o664);
    expect(existsSync(join(dir, 'skills', 'sessionhub'))).toBe(false);
    expect(existsSync(join(dir, 'skills', 'sessionhub-project'))).toBe(false);
    expect(existsSync(join(dir, 'skills', 'sessionhub-review'))).toBe(false);
    expect(readFileSync(calls, 'utf8')).toBe('mcp remove --scope user sessionhub\n');
  });

  it('does not run claude when no MCP server is registered, and reports a failed remove', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const calls = join(dir, 'calls.log');
    await withFakeClaude(`echo "$*" >> '${slashed(calls)}'`, () => uninstall(dir));
    expect(existsSync(calls)).toBe(false);

    writeFileSync(
      join(dir, '.claude.json'),
      JSON.stringify({ mcpServers: { sessionhub: { command: 'sessionhub', args: ['mcp'] } } }),
    );
    expect(await withFakeClaude('echo refused >&2; exit 1', () => uninstall(dir))).toMatchObject({
      mcp: false,
      mcpLeftIn: join(dir, '.claude.json'),
      mcpError: expect.stringContaining('refused'),
    });
  });

  it('leaves a settings.json whose hooks come first and are all foreign as it is', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const settings =
      JSON.stringify(
        {
          hooks: { Stop: [{ hooks: [{ type: 'command', command: 'notify-send done' }] }] },
          model: 'opus',
        },
        null,
        2,
      ) + '\n';
    writeFileSync(join(dir, 'settings.json'), settings);
    expect(await uninstall(dir)).toMatchObject({ hooks: false });
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe(settings);
  });

  it('keeps the place of the hooks key when it removes sessionhub hooks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const other = { type: 'command', command: 'notify-send done' };
    const ours = { type: 'command', command: 'sessionhub hook claude Stop' };
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ hooks: { Stop: [{ hooks: [other, ours] }] }, model: 'opus' }),
    );
    expect(await uninstall(dir)).toMatchObject({ hooks: true });
    expect(Object.keys(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')))).toEqual([
      'hooks',
      'model',
    ]);
  });

  it('reports nothing removed, and leaves a settings.json without sessionhub hooks as it is', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    const settings = '{\n    "model": "opus"\n}\n';
    writeFileSync(join(dir, 'settings.json'), settings);
    expect(await uninstall(dir)).toMatchObject({
      found: true,
      hooks: false,
      skill: false,
      mcp: false,
    });
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe(settings);
    expect(await uninstall(join(dir, 'gone'))).toMatchObject({ found: false, hooks: false });
  });

  it('removes the rest and names the file of the MCP server when claude is not found', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(withHooks({}, bare)));
    writeFileSync(
      join(dir, '.claude.json'),
      JSON.stringify({ mcpServers: { sessionhub: { command: 'sessionhub', args: ['mcp'] } } }),
    );
    const path = process.env.PATH;
    process.env.PATH = mkdtempSync(join(tmpdir(), 'sessionhub-empty-bin-'));
    try {
      expect(await uninstall(dir)).toMatchObject({
        hooks: true,
        mcp: false,
        mcpLeftIn: join(dir, '.claude.json'),
      });
    } finally {
      process.env.PATH = path;
    }
  });

  it('asks to correct an invalid settings.json without naming the install', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-claude-'));
    writeFileSync(join(dir, 'settings.json'), '{ bad');
    await expect(uninstall(dir)).rejects.toThrow(/Correct it, then try again\.$/);
  });
});
