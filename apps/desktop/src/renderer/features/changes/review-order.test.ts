import { describe, expect, it } from 'vitest';
import type { Workspace } from '@sessionhub/protocol';
import { workspace } from '../../test/changes.ts';
import { inReviewOrder } from './review-order.ts';

const folder = (name: string, state?: NonNullable<Workspace['pullRequest']>['state'], number = 1) =>
  workspace({
    root: `/${name}`,
    name,
    pullRequest: state ? { number, url: `https://example.com/${number}`, state } : null,
  });

const names = (workspaces: Workspace[]) => inReviewOrder(workspaces).map(({ name }) => name);

describe('the review order of the folders', () => {
  it('puts open and draft pull requests first by number, then work without one, then merged and closed ones', () => {
    expect(
      names([
        folder('merged', 'merged', 2),
        folder('no pull request'),
        folder('open 9', 'open', 9),
        folder('closed', 'closed', 3),
        folder('draft 5', 'draft', 5),
      ]),
    ).toEqual(['draft 5', 'open 9', 'no pull request', 'merged', 'closed']);
  });

  it('keeps the order of the folders when none has a pull request', () => {
    expect(names([folder('widgets'), folder('charts')])).toEqual(['widgets', 'charts']);
  });
});
