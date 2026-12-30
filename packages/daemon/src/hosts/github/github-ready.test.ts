import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { withFirstOnPath, writeProgram } from '../../../test/fake-program.ts';
import { githubReady } from './github-ready.ts';

const PATH = process.env.PATH;
afterEach(() => {
  process.env.PATH = PATH;
});

const folder = () => mkdtempSync(join(tmpdir(), 'sessionhub-gh-'));

/** What setup shows when `gh` runs `script`. */
function readyWith(script: string, timeout?: number) {
  const bin = folder();
  writeProgram(bin, 'gh', script);
  return withFirstOnPath(bin, () => githubReady(timeout));
}

describe('githubReady', () => {
  it('is ready with the login that GitHub answers', async () => {
    expect(await readyWith('[ "$1 $2" = "api user" ] && echo mona')).toEqual({
      state: 'ready',
      detail: 'mona',
    });
  });

  it('is missing without a gh on PATH', async () => {
    process.env.PATH = folder();
    expect(await githubReady()).toEqual({
      state: 'missing',
      detail: expect.stringContaining('not installed'),
    });
  });

  it('is signed out when gh asks for a login, or GitHub refuses the one it has', async () => {
    const signedOut = { state: 'signed_out', detail: expect.stringContaining('gh auth login') };
    expect(await readyWith('echo "To get started, please run: gh auth login" >&2; exit 4')).toEqual(
      signedOut,
    );
    expect(await readyWith('echo "gh: Bad credentials (HTTP 401)" >&2; exit 1')).toEqual(signedOut);
  });

  it('is unreachable for another failure, with what gh said', async () => {
    expect(await readyWith('echo "error connecting to api.github.com" >&2; exit 1')).toEqual({
      state: 'unreachable',
      // The sh of Git on Windows can print a warning of its own first.
      detail: expect.stringContaining('error connecting to api.github.com'),
    });
  });

  it('is unreachable when gh does not answer in time, also after a warning', async () => {
    expect(await readyWith('echo "a warning" >&2; exec sleep 30', 500)).toEqual({
      state: 'unreachable',
      detail: 'gh timed out',
    });
  });
});
