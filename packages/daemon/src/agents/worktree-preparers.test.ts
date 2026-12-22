import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { windowsLacks } from '../../../../test/platform.ts';
import { waitingFifo } from '../../test/helpers.ts';
import { preparerFor, type WorktreePreparer } from './worktree-preparers.ts';

let home: string;
let mainCheckout: string;
let worktree: string;

/** A path inside a quoted text of TOML or JSON. */
const inQuotes = (path: string) => path.replaceAll('\\', '\\\\');

/** Windows takes the home folder from USERPROFILE. */
function stubHome(dir: string): void {
  for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, dir);
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-trust-')));
  stubHome(home);
  for (const name of [
    'CLAUDE_CONFIG_DIR',
    'CODEX_HOME',
    'GEMINI_CLI_HOME',
    'GEMINI_CLI_TRUSTED_FOLDERS_PATH',
  ])
    vi.stubEnv(name, undefined);
  mainCheckout = join(home, 'code', 'repo');
  worktree = join(home, 'code', 'repo-1a2b3c4d');
  mkdirSync(mainCheckout, { recursive: true });
  mkdirSync(worktree, { recursive: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function preparer(agent: string): WorktreePreparer {
  const found = preparerFor(agent);
  if (!found) throw new Error(`no preparer for ${agent}`);
  return found;
}

function write(file: string, content: string, mode = 0o600): string {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, content);
  chmodSync(file, mode);
  return file;
}

const read = (file: string) => readFileSync(file, 'utf8');
const readJson = (file: string) => JSON.parse(read(file)) as Record<string, unknown>;

describe('preparerFor', () => {
  it.each(['claude', 'codex'])(
    'skips the %s trust write when the checkout changes',
    async (agent) => {
      const file =
        agent === 'claude'
          ? write(
              join(home, '.claude.json'),
              JSON.stringify({ projects: { [mainCheckout]: { hasTrustDialogAccepted: true } } }),
            )
          : write(
              join(home, '.codex/config.toml'),
              `[projects."${inQuotes(mainCheckout)}"]\ntrust_level = "trusted"\n`,
            );
      const original = read(file);
      await preparer(agent).trust(mainCheckout, worktree, null, () => false);
      expect(read(file)).toBe(original);
    },
  );

  it('rechecks the checkout after waiting for the Gemini trust lock', async () => {
    const original = JSON.stringify({ [mainCheckout]: 'TRUST_FOLDER' });
    const file = write(join(home, '.gemini/trustedFolders.json'), original);
    const lock = `${file}.lock`;
    mkdirSync(lock);
    let unchanged = true;
    const trust = preparer('gemini').trust(mainCheckout, worktree, null, () => unchanged);
    unchanged = false;
    rmdirSync(lock);
    await trust;
    expect(read(file)).toBe(original);
    expect(existsSync(lock)).toBe(false);
  });

  it('has a preparer for claude, codex and gemini only', () => {
    expect(preparerFor('claude')).not.toBeNull();
    expect(preparerFor('codex')).not.toBeNull();
    expect(preparerFor('gemini')).not.toBeNull();
    expect(preparerFor('aider')).toBeNull();
  });

  it('claude names .claude/settings.local.json in extraCopyFiles', () => {
    expect(preparer('claude').extraCopyFiles).toContain('.claude/settings.local.json');
  });

  it('codex and gemini name no extra files', () => {
    expect(preparer('codex').extraCopyFiles).toEqual([]);
    expect(preparer('gemini').extraCopyFiles).toEqual([]);
  });
});

describe('a trust record that is not a regular file', () => {
  it.skipIf(process.platform === 'win32')('is not opened when it is a FIFO', async () => {
    const { fifo, opened } = waitingFifo();
    vi.stubEnv('GEMINI_CLI_TRUSTED_FOLDERS_PATH', fifo);
    await preparer('gemini').trust(mainCheckout, worktree, null);
    expect(await opened()).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'is not opened when it is a symlink to a FIFO',
    async () => {
      const { fifo, opened } = waitingFifo();
      symlinkSync(fifo, join(home, '.claude.json'));
      await preparer('claude').trust(mainCheckout, worktree, null);
      expect(await opened()).toBe(false);
    },
  );
});

describe('claude', () => {
  const claudeJson = () => join(home, '.claude.json');
  const projects = (file: string) => readJson(file).projects as Record<string, unknown>;

  it('trusts the worktree when the main checkout is trusted', async () => {
    write(
      claudeJson(),
      JSON.stringify({
        numStartups: 3,
        projects: { [mainCheckout]: { hasTrustDialogAccepted: true, allowedTools: [] } },
      }),
    );
    await preparer('claude').trust(mainCheckout, worktree, null);
    expect(projects(claudeJson())[worktree]).toEqual({ hasTrustDialogAccepted: true });
    expect(readJson(claudeJson()).numStartups).toBe(3);
  });

  it('trusts the worktree when a folder above the main checkout is trusted', async () => {
    const elsewhere = join(home, 'worktrees', 'repo-1a2b3c4d');
    mkdirSync(elsewhere, { recursive: true });
    write(
      claudeJson(),
      JSON.stringify({ projects: { [join(home, 'code')]: { hasTrustDialogAccepted: true } } }),
    );
    await preparer('claude').trust(mainCheckout, elsewhere, null);
    expect(projects(claudeJson())[elsewhere]).toEqual({ hasTrustDialogAccepted: true });
  });

  it('leaves the file alone when a folder above the worktree is trusted', async () => {
    const content = JSON.stringify({
      projects: { [join(home, 'code')]: { hasTrustDialogAccepted: true } },
    });
    write(claudeJson(), content);
    await preparer('claude').trust(mainCheckout, worktree, null);
    expect(read(claudeJson())).toBe(content);
  });

  it('keeps the other settings of a worktree entry that exists', async () => {
    write(
      claudeJson(),
      JSON.stringify({
        projects: {
          [mainCheckout]: { hasTrustDialogAccepted: true },
          [worktree]: { hasTrustDialogAccepted: false, allowedTools: ['Bash'] },
        },
      }),
    );
    await preparer('claude').trust(mainCheckout, worktree, null);
    expect(projects(claudeJson())[worktree]).toEqual({
      hasTrustDialogAccepted: true,
      allowedTools: ['Bash'],
    });
  });

  it('leaves an untrusted main checkout alone', async () => {
    const content = JSON.stringify({
      projects: { [mainCheckout]: { hasTrustDialogAccepted: false } },
    });
    write(claudeJson(), content);
    await preparer('claude').trust(mainCheckout, worktree, null);
    expect(read(claudeJson())).toBe(content);
  });

  it('does not count a trust record of the home folder', async () => {
    const content = JSON.stringify({ projects: { [home]: { hasTrustDialogAccepted: true } } });
    write(claudeJson(), content);
    await preparer('claude').trust(mainCheckout, worktree, null);
    expect(read(claudeJson())).toBe(content);
  });

  it('does not count a record of the home folder when HOME is a symlink', async () => {
    const link = join(realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-link-'))), 'home');
    symlinkSync(home, link);
    stubHome(link);
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-outside-')));
    const content = JSON.stringify({ projects: { [home]: { hasTrustDialogAccepted: true } } });
    write(claudeJson(), content);
    await preparer('claude').trust(home, outside, null);
    expect(read(claudeJson())).toBe(content);
  });

  it('grants no trust when the home folder does not exist', async () => {
    const configDir = join(home, 'env-claude');
    vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
    stubHome(join(home, 'missing'));
    const content = JSON.stringify({
      projects: { [mainCheckout]: { hasTrustDialogAccepted: true } },
    });
    const file = write(join(configDir, '.claude.json'), content);
    await preparer('claude').trust(mainCheckout, worktree, null);
    expect(read(file)).toBe(content);
  });

  it('uses .claude.json inside the configuration folder of the session', async () => {
    const configDir = join(home, 'work-claude');
    const file = write(
      join(configDir, '.claude.json'),
      JSON.stringify({ projects: { [mainCheckout]: { hasTrustDialogAccepted: true } } }),
    );
    await preparer('claude').trust(mainCheckout, worktree, configDir);
    expect(projects(file)[worktree]).toEqual({ hasTrustDialogAccepted: true });
    expect(existsSync(claudeJson())).toBe(false);
  });

  it('uses CLAUDE_CONFIG_DIR when the session has no configuration folder', async () => {
    const configDir = join(home, 'env-claude');
    vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
    const file = write(
      join(configDir, '.claude.json'),
      JSON.stringify({ projects: { [mainCheckout]: { hasTrustDialogAccepted: true } } }),
    );
    await preparer('claude').trust(mainCheckout, worktree, null);
    expect(projects(file)[worktree]).toEqual({ hasTrustDialogAccepted: true });
  });

  it.skipIf(windowsLacks('file modes'))('keeps the mode of the file', async () => {
    write(
      claudeJson(),
      JSON.stringify({ projects: { [mainCheckout]: { hasTrustDialogAccepted: true } } }),
      0o640,
    );
    await preparer('claude').trust(mainCheckout, worktree, null);
    expect(statSync(claudeJson()).mode & 0o777).toBe(0o640);
  });

  it.runIf(process.platform === 'win32').each([
    [
      'a slash and a small drive letter',
      (path: string) => path[0]!.toLowerCase() + path.slice(1).replaceAll('\\', '/'),
      true,
    ],
    ['a backslash', (path: string) => path, false],
  ])('finds a record with %s on Windows, and writes the same slash', async (_case, form, slash) => {
    const file = write(
      claudeJson(),
      JSON.stringify({ projects: { [form(mainCheckout)]: { hasTrustDialogAccepted: true } } }),
    );
    await preparer('claude').trust(mainCheckout, worktree, null);
    const key = slash ? worktree.replaceAll('\\', '/') : worktree;
    expect(projects(file)[key]).toEqual({ hasTrustDialogAccepted: true });
  });

  it('writes through a symlinked file and keeps the link', async () => {
    const target = write(
      join(home, 'dotfiles', 'claude.json'),
      JSON.stringify({ projects: { [mainCheckout]: { hasTrustDialogAccepted: true } } }),
    );
    symlinkSync(target, claudeJson());
    await preparer('claude').trust(mainCheckout, worktree, null);
    expect(lstatSync(claudeJson()).isSymbolicLink()).toBe(true);
    expect(projects(target)[worktree]).toEqual({ hasTrustDialogAccepted: true });
  });

  it('a file that does not parse is left unchanged', async () => {
    write(claudeJson(), '{"projects": {');
    await preparer('claude').trust(mainCheckout, worktree, null);
    expect(read(claudeJson())).toBe('{"projects": {');
  });

  it('creates no file when there is none', async () => {
    await preparer('claude').trust(mainCheckout, worktree, null);
    expect(existsSync(claudeJson())).toBe(false);
  });
});

describe('codex', () => {
  const configToml = () => join(home, '.codex', 'config.toml');

  it('trusts the worktree when the main checkout is trusted', async () => {
    write(
      configToml(),
      `model = "o3"\n\n[projects."${inQuotes(mainCheckout)}"]\ntrust_level = "trusted"\n`,
    );
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(read(configToml())).toBe(
      `model = "o3"\n\n[projects."${inQuotes(mainCheckout)}"]\ntrust_level = "trusted"\n` +
        `\n[projects."${inQuotes(worktree)}"]\ntrust_level = "trusted"\n`,
    );
  });

  it('reads a literal-string key, spaces and a comment', async () => {
    write(
      configToml(),
      `[ projects . '${mainCheckout}' ] # repo\n  trust_level = 'trusted'  # yes`,
    );
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(read(configToml())).toMatch(
      new RegExp(
        `# yes\n\n\\[projects\\."${inQuotes(inQuotes(worktree))}"\\]\ntrust_level = "trusted"\n$`,
      ),
    );
  });

  it.skipIf(windowsLacks('names with these characters'))(
    'escapes a quote, a backslash and a tab in the worktree path',
    async () => {
      const odd = join(home, 'code', 'repo "a\\b"\t ü');
      mkdirSync(odd);
      write(configToml(), `[projects."${inQuotes(mainCheckout)}"]\ntrust_level = "trusted"\n`);
      await preparer('codex').trust(mainCheckout, odd, null);
      const escaped = odd
        .replaceAll('\\', '\\\\')
        .replaceAll('"', '\\"')
        .replaceAll('\t', '\\u0009');
      expect(read(configToml())).toContain(`\n[projects."${escaped}"]\ntrust_level = "trusted"\n`);
    },
  );

  it.skipIf(windowsLacks('names with these characters'))(
    'reads an escaped key of the main checkout',
    async () => {
      const odd = join(home, 'code', 'main "q"');
      mkdirSync(odd);
      write(
        configToml(),
        `[projects."${odd.replaceAll('"', '\\u0022')}"]\ntrust_level = "trusted"\n`,
      );
      await preparer('codex').trust(odd, worktree, null);
      expect(read(configToml())).toContain(`[projects."${inQuotes(worktree)}"]`);
    },
  );

  it('leaves an untrusted main checkout alone', async () => {
    const content = `[projects."${inQuotes(mainCheckout)}"]\ntrust_level = "untrusted"\n`;
    write(configToml(), content);
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(read(configToml())).toBe(content);
  });

  it('leaves the file alone when the main checkout has no table', async () => {
    const content = `[projects."/elsewhere"]\ntrust_level = "trusted"\n`;
    write(configToml(), content);
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(read(configToml())).toBe(content);
  });

  it('does not take trust_level from the next table', async () => {
    const content = `[projects."${inQuotes(mainCheckout)}"]\nnote = 1\n\n[projects."/other"]\ntrust_level = "trusted"\n`;
    write(configToml(), content);
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(read(configToml())).toBe(content);
  });

  it('leaves a worktree that has a table already alone', async () => {
    const content =
      `[projects."${inQuotes(mainCheckout)}"]\ntrust_level = "trusted"\n\n` +
      `[projects."${inQuotes(worktree)}"]\ntrust_level = "untrusted"\n`;
    write(configToml(), content);
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(read(configToml())).toBe(content);
  });

  it('a file that it cannot read safely is left unchanged', async () => {
    const content = `notes = """\n[projects."${inQuotes(mainCheckout)}"]\ntrust_level = "trusted"\n"""\n`;
    write(configToml(), content);
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(read(configToml())).toBe(content);
  });

  it('two tables for the main checkout leave the file unchanged', async () => {
    const content =
      `[projects."${inQuotes(mainCheckout)}"]\ntrust_level = "untrusted"\n\n` +
      `[projects."${inQuotes(mainCheckout)}"]\ntrust_level = "trusted"\n`;
    write(configToml(), content);
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(read(configToml())).toBe(content);
  });

  it.each([
    ['untrusted then trusted', 'trust_level = "untrusted"\ntrust_level = "trusted"'],
    ['a bare key then a quoted key', 'trust_level = "trusted"\n"trust_level" = "trusted"'],
  ])('two trust_level keys in one table (%s) leave the file unchanged', async (_, body) => {
    const content = `[projects."${inQuotes(mainCheckout)}"]\n${body}\n`;
    write(configToml(), content);
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(read(configToml())).toBe(content);
  });

  it('reads a quoted trust_level key as a bare one', async () => {
    write(configToml(), `[projects."${inQuotes(mainCheckout)}"]\n'trust_level' = "trusted"\n`);
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(read(configToml())).toContain(`[projects."${inQuotes(worktree)}"]`);
  });

  it('a key with an escape out of the Unicode range leaves the file unchanged', async () => {
    const content =
      `[projects."${inQuotes(mainCheckout)}"]\ntrust_level = "trusted"\n\n` +
      `[projects."/x\\U00110000"]\ntrust_level = "trusted"\n`;
    write(configToml(), content);
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(read(configToml())).toBe(content);
  });

  it.each([
    ['a [projects] table', (wt: string) => `[projects]\n'${wt}' = { trust_level = 'untrusted' }\n`],
    [
      'a dotted projects key',
      (wt: string) => `projects."${inQuotes(wt)}".trust_level = "untrusted"\n`,
    ],
    [
      'a quoted projects key',
      (wt: string) => `"projects" = { "${inQuotes(wt)}" = { trust_level = "untrusted" } }\n`,
    ],
    [
      'a header with a quoted projects part',
      (wt: string) => `['projects'.'${wt}']\ntrust_level = 'untrusted'\n`,
    ],
    ['a deeper projects header', (wt: string) => `[projects."${inQuotes(wt)}".extra]\nx = 1\n`],
  ])('leaves a file with %s unchanged', async (_, shape) => {
    // The other path shows that any such shape stops the edit, not only one for the worktree.
    const content = `${shape('/other')}\n[projects."${inQuotes(mainCheckout)}"]\ntrust_level = "trusted"\n`;
    write(configToml(), content);
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(read(configToml())).toBe(content);
  });

  it('uses CODEX_HOME when it is set', async () => {
    const codexHome = join(home, 'codex-home');
    vi.stubEnv('CODEX_HOME', codexHome);
    const file = write(
      join(codexHome, 'config.toml'),
      `[projects."${inQuotes(mainCheckout)}"]\ntrust_level = "trusted"\n`,
    );
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(read(file)).toContain(`[projects."${inQuotes(worktree)}"]`);
  });

  it('uses config.toml inside the configuration folder of the session', async () => {
    const configDir = join(home, 'session-codex');
    const file = write(
      join(configDir, 'config.toml'),
      `[projects."${inQuotes(mainCheckout)}"]\ntrust_level = "trusted"\n`,
    );
    await preparer('codex').trust(mainCheckout, worktree, configDir);
    expect(read(file)).toContain(`[projects."${inQuotes(worktree)}"]`);
  });

  it.skipIf(windowsLacks('file modes'))('keeps the mode of the file', async () => {
    write(configToml(), `[projects."${inQuotes(mainCheckout)}"]\ntrust_level = "trusted"\n`, 0o640);
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(statSync(configToml()).mode & 0o777).toBe(0o640);
  });

  it('creates no file when there is none', async () => {
    await preparer('codex').trust(mainCheckout, worktree, null);
    expect(existsSync(configToml())).toBe(false);
  });
});

describe('gemini', () => {
  const trustedFolders = () => join(home, '.gemini', 'trustedFolders.json');
  // Gemini writes paths in lower case on macOS and Windows.
  const key = (path: string) =>
    process.platform === 'darwin' || process.platform === 'win32' ? path.toLowerCase() : path;

  it('trusts the worktree when the main checkout is trusted', async () => {
    write(trustedFolders(), JSON.stringify({ [mainCheckout]: 'TRUST_FOLDER' }));
    await preparer('gemini').trust(mainCheckout, worktree, null);
    expect(readJson(trustedFolders())).toEqual({
      [mainCheckout]: 'TRUST_FOLDER',
      [key(worktree)]: 'TRUST_FOLDER',
    });
  });

  it('counts a TRUST_PARENT rule of a folder inside the main checkout', async () => {
    write(trustedFolders(), JSON.stringify({ [join(mainCheckout, 'docs')]: 'TRUST_PARENT' }));
    await preparer('gemini').trust(mainCheckout, worktree, null);
    expect(readJson(trustedFolders())[key(worktree)]).toBe('TRUST_FOLDER');
  });

  it('leaves an untrusted main checkout alone', async () => {
    const elsewhere = join(home, 'worktrees', 'repo-1a2b3c4d');
    mkdirSync(elsewhere, { recursive: true });
    const content = JSON.stringify({
      [join(home, 'code')]: 'TRUST_FOLDER',
      [mainCheckout]: 'DO_NOT_TRUST',
    });
    write(trustedFolders(), content);
    await preparer('gemini').trust(mainCheckout, elsewhere, null);
    expect(read(trustedFolders())).toBe(content);
  });

  it('leaves the file alone when a rule covers the worktree already', async () => {
    const content = JSON.stringify({
      [mainCheckout]: 'TRUST_FOLDER',
      [worktree]: 'DO_NOT_TRUST',
    });
    write(trustedFolders(), content);
    await preparer('gemini').trust(mainCheckout, worktree, null);
    expect(read(trustedFolders())).toBe(content);
  });

  it('a DO_NOT_TRUST rule covers a child whose name starts with two dots', async () => {
    const dotted = join(home, 'worktrees', '..repo');
    mkdirSync(dotted, { recursive: true });
    const content = JSON.stringify({
      [mainCheckout]: 'TRUST_FOLDER',
      [join(home, 'worktrees')]: 'DO_NOT_TRUST',
    });
    write(trustedFolders(), content);
    await preparer('gemini').trust(mainCheckout, dotted, null);
    expect(read(trustedFolders())).toBe(content);
  });

  it('the later of two spellings of one folder decides, as in Gemini', async () => {
    const elsewhere = join(home, 'worktrees', 'repo-1a2b3c4d');
    mkdirSync(elsewhere, { recursive: true });
    const content = JSON.stringify({
      [`${mainCheckout}/`]: 'TRUST_FOLDER',
      [mainCheckout]: 'DO_NOT_TRUST',
    });
    write(trustedFolders(), content);
    await preparer('gemini').trust(mainCheckout, elsewhere, null);
    expect(read(trustedFolders())).toBe(content);
  });

  it.each(['repo', '~/code'])(
    'a relative rule key (%s) leaves the file unchanged, also with a matching absolute key',
    async (relativeKey) => {
      const content = JSON.stringify({
        [mainCheckout]: 'TRUST_FOLDER',
        [relativeKey]: 'TRUST_FOLDER',
      });
      write(trustedFolders(), content);
      await preparer('gemini').trust(mainCheckout, worktree, null);
      expect(read(trustedFolders())).toBe(content);
    },
  );

  it('keeps the spelling of the keys that it does not add', async () => {
    const elsewhere = join(home, 'worktrees', 'repo-1a2b3c4d');
    mkdirSync(elsewhere, { recursive: true });
    write(trustedFolders(), JSON.stringify({ [`${mainCheckout}/`]: 'TRUST_FOLDER' }));
    await preparer('gemini').trust(mainCheckout, elsewhere, null);
    expect(readJson(trustedFolders())).toEqual({
      [`${mainCheckout}/`]: 'TRUST_FOLDER',
      [key(elsewhere)]: 'TRUST_FOLDER',
    });
  });

  it('leaves the file unchanged while another process holds the lock of Gemini', async () => {
    const content = JSON.stringify({ [mainCheckout]: 'TRUST_FOLDER' });
    write(trustedFolders(), content);
    mkdirSync(`${trustedFolders()}.lock`);
    await preparer('gemini').trust(mainCheckout, worktree, null);
    expect(read(trustedFolders())).toBe(content);
    expect(existsSync(`${trustedFolders()}.lock`)).toBe(true);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'rejects when it cannot create the lock folder',
    async () => {
      write(trustedFolders(), JSON.stringify({ [mainCheckout]: 'TRUST_FOLDER' }));
      chmodSync(join(home, '.gemini'), 0o555);
      try {
        await expect(preparer('gemini').trust(mainCheckout, worktree, null)).rejects.toThrow(
          /EACCES/,
        );
      } finally {
        chmodSync(join(home, '.gemini'), 0o755);
      }
    },
  );

  it('releases the lock of Gemini after it writes', async () => {
    write(trustedFolders(), JSON.stringify({ [mainCheckout]: 'TRUST_FOLDER' }));
    await preparer('gemini').trust(mainCheckout, worktree, null);
    expect(readJson(trustedFolders())[key(worktree)]).toBe('TRUST_FOLDER');
    expect(existsSync(`${trustedFolders()}.lock`)).toBe(false);
  });

  it('a file that does not parse is left unchanged', async () => {
    const content = `{\n  // mine\n  "${inQuotes(mainCheckout)}": "TRUST_FOLDER"\n}\n`;
    write(trustedFolders(), content);
    await preparer('gemini').trust(mainCheckout, worktree, null);
    expect(read(trustedFolders())).toBe(content);
  });

  it('uses GEMINI_CLI_TRUSTED_FOLDERS_PATH when it is set', async () => {
    const file = join(home, 'elsewhere', 'trusted.json');
    vi.stubEnv('GEMINI_CLI_TRUSTED_FOLDERS_PATH', file);
    write(file, JSON.stringify({ [mainCheckout]: 'TRUST_FOLDER' }));
    await preparer('gemini').trust(mainCheckout, worktree, null);
    expect(readJson(file)[key(worktree)]).toBe('TRUST_FOLDER');
  });

  it('uses GEMINI_CLI_HOME when it is set', async () => {
    const geminiHome = join(home, 'gemini-home');
    vi.stubEnv('GEMINI_CLI_HOME', geminiHome);
    const file = write(
      join(geminiHome, '.gemini', 'trustedFolders.json'),
      JSON.stringify({ [mainCheckout]: 'TRUST_FOLDER' }),
    );
    await preparer('gemini').trust(mainCheckout, worktree, null);
    expect(readJson(file)[key(worktree)]).toBe('TRUST_FOLDER');
  });

  it('uses trustedFolders.json inside the configuration folder of the session', async () => {
    const configDir = join(home, 'session-gemini');
    const file = write(
      join(configDir, 'trustedFolders.json'),
      JSON.stringify({ [mainCheckout]: 'TRUST_FOLDER' }),
    );
    await preparer('gemini').trust(mainCheckout, worktree, configDir);
    expect(readJson(file)[key(worktree)]).toBe('TRUST_FOLDER');
  });

  it.skipIf(windowsLacks('file modes'))('keeps the mode of the file', async () => {
    write(trustedFolders(), JSON.stringify({ [mainCheckout]: 'TRUST_FOLDER' }), 0o640);
    await preparer('gemini').trust(mainCheckout, worktree, null);
    expect(statSync(trustedFolders()).mode & 0o777).toBe(0o640);
  });

  it('creates no file when there is none', async () => {
    await preparer('gemini').trust(mainCheckout, worktree, null);
    expect(existsSync(trustedFolders())).toBe(false);
  });
});
