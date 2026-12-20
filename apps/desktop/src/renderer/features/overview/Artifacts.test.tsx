import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Artifact } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { Artifacts } from './Artifacts.tsx';

const artifacts: Artifact[] = [
  {
    id: 1,
    sessionId: 's',
    kind: 'pr',
    title: '#7 · Add restore',
    url: 'https://github.com/acme/app/pull/7',
    path: null,
    savedCopy: false,
    createdAt: 0,
    pr: {
      state: 'open',
      reviewDecision: 'approved',
      checks: { total: 2, passed: 2, failed: 0, running: 0, failing: [] },
      unresolvedThreads: 2,
      fetchedAt: 0,
      baseRefName: 'main',
      headRefName: 'feat/a',
    },
  },
  {
    id: 2,
    sessionId: 's',
    kind: 'file',
    title: 'plan.md',
    url: null,
    path: '/tmp/plan.md',
    savedCopy: true,
    createdAt: 0,
    pr: null,
  },
  {
    id: 3,
    sessionId: 's',
    kind: 'issue',
    title: 'app #3',
    url: 'https://github.com/acme/app/issues/3',
    path: null,
    savedCopy: false,
    createdAt: 0,
    pr: null,
  },
];

describe('Artifacts', () => {
  it('filters the list by kind', async () => {
    render(<Artifacts artifacts={artifacts} onOpenThreads={vi.fn()} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Files' }));
    expect(screen.getByText('plan.md')).toBeInTheDocument();
    expect(screen.queryByText('#7 · Add restore')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Files' })).toHaveAttribute('aria-pressed', 'true');
  });

  describe('the chosen filter', () => {
    afterEach(() => localStorage.clear());

    it('stays chosen the next time the list shows, for this and other sessions', async () => {
      const first = render(<Artifacts artifacts={artifacts} onOpenThreads={vi.fn()} />);
      await userEvent.setup().click(screen.getByRole('button', { name: 'Issues' }));
      first.unmount();
      render(<Artifacts artifacts={artifacts} onOpenThreads={vi.fn()} />);
      expect(screen.getByRole('button', { name: 'Issues' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(screen.queryByText('plan.md')).not.toBeInTheDocument();
    });

    it('shows all for a session without that kind, and comes back for one that has it', async () => {
      const first = render(<Artifacts artifacts={artifacts} onOpenThreads={vi.fn()} />);
      await userEvent.setup().click(screen.getByRole('button', { name: 'Issues' }));
      first.unmount();
      const other = render(
        <Artifacts
          artifacts={artifacts.filter((item) => item.kind !== 'issue')}
          onOpenThreads={vi.fn()}
        />,
      );
      expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByText('plan.md')).toBeInTheDocument();
      other.unmount();
      render(<Artifacts artifacts={artifacts} onOpenThreads={vi.fn()} />);
      expect(screen.getByRole('button', { name: 'Issues' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });
  });

  it('shows the status of a pull request and opens its unresolved threads', async () => {
    const onOpenThreads = vi.fn();
    render(<Artifacts artifacts={artifacts} onOpenThreads={onOpenThreads} />);
    expect(screen.getByText('Checks pass')).toBeInTheDocument();
    expect(screen.getByText('Approved')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: '2 unresolved threads' }));
    expect(onOpenThreads).toHaveBeenCalledWith('https://github.com/acme/app/pull/7');
  });

  it('explains what appears when the session has no artifacts', () => {
    render(<Artifacts artifacts={[]} onOpenThreads={vi.fn()} />);
    expect(
      screen.getByText(/pull requests, issues and documents of the session appear here/),
    ).toBeInTheDocument();
  });
});

describe('Artifacts with the keyboard', () => {
  it('walks the links and the thread buttons with Down and Up, one Tab stop for the list', async () => {
    render(<Artifacts artifacts={artifacts} onOpenThreads={vi.fn()} />);
    const user = userEvent.setup();
    const links = screen.getAllByRole('link');
    const threads = screen.getByRole('button', { name: /thread/ });
    expect(threads).toHaveAttribute('tabindex', '-1');
    links[0]!.focus();
    await user.keyboard('{ArrowDown}');
    expect(threads).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('link', { name: 'plan.md' })).toHaveFocus();
    await user.keyboard('{ArrowUp}{ArrowUp}');
    await user.keyboard('{ArrowUp}');
    expect(links[0]).toHaveFocus();
  });
});

describe('Artifacts with a request of the agent', () => {
  afterEach(() => {
    localStorage.clear();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });
  const asked = { id: 4, sessionId: 's', artifactIds: [2, 3], note: 'Read the plan.', at: 0 };
  const marked = () =>
    [...document.querySelectorAll('[data-asked]')].map((item) =>
      item.getAttribute('data-artifact'),
    );

  it('shows the note, marks the artifacts and shows one that the filter hides', async () => {
    localStorage.setItem('sessionhub.artifactFilter', 'file');
    render(<Artifacts artifacts={artifacts} onOpenThreads={vi.fn()} asked={asked} />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'The agent asks you to look at these 2 artifacts',
    );
    expect(screen.getByRole('status')).toHaveTextContent('Read the plan.');
    expect(marked()).toEqual(['2', '3']);
    expect(document.body).toHaveFocus();
    expect(localStorage.getItem('sessionhub.artifactFilter')).toBe('file');
  });

  it('remembers opened files and links only for the current request', async () => {
    installBridge({});
    const user = userEvent.setup();
    const list = (id: number) => (
      <Artifacts artifacts={artifacts} onOpenThreads={vi.fn()} asked={{ ...asked, id }} />
    );
    const first = render(list(4));
    await user.click(screen.getByRole('link', { name: 'plan.md' }));
    expect(screen.getByText('Opened').closest('li')).toHaveTextContent('plan.md');
    first.unmount();
    const { rerender } = render(list(4));
    expect(screen.getByText('Opened')).toBeVisible();
    await user.click(screen.getByRole('link', { name: 'app #3' }));
    expect(screen.getAllByText('Opened')).toHaveLength(2);
    expect(marked()).toEqual(['2', '3']);
    rerender(list(5));
    expect(screen.queryByText('Opened')).toBeNull();
  });

  it('remembers a middle-clicked URL and ignores right-clicks and file placeholders', async () => {
    const user = userEvent.setup();
    const list = <Artifacts artifacts={artifacts} onOpenThreads={vi.fn()} asked={asked} />;
    const first = render(list);
    const url = screen.getByRole('link', { name: 'app #3' });
    const file = screen.getByRole('link', { name: 'plan.md' });
    await user.pointer({ target: url, keys: '[MouseRight]' });
    await user.pointer({ target: file, keys: '[MouseMiddle]' });
    expect(screen.queryByText('Opened')).toBeNull();
    await user.pointer({ target: url, keys: '[MouseMiddle]' });
    expect(screen.getByText('Opened').closest('li')).toHaveTextContent('app #3');
    first.unmount();
    render(list);
    expect(screen.getByText('Opened').closest('li')).toHaveTextContent('app #3');
  });

  it('scrolls to the first artifact once the list shows, and not again for the same request', () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function () {
      scrolled.push(this);
    };
    const list = (visible: boolean, request = asked) => (
      <Artifacts artifacts={artifacts} onOpenThreads={vi.fn()} asked={request} visible={visible} />
    );
    const { rerender } = render(list(false));
    expect(scrolled).toEqual([]);
    rerender(list(true));
    rerender(list(false));
    rerender(list(true, { ...asked }));
    expect(scrolled).toEqual([document.querySelector('[data-artifact="2"]')]);
  });

  it('keeps the focus on Mark as read when a new request replaces this one, without its error', async () => {
    installBridge({
      'artifacts.dismissRequest': () => {
        throw new Error('The daemon is gone');
      },
    });
    const list = (request: typeof asked) => (
      <Artifacts artifacts={artifacts} onOpenThreads={vi.fn()} asked={request} />
    );
    const { rerender } = render(list(asked));
    const dismiss = screen.getByRole('button', { name: 'Mark as read' });
    await userEvent.setup().click(dismiss);
    expect(await screen.findByRole('alert')).toHaveTextContent('The daemon is gone');
    dismiss.focus();
    rerender(list({ ...asked, id: 5, note: 'Read this one.' }));
    expect(screen.getByRole('status')).toHaveTextContent('Read this one.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark as read' })).toHaveFocus();
  });

  it('ends the request on Mark as read', async () => {
    const dismissed: unknown[] = [];
    installBridge({
      'artifacts.dismissRequest': (params) => {
        dismissed.push(params);
        return true;
      },
    });
    render(<Artifacts artifacts={artifacts} onOpenThreads={vi.fn()} asked={asked} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Mark as read' }));
    expect(dismissed).toEqual([{ sessionId: 's', requestId: 4 }]);
    expect(screen.getAllByRole('link')[0]).toHaveFocus();
  });
});
