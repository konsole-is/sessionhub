import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Artifact, Phase } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { itemCount, PhaseChoices, Phases, usePhaseKeys } from './Phases.tsx';

const tests: Phase = {
  title: 'Fix the flaky tests',
  state: 'done',
  items: [
    { title: 'Hook timing', state: 'done' },
    { title: 'Git fetch timeouts', state: 'done', note: 'Needs 30 s on CI.' },
  ],
};
const frames: Phase = {
  title: 'Window frames',
  state: 'doing',
  items: [
    { title: 'Main window', state: 'done' },
    { title: 'Panel', state: 'doing' },
    { title: 'macOS', state: 'next' },
  ],
};

describe('Phases', () => {
  it('reveals and focuses a linked step inside a collapsed project phase', () => {
    const phase: Phase = {
      ...tests,
      items: [{ title: 'Hook timing', state: 'done', stepId: 'hook' }],
    };
    const { rerender } = render(<Phases scope="operator" phases={[phase]} compact />);
    expect(screen.queryByText('Hook timing')).not.toBeInTheDocument();
    rerender(<Phases scope="operator" phases={[phase]} compact revealStep={{ id: 'hook' }} />);
    expect(screen.getByText('Hook timing').closest('li')).toHaveFocus();
  });

  it('shows a phase with steps as one line with their count, closed when it is done', () => {
    render(<Phases phases={[tests]} />);
    const toggle = screen.getByRole('button', { name: /Fix the flaky tests/ });
    expect(toggle).toHaveTextContent('Fix the flaky tests · Done · 2 steps, 2 done');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Hook timing')).not.toBeInTheDocument();
  });

  it('opens the steps of the phase in progress, with the state of the step that runs', () => {
    render(<Phases phases={[tests, frames]} />);
    expect(screen.getByRole('button', { name: /Window frames/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText('Main window')).toBeInTheDocument();
    expect(screen.getByText('Panel').closest('li')).toHaveTextContent('Panel · Doing');
  });

  it('opens and closes the steps on a click, and shows their notes', async () => {
    render(<Phases phases={[tests]} />);
    const user = userEvent.setup();
    const toggle = screen.getByRole('button', { name: /Fix the flaky tests/ });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Needs 30 s on CI.')).toBeInTheDocument();
    await user.click(toggle);
    expect(screen.queryByText('Hook timing')).not.toBeInTheDocument();
  });

  it('keeps a phase open across a new report with the same title', async () => {
    const { rerender } = render(<Phases phases={[tests]} />);
    await userEvent.setup().click(screen.getByRole('button', { name: /Fix the flaky tests/ }));
    rerender(
      <Phases
        phases={[{ ...tests, items: [...tests.items!, { title: 'Daemon output', state: 'done' }] }]}
      />,
    );
    expect(screen.getByText('Daemon output')).toBeInTheDocument();
  });

  it('shows a phase without steps as plain text, as before', () => {
    render(<Phases phases={[{ title: 'Release', state: 'next', note: 'After the frames.' }]} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('After the frames.')).toBeInTheDocument();
  });
  it('opens a phase that starts to run in a later report', () => {
    const later: Phase = { ...frames, state: 'next' };
    const { rerender } = render(<Phases phases={[tests, later]} />);
    expect(screen.queryByText('Main window')).not.toBeInTheDocument();
    rerender(<Phases phases={[tests, frames]} />);
    expect(screen.getByText('Main window')).toBeInTheDocument();
  });

  it('keeps the choice of the owner when a phase is added above', async () => {
    const { rerender } = render(<Phases phases={[tests]} />);
    await userEvent.setup().click(screen.getByRole('button', { name: /Fix the flaky tests/ }));
    rerender(<Phases phases={[{ title: 'Install', state: 'done' }, tests]} />);
    expect(screen.getByText('Hook timing')).toBeInTheDocument();
  });

  it('points the toggle at the steps only while they show', async () => {
    render(<Phases phases={[tests]} />);
    const toggle = screen.getByRole('button', { name: /Fix the flaky tests/ });
    expect(toggle).not.toHaveAttribute('aria-controls');
    await userEvent.setup().click(toggle);
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toHaveTextContent(
      'Hook timing',
    );
  });
});

describe('itemCount', () => {
  it('counts the steps, and the done ones when there are any', () => {
    expect(itemCount([{ title: 'a', state: 'next' }])).toBe('1 step');
    expect(itemCount(frames.items!)).toBe('3 steps, 1 done');
  });
});

describe('Phases with pull requests', () => {
  const linked: Phase = {
    title: 'Landed files',
    state: 'doing',
    pullRequest: 'https://github.com/acme/widgets/pull/48',
    items: [
      {
        title: 'Count files main had',
        state: 'done',
        pullRequest: 'https://github.com/acme/widgets/pull/49',
      },
      { title: 'Merge', state: 'waiting' },
    ],
  };

  it('shows the number of the pull request of a phase and of a step, as links', () => {
    render(<Phases phases={[linked]} />);
    expect(screen.getByRole('link', { name: 'acme/widgets#48' })).toHaveAttribute(
      'href',
      'https://github.com/acme/widgets/pull/48',
    );
    expect(screen.getByText('Count files main had').closest('li')).toContainElement(
      screen.getByRole('link', { name: 'acme/widgets#49' }),
    );
    expect(screen.getByText('Merge').closest('li')!.querySelector('a')).toBeNull();
  });

  it('opens the pull request in the browser on a click, and does not toggle the phase', async () => {
    installBridge({});
    const openUrl = vi.spyOn(window.sessionhub!, 'openUrl');
    render(<Phases phases={[linked]} />);
    await userEvent.setup().click(screen.getByRole('link', { name: 'acme/widgets#48' }));
    expect(openUrl).toHaveBeenCalledWith('https://github.com/acme/widgets/pull/48');
    expect(screen.getByRole('button', { name: /Landed files/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('marks the link with the state of the pull request when the session tracks it', () => {
    render(
      <Phases
        phases={[linked]}
        links={{ states: new Map([['https://github.com/acme/widgets/pull/48', 'merged']]) }}
      />,
    );
    expect(screen.getByRole('link', { name: 'acme/widgets#48' })).toHaveAttribute(
      'data-pr-state',
      'merged',
    );
    expect(screen.getByRole('link', { name: 'acme/widgets#49' })).not.toHaveAttribute(
      'data-pr-state',
    );
  });
});

describe('Phases with links', () => {
  const pr = 'https://github.com/acme/widgets/pull/48';
  const issue = 'https://github.com/acme/widgets/issues/9';
  const plan: Artifact = {
    id: 4,
    sessionId: 's1',
    kind: 'claude',
    title: 'Release plan',
    url: 'https://example.com/a/4',
    path: null,
    savedCopy: false,
    createdAt: 1,
    pr: null,
  };
  const linked: Phase = {
    title: 'Release',
    state: 'doing',
    links: [
      { kind: 'pr', url: pr, number: 48 },
      { kind: 'issue', url: issue, number: 9 },
      { kind: 'artifact', artifactId: 4 },
      { kind: 'file', path: 'src/app.ts' },
      { kind: 'web', url: 'https://www.example.com/docs' },
    ],
  };
  const setup = (gitUrls: string[] = [pr, issue]) => {
    installBridge({});
    const openUrl = vi.spyOn(window.sessionhub!, 'openUrl');
    const context = {
      states: new Map([[issue, 'closed']]),
      artifacts: [plan],
      gitUrls: new Set(gitUrls),
      onOpenGitItem: vi.fn(),
      onOpenFile: vi.fn(),
      onShowArtifact: vi.fn(),
    };
    render(<Phases phases={[linked]} links={context} />);
    return { openUrl, context, user: userEvent.setup() };
  };

  it('identifies a repository named issues', () => {
    render(
      <Phases
        phases={[
          {
            title: 'Fix',
            state: 'doing',
            links: [{ kind: 'pr', url: 'https://github.com/acme/issues/pull/42', number: 42 }],
          },
        ]}
      />,
    );
    expect(screen.getByRole('link', { name: 'acme/issues#42' })).toBeVisible();
  });

  it('keeps the original order within each group and skips absent artifacts', () => {
    render(
      <Phases
        phases={[
          {
            title: 'Write',
            state: 'doing',
            links: [
              { kind: 'file', path: 'docs/b.md' },
              { kind: 'web', url: 'https://example.com' },
              { kind: 'file', path: 'docs/a.md' },
              { kind: 'artifact', artifactId: 999 },
            ],
          },
        ]}
      />,
    );
    expect(screen.getAllByRole('group')).toHaveLength(2);
    expect(screen.getByRole('group', { name: 'Files' })).toHaveTextContent(/b.md.*a.md/);
    expect(screen.getByRole('group', { name: 'External links' })).toHaveTextContent('example.com');
  });

  it('shows a label for each link, with the state of an issue', () => {
    setup();
    for (const name of [
      'acme/widgets#48',
      'acme/widgets#9',
      'Release plan',
      'app.ts',
      'example.com',
    ])
      expect(screen.getByRole('link', { name })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'acme/widgets#9' })).toHaveAttribute(
      'data-pr-state',
      'closed',
    );
  });

  it('opens each link in the app on a click', async () => {
    const { openUrl, context, user } = setup();
    await user.click(screen.getByRole('link', { name: 'acme/widgets#48' }));
    expect(context.onOpenGitItem).toHaveBeenCalledWith(pr);
    await user.click(screen.getByRole('link', { name: 'Release plan' }));
    expect(context.onShowArtifact).toHaveBeenCalledWith(4);
    await user.click(screen.getByRole('link', { name: 'app.ts' }));
    expect(context.onOpenFile).toHaveBeenCalledWith('src/app.ts');
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('opens a web page in the browser, also without Shift', async () => {
    const { openUrl, user } = setup();
    await user.click(screen.getByRole('link', { name: 'example.com' }));
    expect(openUrl).toHaveBeenCalledWith('https://www.example.com/docs');
  });

  it('opens a link in the browser on Shift and a click', async () => {
    const { openUrl, context, user } = setup();
    await user.keyboard('{Shift>}');
    await user.click(screen.getByRole('link', { name: 'acme/widgets#9' }));
    await user.click(screen.getByRole('link', { name: 'Release plan' }));
    await user.keyboard('{/Shift}');
    expect(openUrl.mock.calls).toEqual([[issue], [plan.url]]);
    expect(context.onOpenGitItem).not.toHaveBeenCalled();
    expect(context.onShowArtifact).not.toHaveBeenCalled();
  });

  it('opens a pull request that the Git tab does not list in the browser', async () => {
    const { openUrl, context, user } = setup([]);
    await user.click(screen.getByRole('link', { name: 'acme/widgets#48' }));
    expect(openUrl).toHaveBeenCalledWith(pr);
    expect(context.onOpenGitItem).not.toHaveBeenCalled();
  });

  it('opens a label from the keyboard with Enter', async () => {
    const { context, user } = setup();
    screen.getByRole('link', { name: 'app.ts' }).focus();
    await user.keyboard('{Enter}');
    expect(context.onOpenFile).toHaveBeenCalledWith('src/app.ts');
  });

  it('shows no label for an artifact that the session no longer has', () => {
    installBridge({});
    render(
      <Phases
        phases={[{ title: 'A', state: 'done', links: [{ kind: 'artifact', artifactId: 99 }] }]}
      />,
    );
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('Phases with the steps of a project plan', () => {
  const linked: Phase = { title: 'Add the button', state: 'doing', stepId: 'step-1' };
  const mixed: Phase = {
    title: 'Small fixes',
    state: 'doing',
    items: [
      { title: 'Wire the click', state: 'doing', stepId: 'step-1' },
      { title: 'Rename a file', state: 'done' },
    ],
  };
  const stepTag = (id: string) => (id === 'step-1' ? 'Step 1' : null);
  const row = (title: string) => screen.getByText(title).closest('li')!;

  it('tags a phase and an item with their own step, and no work without a known step', () => {
    const removed: Phase = { title: 'Old idea', state: 'done', stepId: 'gone' };
    render(<Phases compact phases={[linked, mixed, removed]} stepTag={stepTag} />);
    expect(row('Add the button')).toHaveTextContent('Step 1');
    expect(row('Wire the click')).toHaveTextContent('Step 1');
    expect(row('Rename a file')).not.toHaveTextContent('Step 1');
    expect(row('Old idea')).not.toHaveTextContent('Step 1');
  });

  it('tags an item only when its step is not the step of its phase', () => {
    render(<Phases compact phases={[{ ...mixed, stepId: 'step-1' }]} stepTag={stepTag} />);
    expect(screen.getAllByText('Step 1')).toHaveLength(1);
    expect(row('Wire the click')).not.toHaveTextContent('Step 1');
  });

  describe('with a new report', () => {
    const build = (stepId?: string): Phase => ({
      title: 'Build',
      state: 'done',
      ...(stepId ? { stepId } : {}),
      items: [{ title: `Part of ${stepId ?? 'none'}`, state: 'done' }],
    });
    const toggles = () => screen.getAllByRole('button', { name: /Build/ });
    const opened = () => toggles().map((toggle) => toggle.getAttribute('aria-expanded') === 'true');

    it('keeps a choice with the project step when phases with one title change places', async () => {
      const { rerender } = render(<Phases compact phases={[build('a'), build('b')]} />);
      await userEvent.setup().click(toggles()[0]!);
      rerender(<Phases compact phases={[build('b'), build('a')]} />);
      expect(screen.getByText('Part of a')).toBeVisible();
      expect(screen.queryByText('Part of b')).toBeNull();
    });

    it('keeps the choice and the focus when another phase with the title comes and goes', async () => {
      const { rerender } = render(<Phases compact phases={[build('b')]} />);
      await userEvent.setup().click(toggles()[0]!);
      rerender(<Phases compact phases={[build('a'), build('b')]} />);
      expect(opened()).toEqual([false, true]);
      expect(toggles()[1]).toHaveFocus();
      rerender(<Phases compact phases={[build('b')]} />);
      expect(opened()).toEqual([true]);
      expect(toggles()[0]).toHaveFocus();
    });

    it('keeps the choice and the focus when a phase gets a project step or loses it', async () => {
      const { rerender } = render(<Phases compact phases={[build()]} />);
      await userEvent.setup().click(toggles()[0]!);
      for (const phase of [build('a'), build()]) {
        rerender(<Phases compact phases={[phase]} />);
        expect(opened()).toEqual([true]);
        expect(toggles()[0]).toHaveFocus();
      }
    });

    it('gives no choice or focus to two new phases when either can be the one before', async () => {
      const { rerender } = render(<Phases compact phases={[build('a')]} />);
      await userEvent.setup().click(toggles()[0]!);
      rerender(<Phases compact phases={[build('b')]} />);
      rerender(<Phases compact phases={[build('a'), build('c')]} />);
      expect(opened()).toEqual([false, false]);
      for (const toggle of toggles()) expect(toggle).not.toHaveFocus();
    });

    it('gives a new phase no choice of the phase that had its title and step before', async () => {
      const { rerender } = render(<Phases compact phases={[build()]} />);
      await userEvent.setup().click(toggles()[0]!);
      rerender(<Phases compact phases={[build('a')]} />);
      rerender(<Phases compact phases={[build(), build('a')]} />);
      expect(opened()).toEqual([false, true]);
    });

    const buildItems = (...stepIds: string[]): Phase => ({
      title: 'Build',
      state: 'done',
      items: stepIds.map((stepId) => ({ title: `Part of ${stepId}`, state: 'done', stepId })),
    });

    it('keeps a choice with the project steps of the items when phases change places', async () => {
      const { rerender } = render(<Phases compact phases={[buildItems('a'), buildItems('b')]} />);
      await userEvent.setup().click(toggles()[0]!);
      rerender(<Phases compact phases={[buildItems('b'), buildItems('a')]} />);
      expect(opened()).toEqual([false, true]);
    });

    it('keeps a choice when phases with one title change places and get more items', async () => {
      const { rerender } = render(<Phases compact phases={[buildItems('a'), buildItems('b')]} />);
      await userEvent.setup().click(toggles()[0]!);
      rerender(<Phases compact phases={[buildItems('b', 'c'), buildItems('a', 'd')]} />);
      expect(opened()).toEqual([false, true]);
    });

    it('gives a new phase no choice of a phase that left after it changed its step', async () => {
      const { rerender } = render(<Phases compact phases={[build('a'), tests]} />);
      await userEvent.setup().click(toggles()[0]!);
      rerender(<Phases compact phases={[build('b'), tests]} />);
      rerender(<Phases compact phases={[tests]} />);
      rerender(<Phases compact phases={[build('a'), tests]} />);
      expect(opened()).toEqual([false]);
    });

    it('keeps the choice of a phase that leaves and comes back', async () => {
      const { rerender } = render(<Phases compact phases={[build('a')]} />);
      await userEvent.setup().click(toggles()[0]!);
      rerender(<Phases compact phases={[build('b')]} />);
      rerender(<Phases compact phases={[]} />);
      rerender(<Phases compact phases={[build('b')]} />);
      expect(opened()).toEqual([true]);
    });

    it('keeps the choice of a phase that gets the steps of a phase that left', async () => {
      const { rerender } = render(
        <Phases compact phases={[buildItems('a'), buildItems('a', 'b')]} />,
      );
      await userEvent.setup().click(toggles()[0]!);
      rerender(<Phases compact phases={[buildItems('a')]} />);
      rerender(<Phases compact phases={[buildItems('a', 'b')]} />);
      expect(opened()).toEqual([true]);
      expect(toggles()[0]).toHaveFocus();
    });

    describe('while the list is closed', () => {
      function Side({ phases, shown }: { phases: Phase[]; shown: boolean }) {
        const choices = useState(new Map<string, boolean>());
        return (
          <PhaseChoices value={[...choices, usePhaseKeys(phases)]}>
            {shown && <Phases compact phases={phases} />}
          </PhaseChoices>
        );
      }

      it('keeps each choice with its phase', async () => {
        const { rerender } = render(<Side shown phases={[build('a')]} />);
        await userEvent.setup().click(toggles()[0]!);
        rerender(<Side shown={false} phases={[build('b')]} />);
        rerender(<Side shown phases={[build('a'), build('b')]} />);
        expect(opened()).toEqual([false, true]);
      });

      it('gives a new phase no choice from before a report without phases', async () => {
        const { rerender } = render(<Side shown phases={[build('a')]} />);
        await userEvent.setup().click(toggles()[0]!);
        rerender(<Side shown={false} phases={[]} />);
        rerender(<Side shown phases={[build('b')]} />);
        expect(opened()).toEqual([false]);
      });
    });
  });

  it('dims nothing without a lit step', () => {
    render(<Phases compact phases={[linked, mixed]} stepTag={stepTag} />);
    expect(row('Add the button')).not.toHaveAttribute('data-dimmed');
    expect(row('Rename a file')).not.toHaveAttribute('data-dimmed');
  });
});

describe('Phases with the keyboard', () => {
  it('walks the phase toggles with Down and Up', async () => {
    render(<Phases phases={[tests, frames]} />);
    const user = userEvent.setup();
    const first = screen.getByRole('button', { name: /Fix the flaky tests/ });
    await user.tab();
    expect(first).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: /Window frames/ })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(first).toHaveFocus();
  });

  it('opens a phase with Right and closes it with Left', async () => {
    render(<Phases phases={[tests]} />);
    const user = userEvent.setup();
    const toggle = screen.getByRole('button', { name: /Fix the flaky tests/ });
    await user.tab();
    await user.keyboard('{ArrowRight}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{ArrowLeft}');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });
});
