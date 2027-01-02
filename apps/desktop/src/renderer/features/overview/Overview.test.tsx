import { useState } from 'react';
import { TerminalView } from '../terminal/TerminalView.tsx';
import type { SideChoice } from '../terminal/side.ts';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  REVIEW_QUESTION_NOTICE,
  emptyProjectDesign,
  type Overview as OverviewData,
} from '@sessionhub/protocol';
import { issueItem, prItem, waitingComment } from '../../test/git.ts';
import { keys } from '../../api/queries.ts';
import { claimMove } from '../../keys/FocusZones.tsx';
import { installBridge } from '../../test/bridge.ts';
import {
  pendingChange,
  pendingQuestion,
  projectDecision,
  projectView,
  session,
  touch,
} from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { artifact, backupBriefing } from '../../stories/fixtures.ts';
import { Overview } from './Overview.tsx';

const overview = (patch: Partial<OverviewData> = {}): OverviewData => ({
  session: session(),
  status: null,
  lastMessage: null,
  children: [],
  artifacts: [],
  activity: [],
  ...patch,
});

function Workspace({ initial }: { initial: SideChoice | null }) {
  const [side, setSide] = useState(initial);
  return (
    <TerminalView
      session={session()}
      connectionEpoch={1}
      placement={[]}
      onPlacement={vi.fn()}
      side={side}
      onSide={setSide}
      onOpenThreads={vi.fn()}
      overviewPanel={{ onShowSession: vi.fn(), onShowTerminal: vi.fn() }}
    />
  );
}

const show = (initial: SideChoice | null = null) =>
  renderWithQueries(<Workspace initial={initial} />);

describe('Overview', () => {
  it('sends a long choice once by question ID and index while Codex works', async () => {
    const long = 'Include shared servers that already have a read-only copy of the archive. '
      .repeat(5)
      .trim();
    const question = pendingQuestion({ options: ['Dedicated only', long] });
    const choose = vi.fn(() => true);
    installBridge({
      'overview.get': () =>
        overview({
          session: session({ agent: 'codex', state: 'working', pendingQuestions: [question] }),
        }),
      'sessions.choose': choose,
    });
    show();
    const panel = await screen.findByRole('region', { name: 'Needs you' });
    expect(within(panel).getByText('Which servers?')).toBeVisible();
    const buttons = within(panel).getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual([
      'Dedicated only',
      long,
      'Answer in terminal',
    ]);
    await userEvent.dblClick(buttons[1]!);
    expect(choose).toHaveBeenCalledExactlyOnceWith({
      sessionId: 's1',
      questionId: 'item:0',
      option: 1,
    });
  });

  it('keeps questions in order beside a permission and waits for confirmation', async () => {
    const first = pendingQuestion({ status: 'terminal' });
    const second = pendingQuestion({
      id: 'item:1',
      title: 'What time?',
      options: ['Noon', 'Midnight'],
      status: 'sending',
      at: 2,
    });
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            agent: 'codex',
            state: 'needs_you',
            attentionKind: 'permission',
            attention: 'Allow updates?',
            pendingQuestions: [first, second],
          }),
          canAnswerPermission: true,
        }),
    });
    show();
    const panel = await screen.findByRole('region', { name: 'Needs you' });
    expect(within(panel).getByRole('button', { name: 'Allow once' })).toBeVisible();
    expect(panel).toHaveTextContent(
      /Which servers\?.*Dedicated.*Shared.*What time\?.*Noon.*Midnight/,
    );
    expect(within(panel).getByRole('status')).toHaveTextContent(/confirm/i);
    expect(within(panel).queryByRole('button', { name: 'Dedicated' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Midnight' })).toBeNull();
    expect(within(panel).getAllByRole('button', { name: 'Answer in terminal' })).toHaveLength(2);
  });

  it('keeps an unconfirmed question open with a terminal action', async () => {
    installBridge({
      'overview.get': () =>
        overview({ session: session({ pendingQuestions: [pendingQuestion()] }) }),
      'sessions.choose': () => false,
    });
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Shared' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/confirm/i);
    expect(screen.getByText('Which servers?')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Answer in terminal' })).toBeVisible();
  });

  it('lets the owner recheck an unconfirmed Gemini message before retrying', async () => {
    const retry = vi.fn(() => null);
    installBridge({
      'overview.get': () =>
        overview({
          pendingDelivery: {
            id: 'delivery',
            count: 2,
            state: 'uncertain',
            purpose: 'review feedback',
          },
        }),
      'sessions.retryDelivery': retry,
    });
    renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} />);
    const user = userEvent.setup();
    expect(await screen.findByText(/review feedback/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Recheck and retry' }));
    expect(retry).toHaveBeenCalledWith({ sessionId: 's1', id: 'delivery' });
  });
  it('opens the exact Git entry and keeps older questions in this session available', async () => {
    const open = vi.fn();
    const entry = { kind: 'thread' as const, id: 'reply', threadId: 'scan' };
    const waiting = { ...entry, author: null, at: 5, askedAt: 30, question: 'Retry the scan?' };
    installBridge({
      'overview.get': () =>
        overview({
          session: session({ state: 'needs_you', attention: 'Check Git', attentionKind: 'review' }),
        }),
      'git.get': () => ({
        items: [
          prItem(7, { waiting: [{ ...waiting, at: 10, askedAt: 20, question: 'Keep logs?' }] }),
          prItem(8, { waiting: [waiting] }),
          prItem(9, {
            ownerSessionId: 'child',
            waiting: [{ ...waiting, question: 'Child only?' }],
          }),
        ],
        hosts: [],
        threads: [],
      }),
    });
    const user = userEvent.setup();
    renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} onOpenGit={open} />);
    expect(await screen.findByText('Retry the scan?')).toBeVisible();
    expect(screen.queryByText('Check Git')).toBeNull();
    expect(screen.queryByText('Keep logs?')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open review thread' }));
    expect(open).toHaveBeenCalledWith({ key: prItem(8).key, entry });
    await user.click(screen.getByRole('button', { name: /1 more/ }));
    expect(screen.getByText('Keep logs?')).toBeVisible();
    expect(screen.queryByText('Child only?')).toBeNull();
  });

  it('resolves the selected question from the shared request card without opening Git', async () => {
    const resolve = vi.fn(() => null);
    const item = prItem(7, {
      waiting: [{ ...waitingComment(), discussion: true, question: 'Retry?', askedAt: 20 }],
    });
    installBridge({
      'overview.get': () => overview(),
      'git.get': () => ({ items: [item], hosts: [], threads: [] }),
      'git.resolveDiscussion': resolve,
    });
    renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} onOpenGit={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Resolve discussion' }));
    expect(resolve).toHaveBeenCalledWith({ key: item.key, ref: item.waiting[0]!.id, askedAt: 20 });
  });

  it('shows a newer review question before a standalone question and keeps both actionable', async () => {
    const item = prItem(7, { waiting: [{ ...waitingComment(), question: 'Retry?', askedAt: 20 }] });
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            state: 'needs_you',
            attention: 'Continue?',
            attentionKind: 'question',
            attentionOptions: ['Yes', 'No'],
            updatedAt: 25,
          }),
          activity: [
            { id: 2, sessionId: 's2', at: 24, text: 'Continue?', tone: 'attention', kind: 'event' },
            { id: 1, sessionId: 's1', at: 10, text: 'Continue?', tone: 'attention', kind: 'event' },
          ],
        }),
      'git.get': () => ({ items: [item], hosts: [], threads: [] }),
    });
    const { client } = renderWithQueries(
      <Overview sessionId="s1" onShowSession={vi.fn()} onOpenGit={vi.fn()} />,
    );
    expect(await screen.findByRole('button', { name: 'Open comment' })).toBeVisible();
    act(() => {
      client.setQueryData<OverviewData>(
        keys.overview('s1'),
        (data) =>
          data && {
            ...data,
            status: { summary: 'Renamed', phases: [], diagram: null, at: 30 },
            session: { ...data.session, title: 'Renamed', updatedAt: 30 },
          },
      );
    });
    await screen.findByText('Renamed');
    expect(screen.queryByRole('button', { name: 'Yes' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /1 more/ }));
    expect(screen.getByRole('button', { name: 'Yes' })).toBeVisible();
  });

  it('keeps focus on a waiting question when a newer one arrives', async () => {
    const first = prItem(7, { waiting: [{ ...waitingComment(), question: 'Retry?', askedAt: 1 }] });
    const second = prItem(8, { waiting: [{ ...waitingComment(), question: 'Wait?', askedAt: 2 }] });
    installBridge({
      'overview.get': () => overview(),
      'git.get': () => ({ items: [first], hosts: [], threads: [] }),
    });
    const { client } = renderWithQueries(
      <Overview sessionId="s1" onShowSession={vi.fn()} onOpenGit={vi.fn()} />,
    );
    const button = await screen.findByRole('button', { name: 'Open comment' });
    act(() => button.focus());
    act(() => {
      client.setQueryData(keys.git('s1'), { items: [first, second], hosts: [], threads: [] });
    });
    expect(await screen.findByText('Wait?')).toBeVisible();
    expect(button).toHaveFocus();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.queryByText('Retry?')).toBeNull();
  });

  it.each([REVIEW_QUESTION_NOTICE, '1 thing waits for you in the Git tab'])(
    'keeps focus on the Git action when a question replaces "%s"',
    async (attention) => {
      installBridge({
        'overview.get': () =>
          overview({
            session: session({
              state: 'needs_you',
              attentionKind: 'review',
              attention,
            }),
          }),
        'git.get': () => new Promise(() => {}),
      });
      const { client } = renderWithQueries(
        <Overview sessionId="s1" onShowSession={vi.fn()} onOpenGit={vi.fn()} />,
      );
      const link = await screen.findByRole('button', { name: 'Open Git' });
      act(() => link.focus());
      act(() => {
        client.setQueryData(keys.git('s1'), {
          items: [prItem(7, { waiting: [{ ...waitingComment(), question: 'Retry?' }] })],
          hosts: [],
          threads: [],
        });
      });
      expect(await screen.findByRole('button', { name: 'Open comment' })).toHaveFocus();
    },
  );

  it('shows an artifact note even if it matches a collapsed question', async () => {
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            state: 'needs_you',
            attentionKind: 'question',
            attention: 'Check the plan?',
            updatedAt: 1,
          }),
          artifacts: [artifact({ id: 2, title: 'Plan' })],
          artifactRequest: {
            id: 1,
            sessionId: 's1',
            artifactIds: [2],
            at: 1,
            note: 'Check the plan?',
          },
        }),
      'git.get': () => ({
        items: [prItem(7, { waiting: [{ ...waitingComment(), question: 'Retry?', askedAt: 2 }] })],
        hosts: [],
        threads: [],
      }),
    });
    renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} onOpenGit={vi.fn()} />);
    const more = await screen.findByRole('button', { name: /1 more/ });
    expect(screen.getByText('Check the plan?')).toBeVisible();
    await userEvent.click(more);
    expect(screen.getByText('Check the plan?')).toBeVisible();
  });

  it.each(['question', null] as const)(
    'opens a link in a question with attention kind %s',
    async (attentionKind) => {
      const { openUrl } = installBridge({
        'overview.get': () =>
          overview({
            session: session({
              state: 'needs_you',
              attentionKind,
              attention: 'Does [the preview](https://example.com/preview) look right?',
            }),
          }),
      });
      show();
      await userEvent.setup().click(await screen.findByRole('link', { name: 'the preview' }));
      expect(openUrl).toHaveBeenCalledWith('https://example.com/preview');
    },
  );

  it('opens tracked reviews in Git and untracked preview URLs in the browser', async () => {
    const item = prItem(10);
    const url = 'https://github.com/acme/widgets/issues/8#issuecomment-123';
    const open = vi.fn();
    const { openUrl } = installBridge({
      'git.get': () => ({ items: [item, issueItem(8, { url })], hosts: [], threads: [] }),
      'overview.get': () =>
        overview({
          artifacts: [
            artifact({
              id: 1,
              title: 'Review',
              kind: 'pr',
              url: 'https://github.com/Acme/Widgets/pull/10/',
            }),
            artifact({ id: 2, title: 'Preview', url: 'https://example.com/preview' }),
            artifact({
              id: 3,
              title: 'Related issue',
              kind: 'issue',
              url: 'https://github.com/acme/widgets/issues/8',
            }),
            artifact({ id: 5, title: 'Specific comment', kind: 'issue', url }),
          ],
          artifactRequest: {
            id: 2,
            sessionId: 's1',
            artifactIds: [1, 2, 3, 4, 5],
            at: 1,
            note: 'Check the result.',
          },
        }),
    });
    const user = userEvent.setup();
    renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} onOpenGit={open} />);
    const request = within(await screen.findByRole('region', { name: 'Needs you' }));
    expect(request.getByText('This item is no longer available.')).toBeVisible();
    await user.click(request.getByRole('button', { name: 'Review' }));
    expect(open).toHaveBeenCalledWith({ url: item.url });
    await user.click(request.getByRole('button', { name: 'Preview' }));
    expect(openUrl).toHaveBeenCalledWith('https://example.com/preview');
    await user.click(request.getByRole('button', { name: 'Related issue' }));
    expect(openUrl).toHaveBeenCalledWith('https://github.com/acme/widgets/issues/8');
    await user.click(request.getByRole('button', { name: 'Specific comment' }));
    expect(openUrl).toHaveBeenCalledWith(url);
  });

  it('offers the Git tab when a review no longer has a matching entry', async () => {
    const open = vi.fn();
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            state: 'needs_you',
            attention: REVIEW_QUESTION_NOTICE,
            attentionKind: 'review',
          }),
        }),
      'git.get': () => ({
        items: [prItem(8, { waiting: [waitingComment()] })],
        hosts: [],
        threads: [],
      }),
    });
    renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} onOpenGit={open} />);
    expect(screen.queryByRole('button', { name: 'Open comment' })).toBeNull();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Open Git' }));
    expect(open).toHaveBeenCalledWith({});
    expect(screen.getByText('The review question isn’t listed here.')).toBeVisible();
  });

  it('shows why an answer to a permission prompt failed', async () => {
    installBridge({
      'overview.get': () =>
        overview({ session: session({ state: 'needs_you', attention: 'Wants to run make' }) }),
      'sessions.answer': () => {
        throw new Error('The session ended');
      },
    });
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Allow once' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The session ended');
  });

  it('offers the answer options of a question as buttons, and sends the one picked', async () => {
    const choose = vi.fn(() => true);
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            state: 'needs_you',
            attention: 'Merge it?',
            attentionKind: 'question',
            attentionOptions: ['Merge now', 'Wait for CI'],
            questionId: 'original',
          }),
        }),
      'sessions.choose': choose,
    });
    show();
    const panel = await screen.findByRole('region', { name: 'Needs you' });
    expect(
      within(panel)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Merge now', 'Wait for CI']);
    await userEvent.setup().click(within(panel).getByRole('button', { name: 'Wait for CI' }));
    expect(choose).toHaveBeenCalledWith({ sessionId: 's1', option: 1, questionId: 'original' });
  });

  it('says so when the question is gone and the option did nothing', async () => {
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            state: 'needs_you',
            attention: 'Merge it?',
            attentionKind: 'question',
            attentionOptions: ['Approve', 'Deny'],
          }),
        }),
      'sessions.choose': () => false,
    });
    const { client } = show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The question is gone, or the agent is not running. Answer in the terminal.',
    );
    act(() => {
      client.setQueryData<OverviewData>(
        keys.overview('s1'),
        (data) =>
          data && {
            ...data,
            activity: [
              {
                id: 5,
                sessionId: 's1',
                text: 'Merge it?',
                at: 5,
                tone: 'attention',
                kind: 'event',
              },
            ],
          },
      );
    });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByRole('button', { name: 'Approve' })).toBeVisible();
  });

  it('shows no buttons for a question without answer options', async () => {
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            state: 'needs_you',
            attention: 'What should the new name be?',
            attentionKind: 'question',
          }),
        }),
    });
    show();
    const panel = await screen.findByRole('region', { name: 'Needs you' });
    expect(within(panel).queryAllByRole('button')).toEqual([]);
  });

  it('shows what a waiting session waits on, and for how long', async () => {
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            state: 'waiting',
            attention: 'CI on #120',
            waitingSince: Date.now() - 12 * 60 * 1000,
          }),
        }),
    });
    show();
    expect(await screen.findByRole('region', { name: 'Waiting' })).toHaveTextContent(
      'Waiting on CI on #120 for 12m. The agent wakes up when it finishes.',
    );
    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull();
  });

  it('keeps the report of an idle turn visible alongside a pending question', async () => {
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            state: 'idle',
            done: {
              delivered: [],
              leftOut: [],
              summary: 'All changes ready.',
              at: 1,
              clearedAt: null,
            },
            pendingQuestions: [pendingQuestion()],
          }),
        }),
    });
    show();
    expect(await screen.findByText('Which servers?')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Done' })).toHaveTextContent('All changes ready.');
  });

  it('shows the Done card with what was delivered, what was left out, and the summary', async () => {
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            state: 'idle',
            done: {
              delivered: [
                {
                  item: 'Retry failed restores',
                  delivered: 'Restores retry 3 times',
                  links: [{ kind: 'pr', url: 'https://github.com/acme/w/pull/12', number: 12 }],
                },
              ],
              leftOut: [{ item: 'Docs', reason: 'Moved to issue #180' }],
              summary: 'Restores retry now.',
              at: 1,
              clearedAt: null,
            },
          }),
        }),
    });
    show();
    const card = await screen.findByRole('region', { name: 'Done' });
    expect(card).toHaveTextContent('Retry failed restores');
    expect(card).toHaveTextContent('Restores retry 3 times');
    expect(within(card).getByText('acme/w#12')).toBeInTheDocument();
    expect(card).toHaveTextContent('Docs');
    expect(card).toHaveTextContent('Moved to issue #180');
    expect(card).toHaveTextContent('Restores retry now.');
  });

  it('shows what changed for the project, and links only a decision that still waits', async () => {
    const waits = projectDecision({ id: '002', status: 'pending' });
    installBridge({
      // The session moved to p2 after its report. Both projects hold a decision 002.
      'projects.get': () =>
        projectView({
          design: {
            ...emptyProjectDesign(),
            decisions: [projectDecision({ id: '001', status: 'accepted' }), waits],
          },
        }),
      'overview.get': () =>
        overview({
          session: session({
            state: 'idle',
            projectId: 'p2',
            done: {
              delivered: [],
              leftOut: [],
              projectReview: {
                projectId: 'p1',
                answers: [
                  {
                    item: 'Section "Format"',
                    answer: 'updated',
                    note: 'JSON now',
                    decisionId: '002',
                  },
                  {
                    item: 'Section "Limits"',
                    answer: 'updated',
                    note: 'No limit',
                    decisionId: '001',
                  },
                  { item: 'Step "Guide"', answer: 'unchanged', note: 'Same command' },
                ],
              },
              summary: 'Done.',
              at: 1,
              clearedAt: null,
            },
          }),
        }),
    });
    const onOpenProject = vi.fn();
    renderWithQueries(
      <Overview sessionId="s1" onShowSession={vi.fn()} onOpenProject={onOpenProject} />,
    );
    const card = await screen.findByRole('region', { name: 'Done' });
    const link = await within(card).findByRole('button', { name: 'Decision 002 waits for you' });
    expect(card).toHaveTextContent('Section "Format"Updated · JSON now');
    expect(card).toHaveTextContent('Step "Guide"Unchanged · Same command');
    expect(within(card).getAllByRole('button')).toEqual([link]);
    await userEvent.click(link);
    expect(onOpenProject).toHaveBeenCalledWith('p1', {
      kind: 'decision',
      decisionId: '002',
      revision: waits.revision,
    });
  });

  it('shows no Done card while the session works on a new turn', async () => {
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            state: 'working',
            done: { delivered: [], leftOut: [], summary: 'Old.', at: 1, clearedAt: null },
          }),
        }),
    });
    show();
    await screen.findByRole('region', { name: 'Summary' });
    expect(screen.queryByRole('region', { name: 'Done' })).toBeNull();
  });

  it('shows a terminal-only permission wait without answer buttons', async () => {
    installBridge({
      'overview.get': () =>
        overview({
          canAnswerPermission: false,
          session: session({
            agent: 'work',
            state: 'needs_you',
            attention: 'Wants to run make',
            attentionKind: 'permission',
          }),
        }),
    });
    show();
    expect(await screen.findByText('Wants to run make')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('offers Allow and Deny for a permission prompt, whatever its text', async () => {
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            state: 'needs_you',
            attention: 'Edit retry.go',
            attentionKind: 'permission',
          }),
        }),
    });
    show();
    expect(await screen.findByRole('button', { name: 'Allow once' })).toBeInTheDocument();
  });

  it('offers no Allow or Deny for a review request, even one that starts with "Wants to"', async () => {
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            state: 'needs_you',
            attention: 'Wants to merge: a reviewer approved',
            attentionKind: 'review',
          }),
        }),
    });
    show();
    expect(await screen.findByText('Wants to merge: a reviewer approved')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow once' })).not.toBeInTheDocument();
  });

  it('says so when the prompt is gone and the answer did nothing', async () => {
    installBridge({
      'overview.get': () =>
        overview({ session: session({ state: 'needs_you', attention: 'Wants to run make' }) }),
      'sessions.answer': () => false,
    });
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Deny' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The prompt is gone');
  });

  it('drops the error of an answer when a new prompt comes', async () => {
    installBridge({
      'overview.get': () =>
        overview({ session: session({ state: 'needs_you', attention: 'Wants to run make' }) }),
      'sessions.answer': () => false,
    });
    const { client } = show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Deny' }));
    await screen.findByRole('alert');
    act(() =>
      client.setQueryData(
        keys.overview('s1'),
        overview({ session: session({ state: 'needs_you', attention: 'Wants to run tests' }) }),
      ),
    );
    expect(await screen.findByText('Wants to run tests')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('drops the error of an answer when the same prompt comes again after the session went on', async () => {
    const asking = overview({
      session: session({ state: 'needs_you', attention: 'Wants to run make' }),
    });
    installBridge({ 'overview.get': () => asking, 'sessions.answer': () => false });
    const { client } = show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Deny' }));
    await screen.findByRole('alert');
    const working = session({ state: 'working', attention: 'Wants to run make' });
    act(() => client.setQueryData(keys.overview('s1'), overview({ session: working })));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Deny' })).not.toBeInTheDocument(),
    );
    act(() => client.setQueryData(keys.overview('s1'), asking));
    expect(await screen.findByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  describe('summary age', () => {
    afterEach(() => vi.useRealTimers());

    it('says "just now" for a fresh report, and counts up while it shows', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      installBridge({
        'overview.get': () =>
          overview({
            status: { summary: 'Added retries', phases: [], diagram: null, at: Date.now() },
          }),
      });
      show();
      expect(await screen.findByText('· reported just now')).toBeInTheDocument();
      await act(async () => vi.advanceTimersByTime(5 * 60_000));
      expect(screen.getByText('· reported 5m ago')).toBeInTheDocument();
    });
  });

  describe('side panel', () => {
    afterEach(() => localStorage.clear());

    const withLists = () =>
      overview({
        artifacts: [
          {
            id: 1,
            sessionId: 's1',
            kind: 'pr',
            title: 'Fix the restore',
            url: 'https://github.com/test/widgets-api/pull/7',
            path: null,
            pr: null,
            savedCopy: false,
            createdAt: 1000,
          },
        ],
        activity: [
          { id: 1, sessionId: 's1', at: 1000, text: 'fix it', tone: 'info', kind: 'message' },
        ],
      });

    describe('the keyboard', () => {
      const move = (step: 'up' | 'down' | 'left' | 'right') => {
        let claimed = false;
        act(() => {
          claimed = claimMove(document.activeElement!, step);
        });
        return claimed;
      };
      const tab = (name: RegExp) => screen.getByRole('tab', { name });
      const summary = () =>
        screen.getByRole('region', { name: 'Summary' }).parentElement as HTMLElement;
      const ready = async () => {
        installBridge({ 'overview.get': () => withLists(), 'worktrees.list': () => [] });
        show();
        await screen.findByText('Fix the restore');
      };

      it('moves from the summary to the open tab of the side panel and back with Shift and an arrow', async () => {
        await ready();
        act(() => summary().focus());
        expect(move('right')).toBe(true);
        expect(tab(/Repositories/)).toHaveFocus();
        expect(move('left')).toBe(true);
        expect(summary()).toHaveFocus();
      });

      it('opens the tab next to it with the left and right arrows', async () => {
        await ready();
        act(() => tab(/Repositories/).focus());
        const user = userEvent.setup();
        await user.keyboard('{ArrowRight}');
        expect(tab(/Activity/)).toHaveFocus();
        expect(tab(/Activity/)).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByText('fix it')).toBeInTheDocument();
        await user.keyboard('{ArrowRight}{ArrowRight}');
        expect(tab(/Worktrees/)).toHaveFocus();
        await user.keyboard('{ArrowLeft}');
        expect(tab(/Activity/)).toHaveAttribute('aria-selected', 'true');
      });

      it('moves from the tabs into the list and back with Shift and an arrow, and leaves the rest to the window', async () => {
        await ready();
        act(() => tab(/Repositories/).focus());
        expect(move('down')).toBe(true);
        expect(screen.getByRole('region', { name: 'Repositories' })).toContainElement(
          document.activeElement as HTMLElement,
        );
        expect(move('down')).toBe(false);
        expect(move('up')).toBe(true);
        expect(tab(/Repositories/)).toHaveFocus();
        expect(move('up')).toBe(false);
        expect(move('right')).toBe(false);
      });

      it('lets only the open tab take the Tab key, so Tab goes from it into the list', async () => {
        await ready();
        expect(tab(/Repositories/)).toHaveAttribute('tabindex', '0');
        expect(tab(/Activity/)).toHaveAttribute('tabindex', '-1');
      });
    });

    it('focuses a repository artifact from a phase when Git is unavailable', async () => {
      installBridge({
        'overview.get': () => ({
          ...withLists(),
          artifacts: [
            {
              ...withLists().artifacts[0]!,
              listed: false,
              url: 'https://gitlab.com/test/widgets-api/-/merge_requests/7',
            },
          ],
          status: {
            summary: 'Progress',
            phases: [
              { title: 'Build', state: 'doing', links: [{ kind: 'artifact', artifactId: 1 }] },
            ],
            diagram: null,
            at: 1,
          },
        }),
      });
      show({ side: 'activity', request: null });
      await userEvent.click(await screen.findByRole('link', { name: /Fix the restore/ }));
      const region = await screen.findByRole('region', { name: 'Repositories' });
      expect(within(region).getByRole('link', { name: /PR #7/ })).toHaveFocus();
    });

    it('shows the artifact of a phase link in its tab, past a filter that hides it, and keeps the stored choices', async () => {
      localStorage.setItem('sessionhub.artifactFilter', 'pr');
      const plan = {
        ...withLists().artifacts[0]!,
        id: 2,
        kind: 'claude' as const,
        title: 'Plan',
        url: 'https://example.com/a/2',
      };
      const issue = {
        ...plan,
        id: 3,
        kind: 'issue' as const,
        title: 'Bug',
        url: 'https://github.com/test/widgets-api/issues/3',
      };
      installBridge({
        'overview.get': () => ({
          ...withLists(),
          artifacts: [...withLists().artifacts, plan, issue],
          status: {
            summary: 'Planning.',
            phases: [
              { title: 'Plan', state: 'doing', links: [{ kind: 'artifact', artifactId: 2 }] },
            ],
            diagram: null,
            at: 1000,
          },
        }),
      });
      show({ side: 'activity', request: null });
      const label = await screen.findByRole('link', { name: 'Plan' });
      await userEvent.setup().click(label);
      expect(screen.getByRole('tab', { name: /Artifacts/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await waitFor(() =>
        expect(
          within(screen.getByRole('region', { name: 'Artifacts' })).getByRole('link', {
            name: 'Plan',
          }),
        ).toHaveFocus(),
      );
      expect(localStorage.getItem('sessionhub.artifactFilter')).toBe('pr');
    });

    it('shows a PR in Repositories without an Artifacts tab when Git is unavailable', async () => {
      installBridge({ 'overview.get': () => withLists() });
      show();
      expect(await screen.findByText('Fix the restore')).toBeInTheDocument();
      expect(screen.queryByRole('tab', { name: /Artifacts/ })).toBeNull();
      expect(screen.getByRole('tab', { name: 'Repositories' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(screen.queryByText('fix it')).not.toBeInTheDocument();
    });

    it("shows Activity and restores a session's selected tab", async () => {
      installBridge({ 'overview.get': () => withLists() });
      const first = show();
      await userEvent.setup().click(await screen.findByRole('tab', { name: 'Activity' }));
      expect(screen.getByText('fix it')).toBeInTheDocument();
      expect(screen.queryByText('Fix the restore')).not.toBeInTheDocument();
      first.unmount();
      show({ side: 'activity', request: null });
      expect(await screen.findByText('fix it')).toBeInTheDocument();
    });

    it('opens the artifacts for a request of the agent, and marks their tab on another one', async () => {
      installBridge({ 'overview.get': () => ({ ...withLists(), artifactRequest }) });
      show();
      expect(await screen.findByRole('status')).toHaveTextContent('Look.');
      await userEvent.setup().click(screen.getByRole('tab', { name: /Activity/ }));
      expect(screen.getByRole('img', { name: 'The agent asks you to look' })).toBeInTheDocument();
    });

    const artifactRequest = { id: 1, sessionId: 's1', artifactIds: [1], note: 'Look.', at: 1 };

    it('does not open the artifacts again for a request that it opened before', async () => {
      installBridge({ 'overview.get': () => ({ ...withLists(), artifactRequest }) });
      show({ side: 'activity', request: 1 });
      expect(await screen.findByText('fix it')).toBeInTheDocument();
      expect(screen.getByRole('img', { name: 'The agent asks you to look' })).toBeInTheDocument();
    });

    it('keeps the panel that the owner works in when a request comes', async () => {
      let current: OverviewData = withLists();
      installBridge({ 'overview.get': () => current });
      const { client } = show();
      const worktrees = await screen.findByRole('tab', { name: 'Worktrees' });
      await userEvent.setup().click(worktrees);
      current = { ...withLists(), artifactRequest };
      await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
      expect(
        await screen.findByRole('img', { name: 'The agent asks you to look' }),
      ).toBeInTheDocument();
      expect(worktrees).toHaveFocus();
      expect(worktrees).toHaveAttribute('aria-selected', 'true');
    });

    it('does not go back to the artifact of a phase link when a request comes later', async () => {
      const status: OverviewData['status'] = {
        summary: 'Working on it.',
        phases: [
          {
            title: 'Release',
            state: 'doing',
            links: [{ kind: 'artifact', artifactId: 1 }],
          },
        ],
        diagram: null,
        at: 1,
      };
      let current: OverviewData = { ...withLists(), status };
      installBridge({ 'overview.get': () => current });
      const { client } = show();
      const user = userEvent.setup();
      const [label] = await screen.findAllByRole('link', { name: 'Fix the restore' });
      await user.click(label!);
      expect(document.querySelector('[data-artifact="1"] a')).toHaveFocus();
      await user.click(screen.getByRole('tab', { name: 'Activity' }));
      act(() => (document.activeElement as HTMLElement).blur());
      current = { ...current, artifactRequest };
      await act(() => client.invalidateQueries({ queryKey: keys.overview('s1') }));
      expect(await screen.findByRole('status')).toHaveTextContent('Look.');
      expect(document.body).toHaveFocus();
    });

    it('shows the worktrees of the session on their tab, with their number', async () => {
      installBridge({
        'overview.get': () => withLists(),
        'worktrees.list': ({ sessionId }) => [
          {
            path: '/w/feat-a',
            name: 'feat-a',
            branch: 'feat/a',
            repo: 'widgets',
            sessionId,
            createdAt: 1,
            state: 'no_pr',
            reason: 'No pull request has this branch.',
            pullRequest: null,
            mainCheckout: '/w',
            rootOf: [],
          },
        ],
      });
      show();
      await userEvent.setup().click(await screen.findByRole('tab', { name: 'Worktrees 1' }));
      expect(screen.getByText('No pull request has this branch.')).toBeInTheDocument();
      expect(screen.queryByText('Fix the restore')).not.toBeInTheDocument();
    });
  });
});

describe('Overview of a project session', () => {
  const own = pendingChange({ id: 'c1', requestedBy: 's1', reason: 'Scope cut' });
  const other = pendingChange({
    id: 'c2',
    requestedBy: 's9',
    touches: [touch({ stepTitle: 'Import', sessionTitle: 'Import (Ana)' })],
  });

  it('shows the plan changes that this session asked, with Confirm and Drop', async () => {
    const dropChange = vi.fn(() => null);
    installBridge({
      'overview.get': () => overview({ session: session({ projectId: 'p1' }) }),
      'projects.get': () => projectView({ pending: [own, other] }),
      'projects.dropChange': dropChange,
    });
    show();
    const waiting = await screen.findByRole('region', { name: 'Plan changes that wait for you' });
    expect(
      within(waiting).getByText(
        'Step "Export command" is held by Export (Sam). It is doing: 2 of 3 phases done.',
      ),
    ).toBeInTheDocument();
    expect(within(waiting).queryByText(/Import \(Ana\)/)).not.toBeInTheDocument();
    expect(within(waiting).getByRole('button', { name: 'Confirm' })).toBeInTheDocument();
    await userEvent.setup().click(within(waiting).getByRole('button', { name: 'Drop' }));
    expect(dropChange).toHaveBeenCalledWith({ changeId: 'c1' });
  });

  it('keeps Shift Left and Right between the main column and the side panel with a plan change', async () => {
    installBridge({
      'overview.get': () => overview({ session: session({ projectId: 'p1' }) }),
      'projects.get': () => projectView({ pending: [own] }),
    });
    show();
    const waiting = await screen.findByRole('region', { name: 'Plan changes that wait for you' });
    const main = waiting.closest<HTMLElement>('[data-main-scroller]')!;
    act(() => main.focus());
    let claimed = false;
    act(() => {
      claimed = claimMove(document.activeElement!, 'right');
    });
    expect(claimed).toBe(true);
    expect(main).not.toContainElement(document.activeElement as HTMLElement);
    act(() => {
      claimMove(document.activeElement!, 'left');
    });
    expect(main).toHaveFocus();
  });

  it('shows no plan change that another session asked', async () => {
    installBridge({
      'overview.get': () =>
        overview({
          session: session({ projectId: 'p1' }),
          status: { summary: 'Working on it', phases: [], diagram: null, at: 0 },
        }),
      'projects.get': () => projectView({ pending: [other] }),
    });
    show();
    await screen.findByText('Working on it');
    expect(
      screen.queryByRole('region', { name: 'Plan changes that wait for you' }),
    ).not.toBeInTheDocument();
  });

  it('reads no project for a session outside a project', async () => {
    const { request } = installBridge({
      'overview.get': () =>
        overview({ status: { summary: 'Working on it', phases: [], diagram: null, at: 0 } }),
    });
    show();
    await screen.findByText('Working on it');
    expect(request.mock.calls.map(([method]) => method)).not.toContain('projects.get');
  });
});

describe('Overview of a review session', () => {
  const reviewed = overview({
    status: {
      summary: 'Checks a backup before a restore uses it.',
      phases: [{ title: 'Review #6505', state: 'doing' }],
      diagram: null,
      briefing: backupBriefing,
      at: 1,
    },
  });

  it('shows the briefing after the summary and before the phases', async () => {
    installBridge({ 'overview.get': () => reviewed });
    renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} />);
    const briefing = await screen.findByRole('region', { name: 'Briefing' });
    const summary = screen.getByRole('region', { name: 'Summary' });
    const phases = screen.getByRole('region', { name: 'Phases' });
    expect(summary.compareDocumentPosition(briefing)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(briefing.compareDocumentPosition(phases)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('opens the first changed line of a point in the review', async () => {
    installBridge({ 'overview.get': () => reviewed });
    const onOpenFile = vi.fn();
    renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} onOpenFile={onOpenFile} />);
    const [first] = await screen.findAllByRole('button', { name: 'Show the change' });
    await userEvent.setup().click(first!);
    expect(onOpenFile).toHaveBeenCalledWith('pkg/backup/restore.go', 104);
  });

  it('shows no briefing for a session that reports none', async () => {
    installBridge({
      'overview.get': () => overview({ status: { ...reviewed.status!, briefing: null } }),
    });
    renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} />);
    await screen.findByRole('region', { name: 'Summary' });
    expect(screen.queryByRole('region', { name: 'Briefing' })).toBeNull();
  });

  const review = { slug: 'acme/api', number: 7, title: 'Renew the lease', author: 'sam' };
  const loading = /The agent is reading the pull request/;

  it.each(['starting', 'working'] as const)(
    'shows that the overview is on its way while the session is %s, not the notes of the agent',
    async (state) => {
      installBridge({
        'overview.get': () =>
          overview({ session: session({ state, review }), lastMessage: 'I load the skill first.' }),
      });
      renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} />);
      expect(await screen.findByRole('status')).toHaveTextContent(loading);
      expect(screen.queryByText('I load the skill first.')).toBeNull();
    },
  );

  it('shows the last message when the agent stopped without a report', async () => {
    installBridge({
      'overview.get': () =>
        overview({
          session: session({ state: 'idle', review }),
          lastMessage: 'I cannot read the pull request.',
        }),
    });
    renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} />);
    expect(await screen.findByText('I cannot read the pull request.')).toBeVisible();
    expect(screen.queryByText(loading)).toBeNull();
  });

  it('keeps the report on the page while the agent works on a later question', async () => {
    installBridge({
      'overview.get': () => ({ ...reviewed, session: session({ state: 'working', review }) }),
    });
    renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} />);
    expect(await screen.findByText('Checks a backup before a restore uses it.')).toBeVisible();
    expect(screen.queryByText(loading)).toBeNull();
  });

  it('promises no overview for a working session that reviews no pull request', async () => {
    installBridge({ 'overview.get': () => overview({ session: session({ state: 'working' }) }) });
    renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} />);
    expect(
      await screen.findByText('The session reports a summary here when a turn ends.'),
    ).toBeVisible();
    expect(screen.queryByText(loading)).toBeNull();
  });
});
