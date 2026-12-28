import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { slashed } from '../../../../test/platform.ts';
import { withFirstOnPath, writeProgram } from '../../test/fake-program.ts';
import { testRepo } from '../worktrees/test-repo.ts';
import { containedBranches, type OpenFolder } from './contained-branches.ts';

/** A repository whose worktrees each have a branch of the same name, with commits on top of `from`. */
function setup() {
  const { home, dir, git } = testRepo();
  const add = (name: string, from = 'main', commits = 1, patch: Partial<OpenFolder> = {}) => {
    const root = join(home, name);
    git(dir, 'worktree', 'add', '-q', root, '-b', name, from);
    for (let i = 0; i < commits; i++) {
      writeFileSync(join(root, `${name}-${i}.txt`), `${i}\n`);
      git(root, 'add', '.');
      git(root, 'commit', '-q', '-m', `${name} ${i}`);
    }
    return { root, branch: name, mergesInto: null, hasPullRequest: false, ...patch };
  };
  const pullRequest = (branch = 'main') => ({
    hasPullRequest: true,
    mergesInto: { branch, slug: 'acme/widgets' },
  });
  /** The mirrors after a fetch that found main of acme/widgets at `commit`. */
  const fetchedMain = (commit: string) => {
    const mirrors = join(home, `mirrors-${commit}`);
    const mirror = join(mirrors, 'acme', 'widgets.git');
    git(home, 'clone', '-q', '--bare', dir, mirror);
    git(mirror, 'update-ref', 'refs/remotes/origin/main', commit);
    return mirrors;
  };
  /**
   * A folder for the front of PATH with a git that first fast-forwards the worktree `root` to
   * `branch` when it compares the commits of the folders.
   */
  const gitThatMoves = (root: string, branch: string) => {
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const bin = join(home, 'moving-git');
    mkdirSync(bin);
    const move = `'${real}' -C '${slashed(root)}' merge -q --ff-only ${branch} >/dev/null`;
    writeProgram(
      bin,
      'git',
      `for arg; do [ "$arg" = --independent ] && ${move}; done\nexec '${real}' "$@"`,
    );
    return bin;
  };
  return { dir, git, add, pullRequest, fetchedMain, gitThatMoves };
}

describe('containedBranches', () => {
  it('names the branch that has every commit of another one', async () => {
    const { add } = setup();
    const part = add('part');
    const whole = add('whole', 'part');
    const other = add('other');
    expect(await containedBranches([part, whole, other])).toEqual(
      new Map([[part.root, whole.root]]),
    );
  });

  it('names the last branch of a chain for every branch below it', async () => {
    const { add } = setup();
    const part = add('part');
    const middle = add('middle', 'part');
    const whole = add('whole', 'middle');
    expect(await containedBranches([part, middle, whole])).toEqual(
      new Map([
        [part.root, whole.root],
        [middle.root, whole.root],
      ]),
    );
  });

  it('names the branch with a pull request when several contain the folder', async () => {
    const { add, pullRequest } = setup();
    const part = add('part');
    const whole = add('whole', 'part');
    const reviewed = add('reviewed', 'part', 1, pullRequest());
    expect((await containedBranches([part, whole, reviewed])).get(part.root)).toBe(reviewed.root);
  });

  it('keeps the first of two folders at one commit', async () => {
    const { add } = setup();
    const first = add('first');
    const second = add('second', 'first', 0);
    expect(await containedBranches([first, second])).toEqual(new Map([[second.root, first.root]]));
  });

  it('leaves out a folder with a pull request or with uncommitted files', async () => {
    const { add, pullRequest } = setup();
    const reviewed = add('reviewed', 'main', 1, pullRequest());
    const edited = add('edited', 'reviewed');
    const whole = add('whole', 'edited');
    writeFileSync(join(edited.root, 'new.txt'), 'new\n');
    expect(await containedBranches([reviewed, edited, whole])).toEqual(new Map());
  });

  it('leaves out a folder without a commit that the default branch lacks', async () => {
    const { dir, add } = setup();
    const main = { root: dir, branch: 'main', mergesInto: null, hasPullRequest: false };
    const empty = add('empty', 'main', 0);
    const whole = add('whole');
    expect(await containedBranches([main, empty, whole])).toEqual(new Map());
  });

  it('does not count a pull request that merges into another branch, which hides the commits below', async () => {
    const { add, pullRequest } = setup();
    const below = add('below');
    const stacked = add('stacked', 'below', 1, pullRequest('below'));
    expect(await containedBranches([below, stacked])).toEqual(new Map());
  });

  it('names a pull request that another pull request is stacked on', async () => {
    const { add, pullRequest } = setup();
    const part = add('part');
    const reviewed = add('reviewed', 'part', 1, pullRequest());
    const stacked = add('stacked', 'reviewed', 1, pullRequest('reviewed'));
    expect(await containedBranches([part, reviewed, stacked])).toEqual(
      new Map([[part.root, reviewed.root]]),
    );
  });

  it('leaves out a folder whose commits the fetched base of the pull request already has', async () => {
    const { add, pullRequest, fetchedMain } = setup();
    const part = add('part', 'main', 2);
    const whole = add('whole', 'part', 1, pullRequest());
    const before = fetchedMain('main');
    expect((await containedBranches([part, whole], before)).get(part.root)).toBe(whole.root);
    // The pull request then shows only the second commit of the folder.
    expect(await containedBranches([part, whole], fetchedMain('part~1'))).toEqual(new Map());
    expect(await containedBranches([part, whole], fetchedMain('part'))).toEqual(new Map());
  });

  it('names a branch below a pull request that does not show the commits', async () => {
    const { add, pullRequest, fetchedMain } = setup();
    const part = add('part');
    const middle = add('middle', 'part');
    const whole = add('whole', 'middle', 1, pullRequest());
    expect(await containedBranches([part, middle, whole], fetchedMain('middle'))).toEqual(
      new Map([[part.root, middle.root]]),
    );
  });

  it('compares the commits that it read first when a branch moves', async () => {
    const { git, add, gitThatMoves } = setup();
    const part = add('part');
    const middle = add('middle', 'part');
    const whole = add('whole', 'middle');
    const contained = await withFirstOnPath(gitThatMoves(part.root, 'middle'), () =>
      containedBranches([part, middle, whole]),
    );
    expect(git(part.root, 'rev-parse', 'part')).toBe(git(part.root, 'rev-parse', 'middle'));
    expect(contained).toEqual(
      new Map([
        [part.root, whole.root],
        [middle.root, whole.root],
      ]),
    );
  });

  it('compares the folders of each repository on their own', async () => {
    const one = setup();
    const two = setup();
    const part = one.add('part');
    const apart = two.add('apart');
    const whole = two.add('whole', 'apart');
    expect(await containedBranches([part, apart, whole])).toEqual(
      new Map([[apart.root, whole.root]]),
    );
  });
});
