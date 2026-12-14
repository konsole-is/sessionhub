import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Change, ChangeFile, Workspace } from '@sessionhub/protocol';
import { FileNav } from './FileNav.tsx';

const file = (path: string): ChangeFile => ({
  path,
  role: 'core',
  foldReason: null,
  readOrder: null,
  note: null,
  noteBy: null,
  tests: [],
  uncovered: null,
  reviewed: false,
});

const workspace = (changes: Change[]): Workspace => ({
  sessionId: 's',
  root: '/repo',
  name: 'repo',
  isGit: true,
  base: 'abc123',
  baseRef: 'origin/feat/a',
  diff: [],
  changes,
  coverageAt: null,
  coverageStale: false,
});

function setup() {
  const changes: Change[] = [
    {
      id: 'c1',
      title: 'Retry restores',
      summary: '',
      kind: 'explained',
      tooBig: false,
      files: [file('retry.go')],
    },
    {
      id: 'landed',
      title: 'Already on main',
      summary: 'main already has these files as they are here.',
      kind: 'landed',
      tooBig: false,
      files: [file('merged.go')],
    },
  ];
  render(
    <FileNav workspaces={[workspace(changes)]} threads={[]} selected={null} onSelect={vi.fn()} />,
  );
  return userEvent.setup();
}

describe('FileNav', () => {
  it('names the branch that the changes are compared against', () => {
    setup();
    expect(screen.getByText('against feat/a')).toBeInTheDocument();
  });

  it('folds the files that the base branch already has until the group is opened', async () => {
    const user = setup();
    expect(screen.getByRole('button', { name: /retry\.go/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /merged\.go/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Already on main/ }));
    expect(screen.getByRole('button', { name: /merged\.go/ })).toBeInTheDocument();
    expect(screen.getByText('main already has these files as they are here.')).toBeInTheDocument();
  });
});
