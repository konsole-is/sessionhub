import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { geminiSignInHint } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { slashed } from '../../../test/platform.ts';
import { writeProgram } from './fake-program.ts';
import {
  client,
  daemonEnv,
  home,
  paths,
  restartDaemon,
  setConfig,
  useDaemon,
} from './daemon-suite.ts';

describe('Gemini setup', () => {
  useDaemon();

  it('offers setup for native Gemini profiles and reports missing agy separately', async () => {
    await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home } });
    await setConfig({
      agents: {
        gemini: { command: 'agy --server', resume: null },
        model: { command: 'agy --server --model gemini-pro', resume: null },
        setup: { command: 'export NO_COLOR=1 && agy --server', resume: null },
        strict: { command: "bash -euo pipefail -c 'agy --server'", resume: null },
        argument: { command: 'echo "agy --server"', resume: null },
        other: { command: 'gemini', resume: null },
      },
    });
    const target = { agent: 'gemini', configDir: join(home, '.gemini', 'config') } as const;
    for (const profile of ['gemini', 'model', 'setup', 'strict']) {
      expect(await client.request('install.status', { profile })).toMatchObject([
        { ...target, available: false, hooks: false },
      ]);
    }
    expect(await client.request('install.status', { profile: 'argument' })).toEqual([]);
    expect(await client.request('install.status', { profile: 'other' })).toEqual([]);
    expect(await client.request('install.status', { agent: 'both' })).not.toContainEqual(
      expect.objectContaining({ agent: 'gemini' }),
    );
    expect(await client.request('install.run', target)).toMatchObject({
      ...target,
      hooks: true,
      mcp: true,
      skills: true,
    });
    expect(await client.request('install.status', { agent: 'gemini' })).toMatchObject([
      { ...target, hooks: true, available: false },
    ]);
    expect(await client.request('install.remove', target)).toMatchObject({
      ...target,
      managed: false,
    });
  });

  it('keeps command lookups and heredoc examples out of Gemini setup', async () => {
    await setConfig({
      agents: {
        claude: { command: "cat <<'EOF'\nagy --server\nEOF\nclaude", resume: null },
        codex: { command: 'command -v agy >/dev/null && codex', resume: null },
      },
    });
    for (const profile of ['claude', 'codex']) {
      expect(await client.request('install.status', { profile })).toMatchObject([
        { agent: profile },
      ]);
    }
  });

  it.skipIf(process.platform === 'win32')(
    'keeps Fish lookups and unused helpers out of Gemini setup',
    async () => {
      await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home, SHELL: '/bin/fish' } });
      await setConfig({
        agents: {
          codex: { command: 'command -q agy; and codex', resume: null },
          claude: { command: 'function helper; agy; end; claude', resume: null },
        },
      });
      for (const profile of ['codex', 'claude']) {
        expect(await client.request('install.status', { profile })).toMatchObject([
          { agent: profile },
        ]);
      }
    },
  );

  it('checks Gemini sign-in in the same home for profile, list and folder requests', async () => {
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const work = join(home, 'work home');
    mkdirSync(work);
    writeProgram(
      home,
      'agy',
      `[ "$*" = "login --status" ] || exit 2
      case "$${variable}" in *"work home") exit 1 ;; *) exit 0 ;; esac`,
    );
    await restartDaemon(undefined, {
      env: { ...daemonEnv(), USERPROFILE: home, PATH: home + delimiter + process.env.PATH },
    });
    await setConfig({
      agents: {
        gemini: { command: 'agy --server', resume: null },
        work: { command: `${variable}="${work}" agy --server`, resume: null },
      },
    });
    const target = { agent: 'gemini', configDir: join(work, '.gemini', 'config') } as const;
    const expected = { ...target, auth: 'signed-out' };
    const [status] = await client.request('install.status', { profile: 'work' });
    expect(status).toMatchObject(expected);
    expect(geminiSignInHint(status!)).toContain(`${variable} set to “${work}”`);
    const unknown = geminiSignInHint({ ...status!, auth: 'unknown' });
    expect(unknown).toContain('agy login --status');
    expect(unknown).toContain(`${variable} set to “${work}”`);
    expect(await client.request('install.status', { agent: 'gemini' })).toContainEqual(
      expect.objectContaining(expected),
    );
    expect(await client.request('install.status', target)).toMatchObject([expected]);
    expect(
      await client.request('install.status', { agent: 'gemini', configDir: '~/.gemini/config' }),
    ).toMatchObject([{ auth: 'signed-in' }]);
  });

  it('keeps Gemini setup away from the default home after a chained reference write', async () => {
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/bash' } });
    const command = `declare -n outer=inner inner=${variable}; outer=/work; agy --server`;
    await setConfig({ agents: { gemini: { command, resume: null } } });
    expect(await client.request('install.status', { profile: 'gemini' })).toMatchObject([
      { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
  });

  it('checks Gemini sign-in using the platform casing rules for an explicit folder', async () => {
    const windows = process.platform === 'win32';
    const work = join(home, 'other');
    mkdirSync(work);
    const variable = windows ? 'USERPROFILE' : 'HOME';
    writeProgram(home, 'agy', `case "$${variable}" in *other) exit 1 ;; *) exit 0 ;; esac`);
    await restartDaemon(undefined, {
      env: { ...daemonEnv(), USERPROFILE: home, PATH: home + delimiter + process.env.PATH },
    });
    const target = { agent: 'gemini', configDir: join(work, '.GEMINI', 'Config') } as const;
    const [status] = await client.request('install.status', target);
    expect(status?.auth).toBe(windows ? 'signed-out' : 'signed-in');
    expect(status?.loginHome).toEqual(
      windows ? { variable: 'USERPROFILE', path: work } : undefined,
    );
  });

  it.skipIf(process.platform === 'win32')(
    'checks Gemini sign-in in the profile home when only the config folder is linked',
    async () => {
      const work = join(home, 'work');
      const shared = join(home, '.gemini', 'config');
      const linked = join(work, '.gemini', 'config');
      mkdirSync(shared, { recursive: true });
      mkdirSync(join(work, '.gemini'), { recursive: true });
      symlinkSync(shared, linked);
      writeProgram(home, 'agy', 'case "$HOME" in */work) exit 1 ;; *) exit 0 ;; esac');
      await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home } });
      const profile = { command: `HOME="${work}" agy --server`, resume: null };
      await setConfig({ agents: { gemini: profile } });
      const list = () => client.request('install.status', { agent: 'gemini' });
      const login = { auth: 'signed-out', loginHome: { variable: 'HOME', path: work } };
      expect(await list()).toMatchObject([{ configDir: linked, ...login }]);
      const target = { agent: 'gemini', configDir: shared } as const;
      expect(await client.request('install.status', target)).toMatchObject([
        { ...target, ...login },
      ]);
      await setConfig({ agents: { gemini: { command: 'agy', resume: null }, work: profile } });
      expect(await list()).toMatchObject([
        { configDir: shared, auth: 'signed-in', mcp: false },
        { configDir: linked, ...login, mcp: false },
      ]);
      expect(
        await client.request('install.run', { agent: 'gemini', configDir: shared }),
      ).toMatchObject({ configDir: shared, hooks: true, mcp: true, skills: true });
      expect(await list()).toMatchObject([
        { configDir: shared, auth: 'signed-in', mcp: true },
        { configDir: linked, ...login, mcp: false },
      ]);
      expect(
        await client.request('install.run', { agent: 'gemini', configDir: linked }),
      ).toMatchObject({ configDir: linked, hooks: true, mcp: true, skills: true });
      expect(await list()).toMatchObject([
        { configDir: shared, auth: 'signed-in', mcp: true },
        { configDir: linked, ...login, mcp: true },
      ]);
      expect(await client.request('install.status', { profile: 'work' })).toMatchObject([login]);
      expect(await client.request('install.status', { profile: 'gemini' })).toMatchObject([
        { auth: 'signed-in' },
      ]);
    },
  );

  it('leaves Gemini sign-in unset when PATH and explicit executables share a folder', async () => {
    const bin = join(home, 'other tools');
    mkdirSync(bin);
    const executable = join(bin, process.platform === 'win32' ? 'agy.cmd' : 'agy');
    writeProgram(home, 'agy', 'exit 0');
    writeProgram(bin, 'agy', 'exit 1');
    await restartDaemon(undefined, {
      env: { ...daemonEnv(), USERPROFILE: home, PATH: home + delimiter + process.env.PATH },
    });
    await setConfig({
      agents: {
        gemini: { command: 'agy --server', resume: null },
        absolute: { command: `"${executable}" --server`, resume: null },
      },
    });
    expect(await client.request('install.status', { profile: 'gemini' })).toMatchObject([
      { available: true, auth: 'signed-in' },
    ]);
    expect(await client.request('install.status', { profile: 'absolute' })).toMatchObject([
      { available: true, auth: 'signed-out' },
    ]);
    const target = { agent: 'gemini', configDir: join(home, '.gemini', 'config') } as const;
    for (const request of [{ agent: 'gemini' } as const, target]) {
      const statuses = await client.request('install.status', request);
      expect(statuses).toMatchObject([target]);
      expect(statuses[0]!.available).toBeUndefined();
      expect(statuses[0]!.auth).toBeUndefined();
      expect(geminiSignInHint(statuses[0]!)).toBeUndefined();
    }
  });

  it('checks Gemini sign-in with the exact launcher and profile PATH', async () => {
    const bin = join(home, 'other tools');
    mkdirSync(bin);
    const windows = process.platform === 'win32';
    if (windows) {
      writeFileSync(join(home, 'agy.cmd'), '@exit /b 0\r\n');
      writeFileSync(join(bin, 'agy.cmd'), '@exit /b 1\r\n');
    } else {
      writeProgram(home, 'agy', 'exit 0');
      writeProgram(home, 'agy.exe', 'exit 1');
      writeProgram(bin, 'agy', 'exit 1');
    }
    await restartDaemon(undefined, { env: { ...daemonEnv(), USERPROFILE: home, PATH: home } });
    const target = { agent: 'gemini', configDir: join(home, '.gemini', 'config') } as const;
    const profile = (command: string) =>
      setConfig({ agents: { gemini: { command, resume: null } } });
    const status = async () => (await client.request('install.status', { profile: 'gemini' }))[0]!;
    await profile('agy --server');
    expect(await status()).toMatchObject({ available: true, auth: 'signed-in' });
    if (windows) writeFileSync(join(home, 'agy.bat'), '@exit /b 1\r\n');
    else writeProgram(home, 'agy.bat', 'exit 1');
    await profile('agy.bat --server');
    expect(await status()).toMatchObject({
      ...target,
      available: true,
      auth: 'signed-out',
      loginCommand: 'agy.bat',
    });
    await profile('agy.com --server');
    expect(await status()).toMatchObject({ ...target, available: false, loginCommand: 'agy.com' });
    await profile('agy.exe --server');
    expect(await status()).toMatchObject(
      windows
        ? { available: false, loginCommand: 'agy.exe' }
        : { available: true, auth: 'signed-out', loginCommand: 'agy.exe' },
    );
    await profile(`env PATH="${bin}" agy --server`);
    for (const result of [
      await status(),
      ...(await client.request('install.status', target)),
      ...(await client.request('install.status', { agent: 'gemini' })),
    ]) {
      expect(result).toMatchObject({ available: true, auth: 'signed-out' });
      expect(geminiSignInHint(result)).toContain(bin);
    }
    await setConfig({
      agents: {
        gemini: { command: 'agy --server', resume: null },
        other: { command: `PATH="${bin}" agy --server`, resume: null },
      },
    });
    expect((await client.request('install.status', target))[0]!.auth).toBeUndefined();
    for (const command of ['unset PATH; agy', 'PATH= agy', 'unset PATH; agy.exe']) {
      await profile(command);
      const result = await status();
      expect(result).toMatchObject({ ...target, available: false });
      expect(result.auth).toBeUndefined();
      expect(geminiSignInHint(result)).toBeDefined();
    }
    await profile('bash -c \'unset PATH; : "${PATH:=' + slashed(bin) + '}"; agy --server\'');
    expect(await status()).toMatchObject({ ...target, available: true, auth: 'signed-out' });
    await profile("bash -c 'exit 0; HOME=/wrong agy --server'");
    expect(await client.request('install.status', { profile: 'gemini' })).toEqual([]);
    await profile(`unset PATH; "${join(bin, windows ? 'agy.cmd' : 'agy')}" --server`);
    expect(await status()).toMatchObject({ ...target, available: true, auth: 'signed-out' });
    for (const command of ['PATH="$TOOLS:$PATH" agy', 'PATH=./bin agy', 'env -u PATH agy']) {
      await profile(command);
      const result = await status();
      expect(result).toMatchObject(target);
      expect(result.available).toBeUndefined();
      expect(result.auth).toBeUndefined();
    }
  });

  it('checks Gemini sign-in with the configured executable outside PATH', async () => {
    const bin = join(home, 'my tools');
    mkdirSync(bin);
    const executable = join(bin, process.platform === 'win32' ? 'agy.cmd' : 'agy');
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const work = join(home, 'work home');
    mkdirSync(work);
    writeProgram(
      bin,
      'agy',
      `[ "$*" = "login --status" ] || exit 2
      case "$${variable}" in *"work home") exit 1 ;; *) exit 0 ;; esac`,
    );
    const path = process.platform === 'win32' ? home + delimiter + process.env.PATH : home;
    await restartDaemon(undefined, { env: { ...daemonEnv(), USERPROFILE: home, PATH: path } });
    const target = { agent: 'gemini', configDir: join(work, '.gemini', 'config') } as const;
    await setConfig({
      agents: {
        gemini: { command: `"${executable}" --server`, resume: null },
        work: { command: `env ${variable}="${work}" "${executable}" --server`, resume: null },
      },
    });
    expect(await client.request('install.status', { profile: 'gemini' })).toMatchObject([
      { available: true, auth: 'signed-in' },
    ]);
    writeProgram(home, 'agy', 'exit 0');
    const expected = { ...target, available: true, auth: 'signed-out' };
    const [status] = await client.request('install.status', { profile: 'work' });
    expect(status).toMatchObject(expected);
    expect(geminiSignInHint(status!)).toContain(executable);
    expect(geminiSignInHint(status!)).toContain(work);
    expect(geminiSignInHint({ ...status!, auth: 'unknown' })).toContain(executable);
    expect(await client.request('install.status', { agent: 'gemini' })).toContainEqual(
      expect.objectContaining(expected),
    );
    expect(await client.request('install.status', target)).toMatchObject([expected]);
    if (process.platform === 'win32') {
      const mixed = { ...target, configDir: join(work, '.GEMINI', 'Config') };
      expect(await client.request('install.status', mixed)).toMatchObject([
        { ...mixed, available: true, auth: 'signed-out' },
      ]);
    }
    rmSync(executable);
    const [missing] = await client.request('install.status', { profile: 'work' });
    expect(missing?.available).toBe(false);
    expect(missing?.auth).toBeUndefined();
    expect(geminiSignInHint(missing!)).toContain(executable);
  });

  it('chooses Gemini setup only when the profile calls its shell function', async () => {
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const work = join(home, 'work');
    const helper = 'launch() { agy --server; }; ';
    await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home } });
    await setConfig({
      agents: {
        codex: { command: helper + 'codex', resume: null },
        work: { command: helper + `FLAG=1 ${variable}="${work}" launch`, resume: null },
        dynamic: { command: `FLAG=1 ${variable}="$WORK_HOME"; agy`, resume: null },
      },
    });
    const check = (profile: string) => client.request('install.status', { profile });
    expect(await check('codex')).toMatchObject([{ agent: 'codex' }]);
    expect(await check('work')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('dynamic')).toMatchObject([
      { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
  });

  it('checks the Gemini profile search path before offering setup after exec', async () => {
    const bin = join(home, 'profile bin');
    const work = join(home, 'work');
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    mkdirSync(bin);
    if (process.platform === 'win32') {
      writeFileSync(join(bin, 'other.cmd'), '@exit /b 0\r\n');
      writeFileSync(join(home, 'agy.cmd'), '@exit /b 0\r\n');
    } else {
      writeProgram(bin, 'other', 'exit 0');
      writeProgram(home, 'agy', 'exit 0');
    }
    await restartDaemon(undefined, {
      env: { ...daemonEnv(), USERPROFILE: home, PATH: home, SHELL: '/bin/bash' },
    });
    await setConfig({
      agents: {
        skipped: { command: 'for x in a; do break; agy; done; codex', resume: null },
        absolute: { command: `exec "${join(bin, 'other')}"; agy`, resume: null },
        explicit: {
          command: `exec "${join(home, 'agy')}"; ${variable}="${work}" agy`,
          resume: null,
        },
        nested: {
          command: `for x in a; do for y in b; do break 2; done; agy; done; ${variable}="${work}" agy`,
          resume: null,
        },
        success: { command: `PATH="${bin}" exec other; agy`, resume: null },
        inherited: { command: `exec agy; ${variable}="${work}" agy`, resume: null },
        fallback: { command: `PATH="${bin}" exec agy; ${variable}="${work}" agy`, resume: null },
      },
    });
    const check = (profile: string) => client.request('install.status', { profile });
    expect(await check('skipped')).toEqual([]);
    expect(await check('absolute')).toEqual([]);
    expect(await check('explicit')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config') },
    ]);
    expect(await check('nested')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('success')).toEqual([]);
    expect(await check('inherited')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config') },
    ]);
    expect(await check('fallback')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
  });

  it('keeps Codex setup for unreachable loop bodies and chained conditions', async () => {
    await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/bash' } });
    for (const command of [
      'while false; do agy --server; done; codex',
      'until true; do agy; done; codex',
      'for item in; do agy; done; codex',
      'true && false && agy --server; codex',
      'if false; then :; elif true; then codex; else HOME=/unused agy; fi',
      'if false; then :; elif false; then agy; else codex; fi',
    ]) {
      await setConfig({ agents: { codex: { command, resume: null } } });
      expect(await client.request('install.status', { profile: 'codex' }), command).toMatchObject([
        { agent: 'codex' },
      ]);
    }
  });

  it('limits Gemini setup to the shell scope of the launch', async () => {
    if (process.platform === 'win32') writeFileSync(join(home, 'agy.cmd'), '@exit /b 0\r\n');
    else writeProgram(home, 'agy', 'exit 0');
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const work = join(home, 'work home');
    await restartDaemon(undefined, {
      env: { ...daemonEnv(), USERPROFILE: home, PATH: home, SHELL: '/bin/bash' },
    });
    await setConfig({
      agents: {
        codex: {
          command: '(codex() { agy; }); [[ -n "$MODE" && agy == "$MODE" ]]; codex',
          resume: null,
        },
        aliased: { command: `alias agy='${variable}="${work}" agy'\nagy --server`, resume: null },
        sourced: { command: 'source ./profile && agy --server', resume: null },
        formatted: { command: `printf -v ${variable} '%s' "${work}"; agy --server`, resume: null },
        afterCase: {
          command: `case local in local) declare -gx ${variable}="${work}" ;; esac | cat; agy --server`,
          resume: null,
        },
        afterLoop: {
          command: `true | while true; do export ${variable}="${work}"; break; done; agy`,
          resume: null,
        },
        afterSubshell: { command: `(echo /work) | read ${variable}; agy --server`, resume: null },
        callback: {
          command: `change() { declare -gx ${variable}="${work}"; }; mapfile -C change -c 1 items <<< line; agy`,
          resume: null,
        },
        branchExit: { command: 'if test -n "$MODE"; then exit; agy; fi', resume: null },
        interactivePipe: { command: `{ set -n; ${variable}="${work}" agy; } | cat`, resume: null },
        redirectedGroup: {
          command: `{ declare -gx ${variable}="${work}"; } </missing; agy`,
          resume: null,
        },
        redirectedCall: {
          command: `setup() { declare -gx ${variable}="${work}"; }; setup </missing; agy`,
          resume: null,
        },
        aliasExit: { command: 'alias quit=exit\nquit; agy', resume: null },
        aliasExec: {
          command: `alias start='${variable}="${work}" exec agy'\nstart; ${variable}=/wrong agy`,
          resume: null,
        },
        failedFunction: {
          command: `bash -ec 'run() { false; ${variable}="/unused" agy; }; run'`,
          resume: null,
        },
        quotedItems: {
          command: `for a in x; do for b in "two words"; do break 2; done; agy; done; ${variable}="${work}" agy`,
          resume: null,
        },
        arrayInput: { command: `mapfile -t ${variable} <<< /work; agy`, resume: null },
        pattern: { command: `exec /tools/[ab]/agy; ${variable}="${work}" agy`, resume: null },
        debugTrap: { command: `trap '${variable}=/other' DEBUG; agy`, resume: null },
        append: { command: `declare -n ref=${variable}; export ref+=/work; agy`, resume: null },
        successful: {
          command: `exec "${process.execPath.replaceAll('\\', '/')}" -v; agy`,
          resume: null,
        },
        execfail: {
          command: `bash -O execfail -c 'exec "${process.execPath.replaceAll('\\', '/')}" -v; agy'`,
          resume: null,
        },
        missingAgy: {
          command: `exec /missing/agy; ${variable}="${work}" agy --server`,
          resume: null,
        },
        chain: {
          command: `exec /missing && agy || ${variable}="${work}" agy`,
          resume: null,
        },
        conditionalCall: { command: 'run() { return; agy; }; true && run', resume: null },
        options: { command: `getopts a ${variable} -a; agy`, resume: null },
        fallback: { command: `exec /missing; ${variable}="${work}" agy --server`, resume: null },
        replaced: {
          command: `${variable}="${work}" exec agy; ${variable}=/wrong agy`,
          resume: null,
        },
        afterArithmetic: { command: `( ((${variable}=42)) ); agy --server`, resume: null },
        insideLoop: { command: `echo work | while read ${variable}; do agy; done`, resume: null },
        claude: { command: 'agents=(agy); (( agy + 1 )); claude', resume: null },
        background: { command: `declare -gx ${variable}="${work}" & wait; agy`, resume: null },
        pipeline: { command: `declare -gx ${variable}="${work}" | cat; agy`, resume: null },
        loop: { command: `true | for ${variable} in "${work}"; do :; done; agy`, resume: null },
        wrapped: { command: `sh -c '${variable}="${work}" exec agy --server'`, resume: null },
        skipped: { command: 'if false; then agy() { codex; }; fi; agy', resume: null },
        work: { command: `run() { local ${variable}="${work}"; agy; }; run`, resume: null },
        returned: {
          command: `setup() { return; declare -gx ${variable}="${work}"; }; setup; agy --server`,
          resume: null,
        },
        global: {
          command: `setup() { declare -gx ${variable}="${work}"; }; setup; agy --server`,
          resume: null,
        },
        other: { command: `(export ${variable}="${work}"); agy`, resume: null },
      },
    });
    const check = (profile: string) => client.request('install.status', { profile });
    expect(await check('codex')).toMatchObject([{ agent: 'codex' }]);
    expect(await check('work')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('claude')).toMatchObject([{ agent: 'claude' }]);
    expect(await check('background')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config') },
    ]);
    expect(await check('pipeline')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config') },
    ]);
    expect(await check('aliased')).toMatchObject([
      { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
    expect(await check('sourced')).toMatchObject([
      { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
    expect(await check('formatted')).toMatchObject([
      { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
    expect(await check('afterCase')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config'), hooks: false },
    ]);
    expect(await check('afterLoop')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config'), hooks: false },
    ]);
    expect(await check('afterSubshell')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config'), hooks: false },
    ]);
    expect(await check('branchExit')).toEqual([]);
    expect(await check('interactivePipe')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('aliasExit')).toEqual([]);
    expect(await check('aliasExec')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('failedFunction')).toEqual([]);
    expect(await check('quotedItems')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('conditionalCall')).toEqual([]);
    for (const profile of [
      'debugTrap',
      'append',
      'options',
      'arrayInput',
      'pattern',
      'callback',
      'redirectedGroup',
      'redirectedCall',
    ]) {
      expect(await check(profile)).toMatchObject([
        { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
      ]);
    }
    expect(await check('successful')).toEqual([]);
    expect(await check('execfail')).toEqual([]);
    expect(await check('missingAgy')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('chain')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('fallback')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('replaced')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('afterArithmetic')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config'), hooks: false },
    ]);
    expect(await check('insideLoop')).toMatchObject([
      { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
    expect(await check('loop')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config'), hooks: false },
    ]);
    expect(await check('wrapped')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('skipped')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config') },
    ]);
    expect(await check('returned')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config') },
    ]);
    expect(await check('global')).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await check('other')).toMatchObject([
      { agent: 'gemini', configDir: join(home, '.gemini', 'config') },
    ]);
  });

  it.skipIf(process.platform === 'win32')(
    'chooses Gemini setup in Zsh from the final pipeline stage',
    async () => {
      await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home, SHELL: '/bin/zsh' } });
      const work = join(home, 'work home');
      await setConfig({
        agents: {
          codex: { command: 'agents=(agy --server); codex', resume: null },
          claude: { command: '[[ -n "$HOME" && agy == "$MODE" ]]; claude', resume: null },
          evaluated: { command: 'eval "$SETUP"; agy --server', resume: null },
          literal: { command: `eval 'typeset -gx HOME="${work}"'; agy --server`, resume: null },
          isolated: { command: `typeset -gx HOME="${work}" | cat; agy --server`, resume: null },
          changed: { command: `true | typeset -gx HOME="${work}"; agy --server`, resume: null },
          dynamic: { command: 'print /work | read -r HOME; agy --server', resume: null },
        },
      });
      const check = (profile: string) => client.request('install.status', { profile });
      for (const profile of ['codex', 'claude'])
        expect(await check(profile)).toMatchObject([{ agent: profile }]);
      expect(await check('evaluated')).toMatchObject([
        { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
      ]);
      expect(await check('literal')).toMatchObject([
        { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
      ]);
      expect(await check('isolated')).toMatchObject([
        { configDir: join(home, '.gemini', 'config') },
      ]);
      expect(await check('changed')).toMatchObject([
        { configDir: join(work, '.gemini', 'config') },
      ]);
      expect(await check('dynamic')).toMatchObject([
        { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
      ]);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'chooses Gemini setup in Zsh after alias expansion',
    async () => {
      await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home, SHELL: '/bin/zsh' } });
      const work = join(home, 'work home');
      await setConfig({
        agents: {
          codex: { command: 'alias agy=codex\nagy', resume: null },
          work: { command: `alias agy='HOME="${work}" agy'\nagy --server`, resume: null },
        },
      });
      expect(await client.request('install.status', { profile: 'codex' })).toMatchObject([
        { agent: 'codex' },
      ]);
      expect(await client.request('install.status', { profile: 'work' })).toMatchObject([
        { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
      ]);
    },
  );

  it('connects Gemini in the profile home and refuses to guess a dynamic home', async () => {
    const work = join(home, 'work home');
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home } });
    await setConfig({
      agents: {
        work: { command: `${variable}="${work}" agy --server`, resume: null },
        chained: {
          command: `bash -c 'HOME="${slashed(work)}" ${variable}=~/account agy --server'`,
          resume: null,
        },
        split: {
          command: `env -S '${variable}="${slashed(work)}" FLAG=1' agy --server`,
          resume: null,
        },
        conditional: {
          command: `if test -n "$WORK"; then declare -x ${variable}="${work}"; fi; agy --server`,
          resume: null,
        },
        loop: {
          command: `for ${variable} in "${work}" "${home}"; do agy --server; done`,
          resume: null,
        },
        cleared: { command: 'exec -c agy --server', resume: null },
        reset: { command: 'env -vi agy --server', resume: null },
        quotedSlash: { command: `${variable}=~"/other" agy --server`, resume: null },
        quoted: { command: `${variable}='~/other' agy --server`, resume: null },
        dynamic: { command: `env ${variable}="$WORK_HOME" agy --server`, resume: null },
        unset: { command: `env -u ${variable} agy --server`, resume: null },
        nested: {
          command: `env -u ${variable} bash -c 'declare ${variable}="${work}"; agy --server'`,
          resume: null,
        },
        reference: {
          command: `bash -c 'declare -n ref=${variable}; ref=/work; agy --server'`,
          resume: null,
        },
        arithmetic: { command: `bash -c 'let ${variable}=42; agy --server'`, resume: null },
        integer: {
          command: `bash -c 'declare -i count=0; count="${variable}=42"; agy --server'`,
          resume: null,
        },
        formattedInteger: {
          command: `bash -c 'declare -i n; printf -v n %s "${variable}=42"; agy --server'`,
          resume: null,
        },
        readInteger: {
          command: `bash -c 'declare -i n; read n <<< "${variable}=42"; agy --server'`,
          resume: null,
        },
        selection: {
          command: `ksh93 -c 'select ${variable} in /one /two; do agy --server; done'`,
          resume: null,
        },
        unexported: {
          command: `bash -c 'export -n ${variable}; declare ${variable}="${work}"; agy --server'`,
          resume: null,
        },
        exported: { command: `export ${variable}="$WORK_HOME" && agy --server`, resume: null },
      },
    });
    const check = (profile: string) => client.request('install.status', { profile });
    const target = { agent: 'gemini', configDir: join(work, '.gemini', 'config') } as const;
    expect(await check('work')).toMatchObject([{ ...target, hooks: false }]);
    expect(await client.request('install.run', target)).toMatchObject({ ...target, hooks: true });
    expect(await check('work')).toMatchObject([{ ...target, hooks: true }]);
    expect(await check('split')).toMatchObject([{ ...target, hooks: true }]);
    const account = { ...target, configDir: join(work, 'account', '.gemini', 'config') };
    expect(await check('chained')).toMatchObject([{ ...account, hooks: false }]);
    await client.request('install.run', account);
    expect(await check('chained')).toMatchObject([{ ...account, hooks: true }]);
    expect(existsSync(join(home, 'account', '.gemini'))).toBe(false);
    expect(existsSync(join(home, '.gemini'))).toBe(false);
    for (const name of [
      'dynamic',
      'unset',
      'unexported',
      'nested',
      'arithmetic',
      'integer',
      'formattedInteger',
      'readInteger',
      'reference',
      'selection',
      'exported',
      'cleared',
      'reset',
      'quotedSlash',
      'quoted',
      'conditional',
      'loop',
    ]) {
      expect(await check(name)).toMatchObject([
        { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
      ]);
    }
  });

  it.skipIf(process.platform === 'win32')(
    'connects Gemini in the home decoded by env -S',
    async () => {
      await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home } });
      await setConfig({
        agents: {
          work: { command: `env -S 'HOME="${home}/work\\ttools" agy --server'`, resume: null },
        },
      });
      const [status] = await client.request('install.status', { profile: 'work' });
      const configDir = join(home, 'work\ttools', '.gemini', 'config');
      expect(status).toMatchObject({ agent: 'gemini', configDir });
      await client.request('install.run', { agent: 'gemini', configDir: status!.configDir });
      expect(existsSync(join(configDir, 'hooks.json'))).toBe(true);
      expect(existsSync(join(home, 'workttools'))).toBe(false);
    },
  );

  it('keeps Bash aliases for Codex out of Gemini setup', async () => {
    await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home, SHELL: '/bin/bash' } });
    const command = 'alias agy=codex\nagy';
    await setConfig({
      agents: {
        codex: { command, resume: null },
        custom: { command, resume: null },
        interactive: { command: `bash -ic '${command}'`, resume: null },
        conditional: {
          command: 'alias agy=codex\ntest -n "$RUN" && unalias agy\nagy',
          resume: null,
        },
        native: { command: 'alias agy=codex\ncommand agy --server', resume: null },
      },
    });
    const check = (profile: string) => client.request('install.status', { profile });
    expect(await check('codex')).toMatchObject([{ agent: 'codex' }]);
    expect(await check('custom')).toEqual([]);
    expect(await check('interactive')).toEqual([]);
    expect(await check('conditional')).toMatchObject([
      { configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
    expect(await check('native')).toMatchObject([{ agent: 'gemini' }]);
  });

  it('uses the Gemini home after a trailing-space Bash alias', async () => {
    const work = join(home, 'work home');
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home, SHELL: '/bin/bash' } });
    await setConfig({
      agents: {
        dynamic: {
          command: `alias run='env ' agy='${variable}=$OTHER agy'\nrun agy`,
          resume: null,
        },
        work: {
          command: `alias run='env ' work='${variable}="${work}"'\nrun work agy --server`,
          resume: null,
        },
      },
    });
    expect(await client.request('install.status', { profile: 'work' })).toMatchObject([
      { agent: 'gemini', configDir: join(work, '.gemini', 'config') },
    ]);
    expect(await client.request('install.status', { profile: 'dynamic' })).toMatchObject([
      { agent: 'gemini', configDir: '', problem: expect.stringContaining('--config-dir') },
    ]);
  });

  it('keeps Gemini callbacks on the running daemon when the profile changes home', async () => {
    const work = join(home, 'work home');
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const probe = join(home, 'callback.cjs');
    writeFileSync(probe, 'console.log(JSON.stringify(process.env))');
    await restartDaemon(undefined, {
      env: { ...daemonEnv(), PATH: home },
      cliCommand: { command: process.execPath, args: [probe], env: { ELECTRON_RUN_AS_NODE: '1' } },
    });
    await setConfig({
      agents: { work: { command: `${variable}="${work}" agy --server`, resume: null } },
    });
    const target = { agent: 'gemini', configDir: join(work, '.gemini', 'config') } as const;
    const ready = { ...target, hooks: true, mcp: true };
    expect(await client.request('install.run', target)).toMatchObject(ready);
    expect(await client.request('install.status', { profile: 'work' })).toMatchObject([ready]);
    expect(await client.request('install.status', { agent: 'gemini' })).toContainEqual(
      expect.objectContaining(ready),
    );
    const read = (file: string) => JSON.parse(readFileSync(join(target.configDir, file), 'utf8'));
    const hook = read('hooks.json').sessionhub.SessionStart[0].command;
    const mcp = read('mcp_config.json').mcpServers.sessionhub;
    const env = { HOME: work, USERPROFILE: work, SystemRoot: process.env.SystemRoot };
    const outputs = [
      execSync(hook, { env, encoding: 'utf8', timeout: 10000 }),
      execFileSync(mcp.command, mcp.args, {
        env: { ...env, ...mcp.env },
        encoding: 'utf8',
        timeout: 10000,
      }),
    ];
    for (const output of outputs) {
      const callback = JSON.parse(output);
      expect(callback).toMatchObject({ ELECTRON_RUN_AS_NODE: '1', [variable]: work });
      const resolved = resolvePaths(callback);
      expect(resolved.socket).toBe(paths.socket);
      expect(resolved.config).toBe(paths.config);
      expect(resolved.spool).toBe(paths.spool);
      const connection = await connectToDaemon(resolved, 2000);
      try {
        expect(await connection.request('install.status', target)).toMatchObject([ready]);
      } finally {
        connection.close();
      }
    }
  });

  it('lists distinct Gemini profile folders and targets repair and removal to one folder', async () => {
    await restartDaemon(undefined, { env: { ...daemonEnv(), PATH: home } });
    const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const work = join(home, 'work');
    const other = join(home, 'other');
    const profile = (folder: string) => ({
      command: `${variable}="${folder}" agy --server`,
      resume: null,
    });
    await setConfig({
      agents: {
        work: profile(work),
        alias: profile(work + '/.'),
        other: profile(other),
        dynamic: profile('$WORK_HOME'),
        codex: { command: 'agy() { echo no; }; codex', resume: null },
        claude: {
          command: 'case "$MODE" in local) echo ok ;; agy) echo no ;; esac; claude',
          resume: null,
        },
      },
    });
    const target = (folder: string) =>
      ({ agent: 'gemini', configDir: join(folder, '.gemini', 'config') }) as const;
    const list = () => client.request('install.status', { agent: 'gemini' });
    const selected = target(work);
    await client.request('install.run', selected);
    const all = await list();
    expect(all).toHaveLength(2);
    expect(all).toContainEqual(expect.objectContaining({ ...selected, hooks: true }));
    expect(all).toContainEqual(expect.objectContaining({ ...target(other), managed: false }));
    expect(await client.request('install.status', target(home))).toMatchObject([
      { ...target(home), managed: false },
    ]);
    await client.request('install.run', target(home));
    expect(await list()).toHaveLength(3);
    const record = join(target(home).configDir, '.sessionhub.json');
    const original = readFileSync(record);
    writeFileSync(record, '{');
    const problem = expect.stringContaining('.sessionhub.json');
    expect(await list()).toContainEqual(
      expect.objectContaining({ ...target(home), managed: false, problem }),
    );
    expect((await client.request('install.run', target(home))).problem).toEqual(problem);
    expect((await client.request('install.remove', target(home))).problem).toEqual(problem);
    expect(readFileSync(record, 'utf8')).toBe('{');
    writeFileSync(record, original);
    rmSync(join(selected.configDir, 'hooks.json'));
    expect((await list()).find((status) => status.configDir === selected.configDir)?.hooks).toBe(
      false,
    );
    expect((await client.request('install.run', selected)).hooks).toBe(true);
    expect((await client.request('install.remove', selected)).managed).toBe(false);
    expect(await client.request('install.status', target(home))).toMatchObject([
      { ...target(home), hooks: true },
    ]);
  });
});
