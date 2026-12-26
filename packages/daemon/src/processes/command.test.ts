import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAlive } from '../../test/helpers.ts';
import { commandFor, run } from './command.ts';

const newFolder = () => mkdtempSync(join(tmpdir(), 'sessionhub-command-'));

afterEach(() => void vi.restoreAllMocks());

describe('commandFor', () => {
  it('changes nothing on Linux and macOS', () => {
    const command = { command: 'code', args: ['a b', '%PATH%'], options: {} };
    expect(commandFor('code', ['a b', '%PATH%'], { platform: 'linux' })).toEqual(command);
  });

  it('names a program that is not on PATH in a way that no folder can hold', () => {
    expect(commandFor('gh', [], { env: { PATH: newFolder() }, platform: 'win32' }).command).toBe(
      'gh <not found>',
    );
  });

  it('keeps a quoted semicolon in the Windows program directory', () => {
    const dir = join(newFolder(), 'tools; special');
    mkdirSync(dir);
    const file = join(dir, 'agy.exe');
    writeFileSync(file, '');
    const env = { path: '"' + dir + '";' + newFolder() };
    expect(commandFor('agy', [], { env, platform: 'win32' }).command).toBe(file);
  });

  it('finds a program that a later install put earlier on PATH', () => {
    const [first, second] = [newFolder(), newFolder()];
    const find = () =>
      commandFor('tool', [], { env: { PATH: `${first};${second}` }, platform: 'win32' }).command;
    writeFileSync(join(second, 'tool.exe'), '');
    expect(find()).toBe(join(second, 'tool.exe'));
    writeFileSync(join(first, 'tool.exe'), '');
    const later = Date.now() + 61_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    expect(find()).toBe(join(first, 'tool.exe'));
  });
});

describe.runIf(process.platform === 'win32')('commandFor on Windows', () => {
  const withProgram = (name: string) => {
    const dir = newFolder();
    writeFileSync(join(dir, name), '');
    return dir;
  };

  it('takes a relative path from the folder that the program starts in', () => {
    const cwd = withProgram('editor.exe');
    expect(commandFor('./editor', [], { cwd }).command).toBe(join(cwd, 'editor.exe'));
  });

  it('takes the PATH that Node.js gives the program when the environment has two', () => {
    const [old, own] = [withProgram('tool.exe'), withProgram('tool.exe')];
    expect(commandFor('tool', [], { env: { Path: old, PATH: own } }).command).toBe(
      join(own, 'tool.exe'),
    );
  });
});

describe('run', () => {
  it('gives the output of a program, also when it fails', async () => {
    const script = (code: number) => [
      '-e',
      `console.log('out'); console.error('err'); process.exitCode = ${code}`,
    ];
    expect(await run(process.execPath, script(0))).toEqual({ stdout: 'out\n', stderr: 'err\n' });
    await expect(run(process.execPath, script(3))).rejects.toMatchObject({
      code: 3,
      stdout: 'out\n',
      stderr: 'err\n',
    });
  });

  it('fails at the timeout when the program ended and a helper still holds the output', async () => {
    const script = `const helper = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'inherit', detached: true }); helper.unref(); console.log(helper.pid); process.exit(0);`;
    const result = run(process.execPath, ['-e', script], { timeout: 1500 });
    const error = (await result.catch((reason: unknown) => reason)) as { stdout: string };
    expect(error).toMatchObject({ killed: true, message: expect.stringContaining('timed out') });
    if (process.platform === 'win32')
      await expect.poll(() => isAlive(Number(error.stdout)), { timeout: 3000 }).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'sends the given signal to a program that writes more than the limit',
    async () => {
      const script = `process.on('SIGTERM', () => {}); console.log('x'.repeat(5000)); setTimeout(() => {}, 3000);`;
      const options = { maxBuffer: 1000, killSignal: 'SIGKILL' } as const;
      const start = performance.now();
      await expect(run(process.execPath, ['-e', script], options)).rejects.toThrow('maxBuffer');
      // With SIGTERM, it goes on until its timer ends.
      expect(performance.now() - start).toBeLessThan(2500);
    },
  );

  it('fails with ENOENT for a program that is not installed', async () => {
    await expect(run('sessionhub-no-such-program', [])).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe.runIf(process.platform === 'win32')('run on Windows', () => {
  /** A folder on PATH with `tool.cmd`, which prints its arguments as JSON, as npm installs it. */
  function withTool() {
    const dir = join(newFolder(), 'with space & more');
    mkdirSync(dir);
    writeFileSync(join(dir, 'tool.js'), 'console.log(JSON.stringify(process.argv.slice(2)))');
    writeFileSync(
      join(dir, 'tool.cmd'),
      `@echo off\r\n"${process.execPath}" "%~dp0tool.js" %*\r\n`,
    );
    return { env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` }, dir };
  }

  it('gives a batch file each argument as it is', async () => {
    const { env } = withTool();
    const args = [
      'a b',
      '',
      'say "hi"',
      '%PATH%',
      '!PATH!',
      'a&calc',
      '^',
      'C:\\dir\\',
      '(x)|<y>',
      'Þór!',
    ];
    expect(JSON.parse((await run('tool', args, { env })).stdout)).toEqual(args);
  });

  it('gives its arguments to a batch file that reads them itself', async () => {
    const { env, dir } = withTool();
    writeFileSync(join(dir, 'tool.cmd'), '@echo [%~1] [%~2] [%~3]\r\n');
    const { stdout } = await run('tool', ['a b', 'c', '%PATH%'], { env });
    expect(stdout.trim()).toBe('[a b] [c] [%PATH%]');
    expect(() => commandFor('tool', ['" & calc'], { env })).toThrow('quote');
  });

  it('lets a batch file run no program of the current folder', () => {
    const { env, dir } = withTool();
    writeFileSync(join(dir, 'tool.cmd'), '@node "%~dp0tool.js" %*\r\n');
    const cwd = newFolder();
    copyFileSync(join(process.env.SystemRoot!, 'System32', 'whoami.exe'), join(cwd, 'node.exe'));
    const { command, args, options } = commandFor('tool', ['a b'], { env, cwd });
    const out = execFileSync(command, args, { ...options, env, cwd, encoding: 'utf8' });
    expect(JSON.parse(out)).toEqual(['a b']);
  });

  it('refuses an argument of two lines for a batch file', async () => {
    const { env } = withTool();
    await expect(run('tool', ['a\nb'], { env })).rejects.toThrow('two lines');
  });

  it('ends the program that a batch file runs when the time is over', async () => {
    const dir = newFolder();
    const file = join(dir, 'pid');
    writeFileSync(
      join(dir, 'stuck.js'),
      `require('node:fs').writeFileSync(${JSON.stringify(file)}, String(process.pid)); setInterval(() => {}, 1000);`,
    );
    writeFileSync(join(dir, 'stuck.cmd'), `@"${process.execPath}" "%~dp0stuck.js"\r\n`);
    const env = { ...process.env, PATH: dir };
    await expect(run('stuck', [], { env, timeout: 3000 })).rejects.toMatchObject({ killed: true });
    const pid = Number(readFileSync(file, 'utf8'));
    await expect.poll(() => isAlive(pid), { timeout: 4000 }).toBe(false);
  });

  it('does not run a program of the current folder', async () => {
    const folder = newFolder();
    copyFileSync(
      join(process.env.SystemRoot!, 'System32', 'whoami.exe'),
      join(folder, 'sessionhub-planted.exe'),
    );
    const cwd = process.cwd();
    process.chdir(folder);
    try {
      await expect(run('sessionhub-planted', [])).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      process.chdir(cwd);
    }
  });
});
