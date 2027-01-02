import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useState, type ReactNode, type Ref } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defaultConfig,
  REVIEW_QUESTION_NOTICE,
  type Artifact,
  type ArtifactRequest,
  type Overview,
  type Phase,
  type ProjectView,
  type SessionState,
  type Terminal,
} from '@sessionhub/protocol';
import { prItem, waitingComment } from '../../test/git.ts';
import { keys } from '../../api/queries.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { FocusZonesProvider, useZoneRegistry } from '../../keys/FocusZones.tsx';
import { installBridge } from '../../test/bridge.ts';
import { pendingQuestion, session } from '../../test/fixtures.ts';
import { artifact } from '../../stories/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { reviewView } from '../../test/reviews.ts';
import { SubmitBar } from '../reviews/SubmitBar.tsx';
import { MoreMenu } from '../session/MoreMenu.tsx';
import type { Placement } from './placement.ts';
import type { SideChoice } from './side.ts';
import { SpeechContext } from '../speech/useSpeech.tsx';
import { TerminalView, type SideActions } from './TerminalView.tsx';

/** What the agent shows in full-screen mode or normal scrollback. */
const agentScreen = vi.hoisted(() => ({
  rows: [] as string[],
  type: 'alternate',
  scrollToLine: vi.fn(),
  scrollToBottom: vi.fn(),
}));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    buffer = {
      active: {
        get type() {
          return agentScreen.type;
        },
        get length() {
          return agentScreen.rows.length;
        },
        viewportY: 0,
        baseY: 0,
        cursorY: 0,
        getLine: (y: number) => ({
          translateToString: () => agentScreen.rows[y],
          getCell: () => ({ isBgDefault: () => true }),
        }),
      },
      onBufferChange() {},
    };
    scrollToLine = agentScreen.scrollToLine;
    scrollToBottom = agentScreen.scrollToBottom;
    get rows() {
      return agentScreen.rows.length;
    }
    parsed = () => {};
    onWriteParsed(listener: () => void) {
      this.parsed = listener;
      return { dispose() {} };
    }
    rendered = () => {};
    onRender(listener: () => void) {
      this.rendered = listener;
    }
    loadAddon() {}
    textarea: HTMLTextAreaElement | null = null;
    rowsElement = document.createElement('div');
    open(element: HTMLElement) {
      const screen = document.createElement('div');
      screen.className = 'xterm-screen';
      this.rowsElement.className = 'xterm-rows';
      screen.append(this.rowsElement);
      element.append(screen);
      this.textarea = document.createElement('textarea');
      this.textarea.className = 'xterm-helper-textarea';
      element.append(this.textarea);
    }
    attachCustomKeyEventHandler() {}
    registerLinkProvider() {
      return { dispose() {} };
    }
    onData() {}
    onResize() {}
    focus() {
      if (!this.textarea?.closest('[hidden]')) this.textarea?.focus();
    }
    hasSelection() {
      return false;
    }
    write() {
      this.parsed();
      // A hidden terminal can parse its saved output before xterm creates the rows.
      this.rowsElement.replaceChildren();
      for (const text of agentScreen.rows) {
        const row = document.createElement('div');
        row.textContent = text;
        this.rowsElement.append(row);
      }
      this.rendered();
    }
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

const terminal = (patch: Partial<Terminal>): Terminal => ({
  id: 'agent',
  sessionId: 's1',
  kind: 'agent',
  title: 'claude',
  cwd: '/work/widgets-api',
  alive: true,
  ...patch,
});
const shell = (number: number) =>
  terminal({ id: `sh${number}`, kind: 'shell', title: `Shell ${number}` });

function Harness({
  projectId = null,
  profile,
  detached = false,
  conversationId = null,
  unconfirmed = false,
  sideActions,
  visible = true,
  state = 'idle',
}: {
  projectId?: string | null;
  profile?: string;
  detached?: boolean;
  conversationId?: string | null;
  unconfirmed?: boolean;
  state?: SessionState;
  sideActions?: Ref<SideActions>;
  visible?: boolean;
}) {
  const zones = useZoneRegistry();
  const [placement, setPlacement] = useState<Placement>([]);
  const [side, setSide] = useState<SideChoice | null>(null);
  return (
    <FocusZonesProvider value={zones}>
      <TerminalView
        session={session({
          state,
          projectId,
          agentSessionId: conversationId,
          ...(detached && { needsReopen: true, agentSessionId: 'original' }),
          ...(unconfirmed && { needsReopen: true, geminiUnconfirmed: true }),
          ...(profile ? { agent: profile, hooksSeen: false } : {}),
        })}
        connectionEpoch={1}
        placement={placement}
        onPlacement={setPlacement}
        side={side}
        onSide={setSide}
        onOpenThreads={() => {}}
        sideActions={sideActions}
        visible={visible}
      />
    </FocusZonesProvider>
  );
}

function MenuHarness() {
  const [open, setOpen] = useState(false);
  return (
    <MoreMenu
      items={[{ id: 'rename', label: 'Rename', keys: '', onSelect: () => {} }]}
      open={open}
      onOpenChange={setOpen}
    />
  );
}

const twoPhases: Phase[] = [
  { title: 'Plan the change', state: 'done' },
  { title: 'Build the column', state: 'doing' },
];
/** The answers of the bridge for a session with the phases and the artifacts given. */
const withPhases = (phases: Phase[], artifacts: Artifact[] = []) => ({
  'overview.get': (): Overview => ({
    session: session(),
    status: { summary: 'Working', phases, diagram: null, at: Date.now() },
    lastMessage: null,
    children: [],
    artifacts,
    activity: [
      { id: 1, sessionId: 's1', at: 1000, text: 'Fix the restore', tone: 'info', kind: 'message' },
    ],
  }),
  'git.get': () => ({ items: [], hosts: [], threads: [] }),
});

function setup(shells: number, shellRows?: number, phases: Phase[] = []) {
  const config = defaultConfig();
  if (shellRows) config.terminal.shellRows = shellRows;
  const bridge = installBridge({
    ...(phases.length > 0 ? withPhases(phases) : {}),
    'config.get': () => config,
    'terminals.list': () => [
      terminal({}),
      ...Array.from({ length: shells }, (_, index) => shell(index + 1)),
    ],
    'terminals.attach': () => ({ buffer: '', end: 0 }),
    'terminals.detach': () => null,
    'terminals.resize': () => null,
    'terminals.close': () => null,
  });
  return { ...bridge, ...renderWithQueries(<Harness />) };
}

/** Renders the view with the shells given open, and closes a shell on terminals.close. */
function setupClosable(shells: number[], phases: Phase[] = []) {
  let open = shells;
  installBridge({
    ...(phases.length > 0 ? withPhases(phases) : {}),
    'config.get': () => defaultConfig(),
    'terminals.list': () => [terminal({}), ...open.map(shell)],
    'terminals.attach': () => ({ buffer: '', end: 0 }),
    'terminals.detach': () => null,
    'terminals.resize': () => null,
    'terminals.close': ({ terminalId }) => {
      open = open.filter((number) => `sh${number}` !== terminalId);
      return null;
    },
  });
  const rendered = renderWithQueries(<Harness />);
  return { ...rendered, isOpen: (number: number) => open.includes(number) };
}

const rows = () => screen.findAllByRole('region', { name: 'Shell' });
const tabNames = (row: HTMLElement) =>
  within(row)
    .queryAllByRole('tab')
    .map((tab) => tab.textContent);
const selectedTab = (row: HTMLElement) =>
  within(row)
    .getAllByRole('tab')
    .find((tab) => tab.getAttribute('aria-selected') === 'true')?.textContent;
const visibleTextarea = (region: HTMLElement) =>
  [...region.querySelectorAll<HTMLElement>('.xterm-helper-textarea')].find(
    (textarea) => !textarea.closest('[hidden]'),
  )!;
const pressTabKey = (target: HTMLElement, code: 'PageDown' | 'PageUp') =>
  fireEvent.keyDown(target, { key: code, code, ctrlKey: true });
const agentRegion = () => screen.getByRole('region', { name: 'Agent terminal' });

beforeEach(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(1000);
});
afterEach(() => {
  agentScreen.rows = [];
  agentScreen.type = 'alternate';
  agentScreen.scrollToLine.mockClear();
  agentScreen.scrollToBottom.mockClear();
  vi.restoreAllMocks();
  localStorage.clear();
});

it('keeps a short Claude conversation at the bottom without moving the shell', async () => {
  agentScreen.type = 'normal';
  agentScreen.rows = ['❯\u00a0', 'footer', '', ''];
  setup(1);
  const shell = await screen.findByRole('group', { name: 'Shells' });
  const terminal = (region: HTMLElement) => region.querySelector<HTMLElement>('.xterm-screen')!;
  await waitFor(() => expect(terminal(agentRegion()).style.translate).toBe('0px 50%'));
  expect(terminal(shell).style.translate).toBe('');
});

it.each([
  ['  ◐ medium · /effort', ''],
  ['  ❯ /help', '/hel'],
])('keeps "%s" with the fixed Claude prompt on the alternate screen', async (footer, draft) => {
  agentScreen.rows = ['Welcome', '', '', '', footer, '────', `❯\u00a0${draft}`, '────'];
  setup(0);
  const welcome = await screen.findByText('Welcome');
  const display = welcome.closest<HTMLElement>('.xterm-screen')!;
  await waitFor(() => expect(display.style.getPropertyValue('--claude-gap')).toBe('25%'));
  expect(screen.getByText(footer.trim())).toHaveAttribute('data-claude-footer');
});

it.each(['removed', 'codex'])(
  'uses the running Claude command for the %s profile',
  async (profile) => {
    agentScreen.rows = ['Welcome', '', '', '', '────', '❯\u00a0', '────'];
    installBridge({
      'config.get': () => defaultConfig(),
      'terminals.list': () => [terminal({ usesClaude: true })],
      'terminals.attach': () => ({ buffer: '', end: 0 }),
      'terminals.detach': () => null,
    });
    renderWithQueries(<Harness profile={profile} />);
    const welcome = await screen.findByText('Welcome');
    expect(
      welcome.closest<HTMLElement>('.xterm-screen')!.style.getPropertyValue('--claude-gap'),
    ).not.toBe('');
  },
);

it('points named Codex profiles without events to hook approval', async () => {
  const config = defaultConfig();
  config.agents.work = { command: 'env -u OPENAI_API_KEY codex', resume: null };
  installBridge({
    'config.get': () => config,
    'terminals.list': () => [terminal({})],
    'terminals.attach': () => ({ buffer: '', end: 0 }),
    'terminals.detach': () => null,
    'terminals.resize': () => null,
  });
  renderWithQueries(<Harness profile="work" />);
  expect(await screen.findByText(/Check \/hooks/)).toBeVisible();
});

describe('TerminalView header', () => {
  it.each([true, false])(
    'offers Reconnect for a detached Gemini client with shell alive %s',
    async (alive) => {
      const { request } = installBridge({
        'config.get': () => defaultConfig(),
        'terminals.list': () => [terminal({ title: 'gemini', alive })],
        'terminals.attach': () => ({ buffer: '', end: 0 }),
        'terminals.detach': () => null,
        'terminals.resize': () => null,
        'sessions.reopen': () => session(),
      });
      renderWithQueries(<Harness profile="gemini" detached />);
      const reconnect = await screen.findByRole('button', { name: 'Reconnect' });
      if (alive) expect(reconnect).toHaveAccessibleDescription(/background or suspended jobs/);
      await userEvent.click(reconnect);
      expect(request).toHaveBeenCalledWith('sessions.reopen', { sessionId: 's1' });
    },
  );

  it.each(['unloaded', 'empty', 'dead', 'live'])(
    'retries the terminal list before offering to replace a Gemini shell (cache %s)',
    async (cache) => {
      let listed =
        cache === 'empty' ? [] : [terminal({ title: 'gemini', alive: cache === 'live' })];
      let offline = cache === 'unloaded';
      const { request } = installBridge({
        'config.get': () => defaultConfig(),
        'terminals.list': () => {
          if (offline) throw new Error('Daemon unavailable');
          return listed;
        },
        'terminals.attach': () => ({ buffer: '', end: 0 }),
        'terminals.detach': () => null,
        'terminals.resize': () => null,
      });
      const { client } = renderWithQueries(<Harness profile="gemini" detached />);
      if (!offline) {
        await screen.findByRole('button', { name: 'Reconnect' });
        offline = true;
        await act(() => client.invalidateQueries({ queryKey: keys.terminals('s1') }));
      }
      expect(await screen.findByRole('alert')).toHaveTextContent('Daemon unavailable');
      expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();

      offline = false;
      listed = [terminal({ title: 'gemini' })];
      await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
      const reconnect = await screen.findByRole('button', { name: 'Reconnect' });
      expect(reconnect).toHaveAccessibleDescription(/background or suspended jobs/);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(request).not.toHaveBeenCalledWith('sessions.reopen', { sessionId: 's1' });
    },
  );

  it.each([true, false])(
    'explains why a failed first attachment cannot retry with shell alive %s',
    async (alive) => {
      installBridge({
        'config.get': () => defaultConfig(),
        'terminals.list': () => (alive ? [terminal({ title: 'gemini', geminiFailed: true })] : []),
        'terminals.attach': () => ({ buffer: '', end: 0 }),
        'terminals.detach': () => null,
        'terminals.resize': () => null,
      });
      renderWithQueries(<Harness profile="gemini" unconfirmed={!alive} />);
      expect(await screen.findByText(/conversation ID/)).toBeVisible();
      expect(screen.queryByRole('button', { name: /^(Retry|Reconnect|Reopen)$/ })).toBeNull();
    },
  );

  it('retries a failed Gemini attachment by reopening the same session', async () => {
    const { request } = installBridge({
      'config.get': () => defaultConfig(),
      'terminals.list': () => [terminal({ title: 'gemini', geminiFailed: true })],
      'terminals.attach': () => ({ buffer: '', end: 0 }),
      'terminals.detach': () => null,
      'terminals.resize': () => null,
      'sessions.reopen': () => {
        throw new Error('The server is unavailable.');
      },
    });
    renderWithQueries(<Harness profile="gemini" state="starting" conversationId="original" />);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByRole('alert')).toHaveTextContent(/Antigravity/);
    const warning = /Retry replaces this shell and may stop its background or suspended jobs/;
    expect(screen.getByText(warning)).toBeVisible();
    expect(retry).toHaveAccessibleDescription(warning);
    await userEvent.click(retry);
    expect(request).toHaveBeenCalledWith('sessions.reopen', { sessionId: 's1' });
    expect(await screen.findByText('The server is unavailable.')).toBeVisible();
    expect(screen.getByText(warning)).toBeVisible();
    expect(retry).toBeEnabled();
  });

  it.each([true, false])(
    'offers a server restart when a reconnect finds another version, with shell alive %s',
    async (alive) => {
      const codes = ['gemini_server_version', 'gemini_server_busy'];
      const { request } = installBridge({
        'config.get': () => defaultConfig(),
        'terminals.list': () => [terminal({ title: 'gemini', alive })],
        'terminals.attach': () => ({ buffer: '', end: 0 }),
        'terminals.detach': () => null,
        'terminals.resize': () => null,
        'sessions.reopen': () => {
          const code = codes.shift();
          if (code) throw Object.assign(new Error(code), { code });
          return session();
        },
      });
      renderWithQueries(<Harness profile="gemini" detached />);
      await userEvent.click(await screen.findByRole('button', { name: 'Reconnect' }));
      expect(request).toHaveBeenLastCalledWith('sessions.reopen', { sessionId: 's1' });
      await userEvent.click(await screen.findByRole('button', { name: 'Restart server' }));
      expect(request).toHaveBeenLastCalledWith('sessions.reopen', {
        sessionId: 's1',
        restartServer: 'idle',
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Restart anyway' }));
      expect(request).toHaveBeenLastCalledWith('sessions.reopen', {
        sessionId: 's1',
        restartServer: 'force',
      });
      expect(await screen.findByRole('button', { name: 'Reconnect' })).toBeEnabled();
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it('shows the logo of the agent beside its name and folder', () => {
    setup(0);
    const bar = within(agentRegion()).getByText('/work/widgets-api').parentElement!;
    expect(bar.querySelector('[data-provider]')).toHaveAttribute('data-provider', 'claude');
  });
});

describe('TerminalView shell rows', () => {
  it('stacks the shell rows, top to bottom, in one strip to the right of the agent terminal', async () => {
    setup(2);
    const [top, bottom] = await rows();
    const strip = screen.getByRole('group', { name: 'Shells' });
    expect([...strip.querySelectorAll('[data-shell]')]).toEqual([top, bottom]);
    expect(strip.contains(agentRegion())).toBe(false);
    expect(
      agentRegion().compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows the side panel even without a shell', async () => {
    setup(0);
    await screen.findByRole('region', { name: 'Agent terminal' });
    expect(screen.queryByRole('group', { name: 'Shells' })).toBeNull();
    expect(await screen.findByRole('tab', { name: 'Activity' })).toBeVisible();
  });

  it('opens a third shell as the second tab of the top row, with the default of two rows', async () => {
    setup(3);
    await screen.findByRole('tab', { name: 'Shell 3' });
    const [top, bottom] = await rows();
    expect(await rows()).toHaveLength(2);
    expect(tabNames(top!)).toEqual(['Shell 1', 'Shell 3']);
    expect(selectedTab(top!)).toBe('Shell 3');
    expect(tabNames(bottom!)).toEqual([]);
    expect(within(bottom!).getByText('Shell 2')).toBeInTheDocument();
  });

  it('keeps to the most rows that the configuration gives', async () => {
    setup(3, 1);
    expect(await screen.findByRole('tab', { name: 'Shell 3' })).toBeInTheDocument();
    const found = await rows();
    expect(found).toHaveLength(1);
    expect(tabNames(found[0]!)).toEqual(['Shell 1', 'Shell 2', 'Shell 3']);
  });

  it('switches tabs in the focused row on Ctrl+Page Down and Up, and moves the focus with them', async () => {
    setup(5);
    await screen.findByRole('tab', { name: 'Shell 5' });
    const [top] = await rows();
    act(() => visibleTextarea(top!).focus());
    expect(pressTabKey(visibleTextarea(top!), 'PageUp')).toBe(false);
    expect(selectedTab(top!)).toBe('Shell 3');
    expect(visibleTextarea(top!)).toHaveFocus();
    pressTabKey(visibleTextarea(top!), 'PageUp');
    pressTabKey(visibleTextarea(top!), 'PageUp');
    expect(selectedTab(top!)).toBe('Shell 1');
    pressTabKey(visibleTextarea(top!), 'PageDown');
    expect(selectedTab(top!)).toBe('Shell 3');
    expect(visibleTextarea(top!)).toHaveFocus();
  });

  it('switches no tab of another row', async () => {
    setup(4);
    await screen.findByRole('tab', { name: 'Shell 4' });
    const [top, bottom] = await rows();
    act(() => visibleTextarea(bottom!).focus());
    pressTabKey(visibleTextarea(bottom!), 'PageUp');
    expect(selectedTab(bottom!)).toBe('Shell 2');
    expect(selectedTab(top!)).toBe('Shell 3');
  });

  it('leaves Ctrl+Page Down to the agent terminal', async () => {
    setup(3);
    await screen.findByRole('tab', { name: 'Shell 3' });
    const agent = visibleTextarea(agentRegion());
    act(() => agent.focus());
    expect(pressTabKey(agent, 'PageDown')).toBe(true);
  });

  it('opens a tab on a click, and keeps the terminal of a hidden tab', async () => {
    const { request } = setup(3);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Shell 1' }));
    const [top] = await rows();
    expect(selectedTab(top!)).toBe('Shell 1');
    await user.click(screen.getByRole('tab', { name: 'Shell 3' }));
    expect(request.mock.calls.filter(([method]) => method === 'terminals.detach')).toEqual([]);
    expect(request.mock.calls.filter(([method]) => method === 'terminals.attach')).toHaveLength(4);
  });

  it('closes the shell of the open tab, and puts the focus on the next tab of its row', async () => {
    const { client, isOpen } = setupClosable([1, 2, 3, 4, 5]);
    await screen.findByRole('tab', { name: 'Shell 5' });
    const [top] = await rows();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Shell 3' }));
    act(() => visibleTextarea(top!).focus());
    // As Ctrl+Shift+W does, the click leaves the focus in the terminal.
    act(() => within(top!).getByRole('button', { name: 'Close shell' }).click());
    await waitFor(() => expect(isOpen(3)).toBe(false));
    await act(() => client.invalidateQueries({ queryKey: ['terminals'] }));
    await waitFor(() => expect(tabNames(top!)).toEqual(['Shell 1', 'Shell 5']));
    expect(selectedTab(top!)).toBe('Shell 5');
    expect(visibleTextarea(top!)).toHaveFocus();
  });

  it('puts the focus on the row above when the row of the closed shell goes away', async () => {
    const { client, isOpen } = setupClosable([1, 2]);
    const [top, bottom] = await rows();
    act(() => visibleTextarea(bottom!).focus());
    act(() => within(bottom!).getByRole('button', { name: 'Close shell' }).click());
    await waitFor(() => expect(isOpen(2)).toBe(false));
    await act(() => client.invalidateQueries({ queryKey: ['terminals'] }));
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    expect(visibleTextarea(top!)).toHaveFocus();
  });

  it('puts the focus on the agent terminal when the last shell closes', async () => {
    const { client, isOpen } = setupClosable([1]);
    const [top] = await rows();
    act(() => visibleTextarea(top!).focus());
    act(() => within(top!).getByRole('button', { name: 'Close shell' }).click());
    await waitFor(() => expect(isOpen(1)).toBe(false));
    await act(() => client.invalidateQueries({ queryKey: ['terminals'] }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Shell' })).toBeNull());
    expect(visibleTextarea(agentRegion())).toHaveFocus();
  });
});

describe('TerminalView sizes', () => {
  const handle = (name: string) => screen.getByRole('separator', { name });
  const drag = (target: HTMLElement, from: { x?: number; y?: number }, by: number) => {
    const axis = from.x !== undefined ? 'clientX' : 'clientY';
    const start = from.x ?? from.y!;
    fireEvent.pointerDown(target, { [axis]: start, pointerId: 1 });
    fireEvent.pointerMove(target, { [axis]: start + by, pointerId: 1 });
    fireEvent.pointerUp(target, { pointerId: 1 });
  };

  it('shows a width handle beside the strip, and a height handle between two rows', async () => {
    setup(3, 3);
    await screen.findByRole('separator', { name: 'Shell row 2 height' });
    expect(handle('Agent terminal width')).toHaveAttribute('aria-orientation', 'vertical');
    expect(handle('Shell row 1 height')).toHaveAttribute('aria-orientation', 'horizontal');
    expect(screen.getAllByRole('separator')).toHaveLength(3);
  });

  it('keeps the width handle without a shell', async () => {
    setup(0);
    await screen.findByRole('region', { name: 'Agent terminal' });
    expect(handle('Agent terminal width')).toBeVisible();
  });

  it('shows only the width handle with one row', async () => {
    setup(1);
    await screen.findByRole('separator', { name: 'Agent terminal width' });
    expect(screen.getAllByRole('separator')).toHaveLength(1);
  });

  it('follows a drag of the width handle, and keeps the width after a remount', async () => {
    const first = setup(1);
    const width = await screen.findByRole('separator', { name: 'Agent terminal width' });
    expect(width).toHaveAttribute('aria-valuenow', '60');
    drag(width, { x: 600 }, 100);
    expect(width).toHaveAttribute('aria-valuenow', '70');
    expect(screen.getByRole('group', { name: 'Shells' }).parentElement!.style.flexGrow).toBe('0.3');
    first.unmount();
    setup(1);
    expect(await screen.findByRole('separator', { name: 'Agent terminal width' })).toHaveAttribute(
      'aria-valuenow',
      '70',
    );
  });

  it('follows a drag of a row handle, and keeps the heights after a remount', async () => {
    const first = setup(2);
    const between = await screen.findByRole('separator', { name: 'Shell row 1 height' });
    expect(between).toHaveAttribute('aria-valuenow', '50');
    drag(between, { y: 500 }, 100);
    expect(between).toHaveAttribute('aria-valuenow', '60');
    const [top, bottom] = await rows();
    expect(top!.style.flexGrow).toBe('0.6');
    expect(bottom!.style.flexGrow).toBe('0.4');
    expect(handle('Agent terminal width')).toHaveAttribute('aria-valuenow', '60');
    first.unmount();
    setup(2);
    expect(await screen.findByRole('separator', { name: 'Shell row 1 height' })).toHaveAttribute(
      'aria-valuenow',
      '60',
    );
  });

  it('moves the width handle with Left and Right while it has the focus, and not with Up and Down', async () => {
    setup(1);
    const width = await screen.findByRole('separator', { name: 'Agent terminal width' });
    act(() => width.focus());
    fireEvent.keyDown(width, { key: 'ArrowRight', code: 'ArrowRight' });
    expect(width).toHaveAttribute('aria-valuenow', '62');
    fireEvent.keyDown(width, { key: 'ArrowLeft', code: 'ArrowLeft', shiftKey: true });
    expect(width).toHaveAttribute('aria-valuenow', '55');
    fireEvent.keyDown(width, { key: 'ArrowDown', code: 'ArrowDown' });
    expect(width).toHaveAttribute('aria-valuenow', '55');
  });

  it('moves a row handle with Up and Down while it has the focus, and not with Left and Right', async () => {
    setup(2);
    const between = await screen.findByRole('separator', { name: 'Shell row 1 height' });
    act(() => between.focus());
    fireEvent.keyDown(between, { key: 'ArrowDown', code: 'ArrowDown' });
    expect(between).toHaveAttribute('aria-valuenow', '52');
    fireEvent.keyDown(between, { key: 'ArrowUp', code: 'ArrowUp', shiftKey: true });
    expect(between).toHaveAttribute('aria-valuenow', '45');
    fireEvent.keyDown(between, { key: 'ArrowRight', code: 'ArrowRight' });
    expect(between).toHaveAttribute('aria-valuenow', '45');
  });

  it('sets the default sizes again on Enter on a handle', async () => {
    setup(2);
    const width = await screen.findByRole('separator', { name: 'Agent terminal width' });
    const between = await screen.findByRole('separator', { name: 'Shell row 1 height' });
    fireEvent.keyDown(width, { key: 'ArrowRight', code: 'ArrowRight' });
    fireEvent.keyDown(between, { key: 'ArrowDown', code: 'ArrowDown' });
    fireEvent.keyDown(width, { key: 'Enter', code: 'Enter' });
    expect(width).toHaveAttribute('aria-valuenow', '60');
    expect(between).toHaveAttribute('aria-valuenow', '52');
    fireEvent.keyDown(between, { key: 'Enter', code: 'Enter' });
    expect(between).toHaveAttribute('aria-valuenow', '50');
  });

  it('gives the agent terminal and the strip no less than the smallest width', async () => {
    setup(1);
    const width = await screen.findByRole('separator', { name: 'Agent terminal width' });
    fireEvent.pointerDown(width, { clientX: 600, pointerId: 1 });
    fireEvent.pointerMove(width, { clientX: 5000, pointerId: 1 });
    expect(width).toHaveAttribute('aria-valuenow', '84');
    fireEvent.pointerMove(width, { clientX: -5000, pointerId: 1 });
    expect(width).toHaveAttribute('aria-valuenow', '16');
  });

  it('gives no row less than the smallest height', async () => {
    setup(2);
    const between = await screen.findByRole('separator', { name: 'Shell row 1 height' });
    fireEvent.pointerDown(between, { clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(between, { clientY: 5000, pointerId: 1 });
    expect(between).toHaveAttribute('aria-valuenow', '90');
    fireEvent.pointerMove(between, { clientY: -5000, pointerId: 1 });
    expect(between).toHaveAttribute('aria-valuenow', '10');
  });

  it('restores a 400 pixel panel on a double click of the width handle', async () => {
    setup(1);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1250);
    const width = await screen.findByRole('separator', { name: 'Agent terminal width' });
    drag(width, { x: 850 }, 100);
    fireEvent.doubleClick(width);
    expect(width).toHaveAttribute('aria-valuenow', '68');
  });

  it('shares the height equally on a double click of a row handle', async () => {
    setup(3, 3);
    const between = await screen.findByRole('separator', { name: 'Shell row 1 height' });
    drag(between, { y: 333 }, 100);
    fireEvent.doubleClick(handle('Shell row 2 height'));
    expect(between).toHaveAttribute('aria-valuenow', '33');
    expect(handle('Shell row 2 height')).toHaveAttribute('aria-valuenow', '33');
  });

  it('does not use the column widths that the app saved before the rows', async () => {
    localStorage.setItem('sessionhub.terminalWidths', JSON.stringify({ 2: [0.3, 0.7] }));
    setup(1);
    expect(await screen.findByRole('separator', { name: 'Agent terminal width' })).toHaveAttribute(
      'aria-valuenow',
      '60',
    );
  });
});

describe('TerminalView side column', () => {
  const phasesRegion = () => screen.findByRole('region', { name: 'Phases' });
  const sideTab = (name: RegExp) => screen.findByRole('tab', { name });

  it('shows a new question without moving focus and follows its live menu state', async () => {
    const { client, request } = setup(0, undefined, twoPhases);
    await phasesRegion();
    const agent = visibleTextarea(agentRegion());
    act(() => agent.focus());
    const update = (status: 'ready' | 'terminal' | 'sending') =>
      act(() => {
        client.setQueryData(keys.overview('s1'), {
          ...withPhases(twoPhases)['overview.get'](),
          session: session({ state: 'working', pendingQuestions: [pendingQuestion({ status })] }),
        });
      });
    update('terminal');
    expect(await screen.findByText('Which servers?')).toBeVisible();
    expect(agent).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Shared' })).toBeNull();
    update('ready');
    expect(await screen.findByRole('button', { name: 'Shared' })).toBeVisible();
    update('sending');
    expect(await screen.findByText(/waiting.*confirm/i)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Shared' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Answer in terminal' }));
    expect(agent).toHaveFocus();
    expect(request).not.toHaveBeenCalledWith('terminals.write', expect.anything());
  });

  it('opens the agent terminal from Overview for a free-text answer without sending input', async () => {
    const current = session({
      agent: 'codex',
      state: 'working',
      pendingQuestions: [pendingQuestion({ options: [], status: 'terminal' })],
    });
    const { request } = installBridge({
      'overview.get': () => ({ ...withPhases([])['overview.get'](), session: current }),
      'terminals.list': () => [terminal({}), shell(1)],
      'terminals.attach': () => ({ buffer: '', end: 0 }),
      'terminals.detach': () => null,
      'terminals.resize': () => null,
    });
    function Workspace() {
      const [overview, setOverview] = useState(true);
      return (
        <TerminalView
          session={current}
          connectionEpoch={1}
          placement={[]}
          onPlacement={vi.fn()}
          side={null}
          onSide={vi.fn()}
          onOpenThreads={vi.fn()}
          autoFocusAgent={false}
          {...(overview && {
            overviewPanel: { onShowSession: vi.fn(), onShowTerminal: () => setOverview(false) },
          })}
        />
      );
    }
    renderWithQueries(<Workspace />);
    await userEvent.click(await screen.findByRole('button', { name: 'Answer in terminal' }));
    expect(visibleTextarea(agentRegion())).toHaveFocus();
    expect(request).not.toHaveBeenCalledWith('terminals.write', expect.anything());
    expect(request).not.toHaveBeenCalledWith('sessions.choose', expect.anything());
  });

  it('shows the phases, and no tab for shells, when the session has phases and no shells', async () => {
    setup(0, undefined, twoPhases);
    expect(within(await phasesRegion()).getByText('Plan the change')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Shells/ })).toBeNull();
  });

  it('shows the shells, and a Shells tab with their count, when shells are open', async () => {
    setup(2, undefined, twoPhases);
    expect(await sideTab(/^Shells 2$/)).toHaveAttribute('aria-selected', 'true');
    expect(await rows()).toHaveLength(2);
    expect(screen.queryByRole('region', { name: 'Phases' })).toBeNull();
  });

  it('shows the phases on a click of their tab, and keeps the hidden shells running', async () => {
    const { request } = setup(1, undefined, twoPhases);
    await rows();
    await userEvent.click(await sideTab(/^Phases$/));
    expect(await phasesRegion()).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Shell', hidden: true })).not.toBeVisible();
    expect(request).not.toHaveBeenCalledWith('terminals.detach', expect.anything());
    await userEvent.click(await sideTab(/^Shells 1$/));
    expect(screen.getByRole('region', { name: 'Shell' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Phases' })).toBeNull();
  });

  it('focuses the new shell in the second row when it opens over the phases', async () => {
    const { client } = setupClosable([1], twoPhases);
    await rows();
    await userEvent.click(await sideTab(/^Phases$/));
    await phasesRegion();
    installBridge({
      ...withPhases(twoPhases),
      'config.get': () => defaultConfig(),
      'terminals.list': () => [terminal({}), shell(1), shell(2)],
      'terminals.attach': () => ({ buffer: '', end: 0 }),
      'terminals.detach': () => null,
      'terminals.resize': () => null,
    });
    await act(() => client.invalidateQueries({ queryKey: ['terminals'] }));
    expect(await sideTab(/^Shells 2$/)).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('region', { name: 'Phases' })).toBeNull();
    expect(visibleTextarea((await rows())[1]!)).toHaveFocus();
  });

  describe('a terminal that starts while the focus is elsewhere', () => {
    /** Renders the view beside `other`. `list` sets the terminals that the daemon reports. */
    const setupBeside = async (other: ReactNode) => {
      let open: Terminal[] = [];
      installBridge({
        ...withPhases(twoPhases),
        'config.get': () => defaultConfig(),
        'terminals.list': () => open,
        'terminals.attach': () => ({ buffer: '', end: 0 }),
        'terminals.detach': () => null,
        'terminals.resize': () => null,
      });
      const { client } = renderWithQueries(
        <>
          {other}
          <Harness />
        </>,
      );
      // With a side tab chosen, a new shell also changes the side column and then takes the focus.
      await userEvent.click(await sideTab(/^Phases$/));
      return {
        list: async (terminals: Terminal[]) => {
          open = terminals;
          await act(() => client.invalidateQueries({ queryKey: ['terminals'] }));
          await waitFor(() =>
            expect(document.querySelectorAll('.xterm-helper-textarea')).toHaveLength(
              terminals.length,
            ),
          );
        },
      };
    };
    const setupBesideMenu = async () => ({
      ...(await setupBeside(<MenuHarness />)),
      more: screen.getByRole('button', { name: 'More' }),
    });

    it('takes the focus as a new shell from the list of hidden side tabs, which closes', async () => {
      fitSideTabs(1);
      const { list } = await setupBeside(null);
      await list([terminal({})]);
      const more = screen.getByRole('button', { name: 'More tabs' });
      await userEvent.click(more);
      await list([terminal({}), shell(1)]);
      expect(await sideTab(/Shells/)).toHaveAttribute('aria-selected', 'true');
      expect(more).toHaveAttribute('aria-expanded', 'false');
      expect(visibleTextarea((await rows())[0]!)).toHaveFocus();
    });

    it('takes the focus from a button', async () => {
      const { more, list } = await setupBesideMenu();
      act(() => more.focus());
      await list([terminal({})]);
      expect(visibleTextarea(agentRegion())).toHaveFocus();
    });

    it.each([
      ['the agent terminal', [terminal({})]],
      ['a new shell', [terminal({}), shell(1)]],
    ])('leaves a menu open and in use when %s starts', async (_, started) => {
      const { more, list } = await setupBesideMenu();
      await list(started.slice(0, -1));
      await userEvent.click(more);
      await list(started);
      expect(screen.getByRole('menuitem', { name: 'Rename' })).toHaveFocus();
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByRole('menu')).toBeNull();
      expect(more).toHaveFocus();
    });

    it('leaves a menu open when the focus is on its button', async () => {
      const { more, list } = await setupBesideMenu();
      await userEvent.click(more);
      act(() => more.focus());
      await list([terminal({})]);
      expect(screen.getByRole('menu')).toBeInTheDocument();
      expect(more).toHaveFocus();
    });

    it('leaves the submit menu of a review open while the focus is on its text', async () => {
      const none = () => {};
      const { list } = await setupBeside(
        <SubmitBar
          agent="Claude"
          view={reviewView()}
          writing
          onWrite={none}
          onNext={none}
          onSent={none}
          onOpenConcerns={none}
        />,
      );
      await userEvent.click(screen.getByRole('button', { name: 'Submit review…' }));
      const text = screen.getByRole('region', { name: 'Overall comment to send' });
      act(() => text.focus());
      await list([terminal({})]);
      expect(text).toHaveFocus();
    });

    it.each([
      ['an item', /Activity/],
      ['its button', 'More tabs'],
    ])('leaves the list of hidden side tabs open while the focus is on %s', async (_, name) => {
      fitSideTabs(1);
      const { list } = await setupBeside(null);
      const more = screen.getByRole('button', { name: 'More tabs' });
      await userEvent.click(more);
      const focused = screen.getByRole('button', { name });
      act(() => focused.focus());
      await list([terminal({})]);
      expect(focused).toHaveFocus();
      expect(more).toHaveAttribute('aria-expanded', 'true');
    });
  });

  it('shows the phases again when the last shell closes', async () => {
    const { client, isOpen } = setupClosable([1], twoPhases);
    const [top] = await rows();
    act(() => within(top!).getByRole('button', { name: 'Close shell' }).click());
    await waitFor(() => expect(isOpen(1)).toBe(false));
    await act(() => client.invalidateQueries({ queryKey: ['terminals'] }));
    expect(await phasesRegion()).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Shells/ })).toBeNull();
  });

  /** Renders the view of a session with the artifact, the phases and the shells given. */
  const setupArtifacts = (phases: Phase[] = [], shells: number[] = [], artifacts = [plan]) => {
    let open = shells;
    const sideActions = createRef<SideActions>();
    installBridge({
      ...withPhases(phases, artifacts),
      'config.get': () => defaultConfig(),
      'terminals.list': () => [terminal({}), ...open.map(shell)],
      'terminals.attach': () => ({ buffer: '', end: 0 }),
      'terminals.detach': () => null,
      'terminals.resize': () => null,
    });
    const rendered = renderWithQueries(<Harness sideActions={sideActions} />);
    return {
      ...rendered,
      sideActions,
      openShells: (numbers: number[]) => {
        open = numbers;
        return act(() => rendered.client.invalidateQueries({ queryKey: ['terminals'] }));
      },
    };
  };
  it('opens Activity once per request and keeps quick answers under both filters', async () => {
    const choose = vi.fn(() => true);
    const data = withPhases(twoPhases);
    installBridge({ ...data, 'sessions.choose': choose });
    const { client } = renderWithQueries(<Harness />);
    const user = userEvent.setup();
    await phasesRegion();
    const ask = () =>
      act(() => {
        client.setQueryData(keys.overview('s1'), {
          ...data['overview.get'](),
          session: session({
            state: 'needs_you',
            attention: 'Retry?',
            attentionKind: 'question',
            attentionOptions: ['Once', 'Never'],
          }),
        });
      });
    ask();
    const prompt = await screen.findByRole('region', { name: 'Needs you' });
    const filter = screen.getByRole('button', { name: 'My messages' });
    expect(filter.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(filter);
    await user.click(within(prompt).getByRole('button', { name: 'Never' }));
    expect(choose).toHaveBeenCalledWith({ sessionId: 's1', option: 1 });
    await user.click(await sideTab(/Phases/));
    act(() => (document.activeElement as HTMLElement).blur());
    ask();
    expect(await phasesRegion()).toBeVisible();
    expect(within(await sideTab(/Activity/)).getByRole('img')).toBeVisible();
    act(() => {
      client.setQueryData(keys.overview('s1'), data['overview.get']());
    });
    expect(within(await sideTab(/Activity/)).queryByRole('img')).toBeNull();
    ask();
    expect(await screen.findByText('Retry?')).toBeVisible();
  });

  it.each([
    { attentionKind: 'question' as const, expected: /Activity/ },
    { attentionKind: null, expected: /Phases/ },
    { attentionKind: 'permission' as const, expected: /Phases/ },
  ])(
    'handles repeated attention events for $attentionKind',
    async ({ attentionKind, expected }) => {
      const { client } = setup(0, undefined, twoPhases);
      await phasesRegion();
      const ask = (at: number) =>
        act(() => {
          const attention =
            attentionKind === 'permission'
              ? at === 10
                ? 'Wants to run tests'
                : 'Asks for permission'
              : 'Continue?';
          client.setQueryData(keys.overview('s1'), {
            ...withPhases(twoPhases)['overview.get'](),
            session: session({
              state: 'needs_you',
              attention,
              attentionKind,
              updatedAt: at,
            }),
            activity: [
              { id: at, sessionId: 's1', at, text: attention, tone: 'attention', kind: 'event' },
            ],
          });
        });
      ask(10);
      expect(await screen.findByRole('region', { name: 'Needs you' })).toBeVisible();
      await userEvent.click(await sideTab(/Phases/));
      act(() => visibleTextarea(agentRegion()).focus());
      ask(20);
      act(() => {
        client.setQueryData(keys.git('s1'), { items: [prItem(7)], hosts: [], threads: [] });
      });
      await sideTab(/Repositories/);
      expect(await sideTab(expected)).toHaveAttribute('aria-selected', 'true');
      if (attentionKind === 'permission') {
        await userEvent.click(await sideTab(/Activity/));
        expect(
          within(screen.getByRole('region', { name: 'Needs you' })).getByText(
            'Asks for permission',
          ),
        ).toBeVisible();
      }
    },
  );

  it('recognizes a repeated question even when Activity is on another page', async () => {
    const { client } = setup(0, undefined, twoPhases);
    await phasesRegion();
    const ask = (attentionAt: number) =>
      act(() => {
        client.setQueryData(keys.overview('s1'), {
          ...withPhases(twoPhases)['overview.get'](),
          session: session({
            state: 'needs_you',
            attention: 'Continue?',
            attentionKind: 'question',
            updatedAt: 100,
          }),
          activity: [],
          activitySummary: { attentionAt, latestOwnerMessageId: null },
        });
      });
    ask(10);
    expect(await screen.findByText('Continue?')).toBeVisible();
    await userEvent.click(await sideTab(/Phases/));
    act(() => visibleTextarea(agentRegion()).focus());
    ask(20);
    expect(await screen.findByText('Continue?')).toBeVisible();
  });

  it('marks Activity for a Git question while an artifact also needs attention', async () => {
    const { client } = setup(0, undefined, twoPhases);
    await phasesRegion();
    act(() => {
      client.setQueryData(keys.overview('s1'), {
        ...withPhases(twoPhases, [plan])['overview.get'](),
        artifactRequest: {
          id: 42,
          sessionId: 's1',
          artifactIds: [plan.id],
          at: 1,
          note: 'Read this',
        },
      });
      client.setQueryData(keys.git('s1'), {
        items: [prItem(7, { waiting: [{ ...waitingComment(), question: 'Retry?' }] })],
        hosts: [],
        threads: [],
      });
    });
    expect(await sideTab(/Artifacts/)).toHaveAttribute('aria-selected', 'true');
    expect(within(await sideTab(/Activity/)).getByRole('img')).toBeVisible();
  });

  it('shows the startup alert without leaving Phases', async () => {
    const { client } = setup(0, undefined, twoPhases);
    await phasesRegion();
    act(() => visibleTextarea(agentRegion()).focus());
    act(() => {
      client.setQueryData(keys.overview('s1'), {
        ...withPhases(twoPhases)['overview.get'](),
        session: session({
          state: 'needs_you',
          attention: 'Check the session',
          attentionKind: 'startup',
        }),
      });
    });
    const activity = await sideTab(/Activity/);
    await within(activity).findByRole('img');
    expect(await sideTab(/Phases/)).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(activity);
    expect(screen.getByText('Check the session')).toBeVisible();
  });

  it('opens Activity for a new question after an ordinary Git notice', async () => {
    const { client } = setup(0, undefined, twoPhases);
    await phasesRegion();
    act(() => {
      client.setQueryData(keys.overview('s1'), {
        ...withPhases(twoPhases)['overview.get'](),
        session: session({
          state: 'needs_you',
          attention: '1 thing waits for you in the Git tab',
          attentionKind: 'review',
        }),
      });
      client.setQueryData(keys.git('s1'), {
        items: [prItem(7, { waiting: [waitingComment()] })],
        hosts: [],
        threads: [],
      });
    });
    await sideTab(/Repositories/);
    await userEvent.click(await sideTab(/Phases/));
    act(() => visibleTextarea(agentRegion()).focus());
    act(() => {
      client.setQueryData(keys.git('s1'), {
        items: [prItem(7, { waiting: [{ ...waitingComment(), question: 'Retry?' }] })],
        hosts: [],
        threads: [],
      });
    });
    expect(await screen.findByText('Retry?')).toBeVisible();
  });

  it('keeps the chosen panel when only a Git count remains after a question', async () => {
    const { client } = setup(0, undefined, twoPhases);
    await phasesRegion();
    const update = (question: boolean) =>
      act(() => {
        client.setQueryData(keys.overview('s1'), {
          ...withPhases(twoPhases)['overview.get'](),
          session: session({
            state: 'needs_you',
            attention: question ? REVIEW_QUESTION_NOTICE : '1 thing waits for you in the Git tab',
            attentionKind: 'review',
          }),
        });
        client.setQueryData(keys.git('s1'), {
          items: [
            prItem(7, {
              waiting: question
                ? [{ ...waitingComment(), question: 'Retry?' }]
                : [waitingComment()],
            }),
          ],
          hosts: [],
          threads: [],
        });
      });
    update(true);
    expect(await screen.findByText('Retry?')).toBeVisible();
    await userEvent.click(await sideTab(/Phases/));
    act(() => visibleTextarea(agentRegion()).focus());
    update(false);
    expect(await sideTab(/Phases/)).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(await sideTab(/Activity/));
    expect(await screen.findByText('1 thing waits for you in the Git tab')).toBeVisible();
  });

  it('keeps the shell when a review arrives before its Git details and focus moves away', async () => {
    const { client } = setup(1, undefined, twoPhases);
    const [row] = await rows();
    const input = visibleTextarea(row!);
    act(() => input.focus());
    act(() => {
      client.setQueryData(keys.overview('s1'), {
        ...withPhases(twoPhases)['overview.get'](),
        session: session({
          state: 'needs_you',
          attention: REVIEW_QUESTION_NOTICE,
          attentionKind: 'review',
        }),
      });
    });
    expect(await within(await sideTab(/Activity/)).findByRole('img')).toBeVisible();
    act(() => visibleTextarea(agentRegion()).focus());
    act(() => {
      client.setQueryData(keys.git('s1'), {
        items: [prItem(7, { waiting: [{ ...waitingComment(), question: 'Retry?' }] })],
        hosts: [],
        threads: [],
      });
    });
    expect(await sideTab(/Repositories/)).toBeVisible();
    expect(screen.getByRole('tab', { name: /Shells/ })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(await sideTab(/Activity/));
    expect(screen.getByText('Retry?')).toBeVisible();
  });

  it('keeps the chosen panel when the same Git question reloads after Overview', async () => {
    const { client } = setup(0, undefined, twoPhases);
    await phasesRegion();
    const git = {
      items: [prItem(7, { waiting: [{ ...waitingComment(), question: 'Retry?' }] })],
      hosts: [],
      threads: [],
    };
    act(() => {
      client.setQueryData(keys.git('s1'), git);
    });
    expect(await screen.findByText('Retry?')).toBeVisible();
    await userEvent.click(await sideTab(/Phases/));
    act(() => visibleTextarea(agentRegion()).focus());
    let finish!: () => void;
    installBridge({
      'git.get': () =>
        new Promise<typeof git>((resolve) => {
          finish = () => resolve(git);
        }),
    });
    const loading = client.resetQueries({ queryKey: keys.git('s1') });
    await waitFor(() => expect(screen.queryByRole('tab', { name: /Repositories/ })).toBeNull());
    finish();
    await act(() => loading);
    await sideTab(/Repositories/);
    expect(await sideTab(/Phases/)).toHaveAttribute('aria-selected', 'true');
  });

  it('does not reopen Activity when Git clears a question before Overview refreshes', async () => {
    const { client } = setup(0, undefined, twoPhases);
    await phasesRegion();
    act(() => {
      client.setQueryData(keys.overview('s1'), {
        ...withPhases(twoPhases)['overview.get'](),
        session: session({
          state: 'needs_you',
          attention: REVIEW_QUESTION_NOTICE,
          attentionKind: 'review',
        }),
      });
      client.setQueryData(keys.git('s1'), {
        items: [prItem(7, { waiting: [{ ...waitingComment(), question: 'Retry?' }] })],
        hosts: [],
        threads: [],
      });
    });
    expect(await screen.findByText('Retry?')).toBeVisible();
    await userEvent.click(await sideTab(/Phases/));
    act(() => visibleTextarea(agentRegion()).focus());
    expect(await sideTab(/Repositories/)).toBeVisible();
    await act(() => client.invalidateQueries({ queryKey: keys.git('s1') }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: /Repositories/ })).toBeNull());
    expect(screen.getByRole('tab', { name: /Phases/ })).toHaveAttribute('aria-selected', 'true');
    act(() => {
      client.setQueryData(keys.git('s1'), {
        items: [prItem(8, { waiting: [{ ...waitingComment(), question: 'Commit?' }] })],
        hosts: [],
        threads: [],
      });
    });
    expect(await screen.findByText('Commit?')).toBeVisible();
  });

  it('does not open Activity behind the notifications inbox or after it closes', async () => {
    const { client } = setup(0, undefined, twoPhases);
    await phasesRegion();
    const inbox = render(<div data-inbox-open />);
    act(() => {
      client.setQueryData(keys.overview('s1'), {
        ...withPhases(twoPhases)['overview.get'](),
        session: session({ state: 'needs_you', attention: 'Retry?', attentionKind: 'question' }),
      });
    });
    expect(await within(await sideTab(/Activity/)).findByRole('img')).toBeVisible();
    inbox.unmount();
    expect(await phasesRegion()).toBeVisible();
  });

  it('leaves a focused shell in place even after focus moves away', async () => {
    const { client } = setup(1, undefined, twoPhases);
    const [row] = await rows();
    const input = visibleTextarea(row!);
    input.focus();
    act(() => {
      client.setQueryData(keys.overview('s1'), {
        ...withPhases(twoPhases)['overview.get'](),
        session: session({ state: 'needs_you', attention: 'Retry?', attentionKind: 'question' }),
      });
    });
    expect(within(await sideTab(/Activity/)).getByRole('img')).toBeVisible();
    expect(input).toHaveFocus();
    input.blur();
    expect(await sideTab(/Shells/)).toHaveAttribute('aria-selected', 'true');
  });

  const plan = artifact({ id: 7, title: 'Retry plan' });
  const sideTabNames = () =>
    within(screen.getByRole('tablist', { name: 'Side column' }))
      .getAllByRole('tab')
      .map((tab) => tab.textContent);

  function fitSideTabs(count: number) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return new DOMRect(0, 0, this.getAttribute('role') === 'tab' ? 1000 / count : 0, 34);
    });
  }

  it('moves focus off an overflowing tab and restores all tabs when the sidebar widens', async () => {
    const observers = new Map<Element, () => void>();
    globalThis.ResizeObserver = class {
      private readonly notify: () => void;
      constructor(callback: ResizeObserverCallback) {
        this.notify = () => callback([], this);
      }
      observe(target: Element) {
        observers.set(target, this.notify);
      }
      unobserve(target: Element) {
        observers.delete(target);
      }
      disconnect() {
        for (const [target, notify] of observers) {
          if (notify === this.notify) observers.delete(target);
        }
      }
    };
    fitSideTabs(10);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.getAttribute('aria-label') === 'More tabs' ? 38 : 0;
    });
    setupArtifacts(twoPhases);
    const phases = await sideTab(/Phases/);
    await userEvent.click(phases);
    const row = screen.getByRole('tablist', { name: 'Side column' });
    const resize = (width: number) => {
      Object.defineProperty(row, 'clientWidth', { configurable: true, value: width });
      act(() => observers.get(row)!());
    };
    const activity = await sideTab(/Activity/);
    act(() => activity.focus());
    expect(activity).toHaveFocus();
    resize(320);
    expect(sideTabNames()).toEqual(['Phases', 'Artifacts 1']);
    expect(phases).toHaveFocus();
    const more = screen.getByRole('button', { name: 'More tabs' });
    act(() => more.focus());
    expect(more).toHaveFocus();
    resize(400);
    expect(sideTabNames()).toEqual(['Phases', 'Artifacts 1', 'Activity', 'Worktrees']);
    expect(screen.queryByRole('button', { name: 'More tabs' })).toBeNull();
    expect(phases).toHaveFocus();
  });

  it('leaves focus on an unselected tab when the session updates', async () => {
    const { client } = setupArtifacts();
    const activity = await sideTab(/Activity/);
    await userEvent.click(await sideTab(/Artifacts/));
    act(() => activity.focus());
    act(() =>
      client.setQueryData(keys.overview('s1'), withPhases(twoPhases, [plan])['overview.get']()),
    );
    await sideTab(/Phases/);
    expect(activity).toHaveFocus();
  });

  it('moves focus with the side shortcut when only one tab fits', async () => {
    fitSideTabs(1);
    const { sideActions } = setupArtifacts(twoPhases);
    await userEvent.click(await sideTab(/Phases/));
    act(() => sideActions.current!.showNext());
    expect(await sideTab(/Artifacts/)).toHaveFocus();
  });

  it.each(['More tabs', 'an overflow item'])(
    'moves focus from %s to the tab chosen by the side shortcut',
    async (from) => {
      fitSideTabs(1);
      const { sideActions } = setupArtifacts(twoPhases);
      await userEvent.click(await sideTab(/Phases/));
      const more = screen.getByRole('button', { name: 'More tabs' });
      if (from === 'More tabs') {
        act(() => more.focus());
        expect(more).toHaveFocus();
      } else {
        await userEvent.click(more);
        expect(screen.getByRole('button', { name: /Artifacts/ })).toHaveFocus();
      }
      act(() => sideActions.current!.showNext());
      expect(await sideTab(/Artifacts/)).toHaveFocus();
      expect(more).toHaveAttribute('aria-expanded', 'false');
    },
  );

  it('returns focus to the selected tab when the only overflow shell closes', async () => {
    fitSideTabs(3);
    const { openShells } = setupArtifacts([], [1]);
    await userEvent.click(await sideTab(/Artifacts/));
    await userEvent.click(screen.getByRole('button', { name: 'More tabs' }));
    expect(screen.getByRole('button', { name: /Shells/ })).toHaveFocus();
    await openShells([]);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'More tabs' })).toBeNull());
    expect(await sideTab(/Artifacts/)).toHaveFocus();
    await openShells([1]);
    expect(await screen.findByRole('button', { name: 'More tabs' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('keeps focus on the same overflow item when a new tab appears', async () => {
    fitSideTabs(2);
    const { client } = setupArtifacts([], [1]);
    await userEvent.click(await sideTab(/Artifacts/));
    await userEvent.click(screen.getByRole('button', { name: 'More tabs' }));
    await userEvent.keyboard('{End}');
    const shells = screen.getByRole('button', { name: /Shells/ });
    expect(shells).toHaveFocus();
    act(() =>
      client.setQueryData(keys.overview('s1'), withPhases(twoPhases, [plan])['overview.get']()),
    );
    await screen.findByRole('button', { name: 'Activity' });
    expect(shells).toHaveFocus();
  });

  it('keeps the selected side visible as the owner picks tabs from overflow or uses arrows', async () => {
    fitSideTabs(3);
    setupArtifacts(twoPhases, [1]);
    const more = await screen.findByRole('button', { name: 'More tabs' });
    await userEvent.click(more);
    await userEvent.keyboard('{Escape}');
    expect(more).toHaveFocus();
    await userEvent.click(more);
    await userEvent.click(screen.getByRole('button', { name: /Worktrees/ }));
    expect(await sideTab(/Worktrees/)).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    expect(await sideTab(/Shells/)).toHaveFocus();
    expect(screen.getByRole('tab', { selected: true, name: /Shells/ })).toBeVisible();
  });

  it('shows step progress and keeps an owner request visible when the phase opens', async () => {
    setupArtifacts([
      {
        title: 'Build',
        state: 'doing',
        items: [
          { title: 'Layout', state: 'done' },
          { title: 'Review', state: 'waiting' },
        ],
      },
    ]);
    await userEvent.click(await sideTab(/^Phases$/));
    const region = within(await phasesRegion());
    const toggle = region.getByRole('button', { name: /Build/ });
    expect(toggle).toHaveTextContent('1/2');
    expect(region.getByText(/Waits for you/)).toBeVisible();
    await userEvent.click(toggle);
    expect(region.queryByText(/Review/)).toBeNull();
    expect(toggle).toHaveTextContent('1/2');
  });

  it('shows the artifacts, with the activity beside them, when the session has nothing else', async () => {
    setupArtifacts();
    const region = await screen.findByRole('region', { name: 'Artifacts' });
    expect(within(region).getByRole('link', { name: 'Retry plan' })).toBeInTheDocument();
    expect(sideTabNames()).toEqual(['Artifacts 1', 'Activity', 'Worktrees']);
    await userEvent.click(await sideTab(/^Activity$/));
    expect(
      within(screen.getByRole('region', { name: 'Activity' })).getByText('Fix the restore'),
    ).toBeInTheDocument();
  });

  it('opens an unrequested phase link without adding it to Artifacts', async () => {
    const url = 'https://example.com/docs';
    const link = artifact({ id: 8, title: 'Reference', url, listed: false });
    setupArtifacts(
      [{ title: 'Read', state: 'doing', links: [{ kind: 'artifact', artifactId: link.id }] }],
      [],
      [plan, link],
    );
    const open = vi.spyOn(window.sessionhub!, 'openUrl');
    await userEvent.click(await screen.findByRole('button', { name: /Show more/ }));
    await userEvent.click(await screen.findByRole('link', { name: 'Reference' }));
    expect(open).toHaveBeenCalledWith(url);
    await userEvent.click(await sideTab(/^Artifacts 1$/));
    expect(screen.getByRole('link', { name: 'Retry plan' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Reference' })).toBeNull();
  });

  it('starts on Activity when there are no artifacts, phases or shells', async () => {
    const { client } = setupArtifacts([], [], []);
    await waitFor(() => expect(client.getQueryData(['overview', 's1'])).toBeDefined());
    expect(screen.getByRole('tab', { name: 'Activity', selected: true })).toBeVisible();
  });

  it('keeps the side that the owner works in when phases appear', async () => {
    const { client } = setupArtifacts();
    const link = await screen.findByRole('link', { name: 'Retry plan' });
    act(() => link.focus());
    act(() =>
      client.setQueryData(keys.overview('s1'), withPhases(twoPhases, [plan])['overview.get']()),
    );
    expect(await sideTab(/^Phases$/)).toHaveAttribute('aria-selected', 'false');
    expect(link).toHaveFocus();
  });

  it('goes to the next tab, and from the last to the first', async () => {
    const { sideActions } = setupArtifacts(twoPhases, [1]);
    const selected = () =>
      within(screen.getByRole('tablist', { name: 'Side column' })).getByRole('tab', {
        selected: true,
      }).textContent;
    await sideTab(/^Artifacts 1$/);
    expect(sideTabNames()).toEqual(['Phases', 'Artifacts 1', 'Activity', 'Worktrees', 'Shells 1']);
    const seen = [];
    for (let step = 0; step < 5; step++) {
      act(() => sideActions.current!.showNext());
      seen.push(selected());
    }
    expect(seen).toEqual(['Phases', 'Artifacts 1', 'Activity', 'Worktrees', 'Shells 1']);
  });

  describe('a jump to a message', () => {
    const history = { toEnd: 'END', pageUp: 'PAGE', up: 'UP', down: 'DOWN', messageMark: '❯ ' };
    const openActivity = async (agent: Partial<Terminal>) => {
      const sent: string[] = [];
      installBridge({
        ...withPhases(twoPhases),
        'config.get': () => defaultConfig(),
        'terminals.list': () => [terminal(agent)],
        'terminals.attach': () => ({ buffer: '', end: 0 }),
        'terminals.detach': () => null,
        'terminals.write': ({ data }) => {
          sent.push(data);
          return null;
        },
      });
      const { client, rerender } = renderWithQueries(<Harness />);
      await userEvent.click(await sideTab(/^Activity$/));
      /** A message of the owner to a session arrives. */
      const sends = (sessionId: string) => {
        const before = withPhases(twoPhases)['overview.get']();
        const sentNow = { ...before.activity[0]!, id: 2, sessionId, text: 'And now?' };
        act(() =>
          client.setQueryData(keys.overview('s1'), {
            ...before,
            activity: [sentNow, ...before.activity],
          }),
        );
      };
      return { sent, sends, rerender };
    };
    const message = { name: /Fix the restore/ };
    const back = { name: 'Back to the latest' };

    it('jumps to the older occurrence across Activity pages until a new message arrives', async () => {
      agentScreen.type = 'normal';
      agentScreen.rows = ['❯ Fix the restore', '', 'A', 'B', 'C', '', '❯ Fix the restore', ''];
      const data = withPhases(twoPhases);
      const before = data['overview.get']();
      const overview = {
        ...before,
        activity: [],
        activitySummary: { attentionAt: null, latestOwnerMessageId: 2 },
      };
      const { request } = installBridge({
        ...data,
        'overview.get': ({ pagedActivity }) => (pagedActivity ? overview : before),
        'activity.list': ({ before: cursor }) => ({
          entries: [{ ...before.activity[0]!, id: cursor ? 1 : 2 }],
          hasOlder: !cursor,
        }),
        'config.get': () => defaultConfig(),
        'terminals.list': () => [terminal({ history: { ...history, scrollback: true } })],
        'terminals.attach': () => ({ buffer: '', end: 0 }),
        'terminals.detach': () => null,
      });
      const { client } = renderWithQueries(<Harness />);
      await phasesRegion();
      expect(request).not.toHaveBeenCalledWith('activity.list', expect.anything());
      await userEvent.click(await sideTab(/^Activity$/));
      await userEvent.click(await screen.findByRole('button', { name: 'Show older' }));
      const matches = screen.getAllByRole('button', message);
      await userEvent.click(matches[1]!);
      await screen.findByRole('button', back);
      expect(agentScreen.scrollToLine).toHaveBeenCalledWith(0);
      act(() => {
        client.setQueryData(keys.overview('s1'), {
          ...overview,
          activitySummary: { attentionAt: null, latestOwnerMessageId: 3 },
        });
      });
      await waitFor(() => expect(screen.queryByRole('button', back)).toBeNull());
      expect(screen.getAllByRole('button', message)[1]).toBeDisabled();
    });

    it('stops a jump when a delayed copy arrives between two messages', async () => {
      agentScreen.rows = ['Welcome', 'Nothing here'];
      const data = withPhases(twoPhases);
      const original = data['overview.get']();
      const first = original.activity[0]!;
      const newest = { ...first, id: 2, at: 3000, text: 'Another question' };
      const delayed = { ...first, id: 3, at: 2000 };
      const overview = (ownerMessageMaxId: number) => ({
        ...original,
        activity: [],
        activitySummary: { attentionAt: null, latestOwnerMessageId: newest.id, ownerMessageMaxId },
      });
      const sent: string[] = [];
      installBridge({
        ...data,
        'overview.get': () => overview(newest.id),
        'activity.list': () => ({
          entries: [newest, first],
          hasOlder: false,
          ownerMessageMaxId: newest.id,
        }),
        'config.get': () => defaultConfig(),
        'terminals.list': () => [terminal({ history })],
        'terminals.attach': () => ({ buffer: '', end: 0 }),
        'terminals.detach': () => null,
        'terminals.write': ({ data }) => {
          sent.push(data);
          return null;
        },
      });
      const { client } = renderWithQueries(<Harness />);
      await userEvent.click(await sideTab(/^Activity$/));
      await userEvent.click(await screen.findByRole('button', message));
      expect(sent).toEqual(['END']);
      act(() => client.setQueryData(keys.overview('s1'), overview(delayed.id)));
      await waitFor(() => expect(sent).toEqual(['END', 'END']));
      expect(screen.getByRole('button', message)).toBeDisabled();
      act(() =>
        client.setQueryData([...keys.overview('s1'), 'activity', 'all'], {
          entries: [newest, delayed, first],
          hasOlder: false,
          ownerMessageMaxId: delayed.id,
        }),
      );
      await waitFor(() => expect(screen.getAllByRole('button', message)).toHaveLength(2));
      expect(screen.getAllByRole('button', message)[1]).toBeEnabled();
      expect(screen.queryByRole('button', back)).toBeNull();
    });

    it('marks the message that the terminal shows, until the owner goes back to the latest', async () => {
      agentScreen.rows = ['Welcome', '❯ Fix the restore', '', 'Done.'];
      const { sent } = await openActivity({ history });
      expect(screen.queryByRole('button', back)).toBeNull();
      await userEvent.click(screen.getByRole('button', message));
      await userEvent.click(await screen.findByRole('button', back));
      expect(sent).toEqual(['END', 'END']);
      expect(screen.queryByRole('button', back)).toBeNull();
      expect(screen.getByRole('button', message)).not.toHaveAttribute('aria-current');
      expect(visibleTextarea(agentRegion())).toHaveFocus();
    });

    it('ends when the owner sends a new message', async () => {
      agentScreen.rows = ['Welcome', '❯ Fix the restore', '', 'Done.'];
      const { sends } = await openActivity({ history });
      await userEvent.click(screen.getByRole('button', message));
      await screen.findByRole('button', back);
      expect(screen.getByRole('button', message)).toHaveAttribute('aria-current', 'true');
      sends('s1');
      await waitFor(() => expect(screen.queryByRole('button', back)).toBeNull());
    });

    it('sends no extra keys after a completed full-screen Codex jump', async () => {
      agentScreen.rows = ['Welcome', '› Fix the restore', '', 'Done.'];
      const { sends, sent } = await openActivity({
        history: { ...history, messageMark: '› ', scrollback: true },
      });
      await userEvent.click(screen.getByRole('button', message));
      await screen.findByRole('button', back);
      sends('s1');
      await waitFor(() => expect(screen.queryByRole('button', back)).toBeNull());
      expect(sent).toEqual(['END']);
    });

    it('returns completed scrollback jumps to live output for a saved prompt', async () => {
      agentScreen.type = 'normal';
      agentScreen.rows = ['› Fix the restore', '', 'Done.'];
      const { sends, sent } = await openActivity({
        history: { ...history, messageMark: '› ', scrollback: true },
      });
      await userEvent.click(screen.getByRole('button', message));
      await screen.findByRole('button', back);
      expect(agentScreen.scrollToLine).toHaveBeenCalledOnce();
      sends('child');
      expect(await screen.findByText(/And now/)).toBeInTheDocument();
      expect(agentScreen.scrollToBottom).not.toHaveBeenCalled();
      sends('s1');
      await waitFor(() => expect(screen.queryByRole('button', back)).toBeNull());
      expect(agentScreen.scrollToBottom).toHaveBeenCalledOnce();
      expect(sent).toEqual([]);
    });

    it('stays when the owner sends a message to a session below this one', async () => {
      agentScreen.rows = ['Welcome', '❯ Fix the restore', '', 'Done.'];
      const { sends } = await openActivity({ history });
      await userEvent.click(screen.getByRole('button', message));
      await screen.findByRole('button', back);
      sends('child');
      expect(await screen.findByText(/And now\?/)).toBeInTheDocument();
      expect(screen.getByRole('button', back)).toBeInTheDocument();
      expect(screen.getByRole('button', message)).toHaveAttribute('aria-current', 'true');
    });

    it('stops the search and goes to the bottom for a new message, such as a saved prompt', async () => {
      agentScreen.rows = ['Welcome', 'Nothing here'];
      const { sent, sends } = await openActivity({ history });
      await userEvent.click(screen.getByRole('button', message));
      sends('s1');
      await waitFor(() => expect(sent.length).toBeGreaterThan(1));
      // Longer than the search waits for one redraw.
      await act(() => new Promise((resolve) => setTimeout(resolve, 500)));
      expect(sent).toEqual(['END', 'END']);
    });

    it('offers no jump once the agent ended, while its shell still runs', async () => {
      agentScreen.rows = ['Welcome', '❯ Fix the restore', '', 'Done.'];
      const { rerender } = await openActivity({ history });
      await userEvent.click(screen.getByRole('button', message));
      await screen.findByRole('button', back);
      rerender(<Harness state="ended" />);
      expect(screen.getByText('Fix the restore')).toBeInTheDocument();
      expect(screen.queryByRole('button', message)).toBeNull();
      expect(screen.queryByRole('button', back)).toBeNull();
    });

    it('reports a failed lookup without claiming the message is gone', async () => {
      agentScreen.rows = ['Welcome', 'Nothing here'];
      await openActivity({ history });
      await userEvent.click(screen.getByRole('button', message));
      expect(
        await screen.findByText('Couldn’t find this message in the terminal.', undefined, {
          timeout: 4000,
        }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', back)).toBeNull();
    });

    it('shows the messages as text for an agent without a history to move through', async () => {
      await openActivity({});
      expect(screen.getByText('Fix the restore')).toBeInTheDocument();
      expect(screen.queryByRole('button', message)).toBeNull();
    });
  });

  describe('with a request of the agent to look at artifacts', () => {
    const asks = (id: number): ArtifactRequest => ({
      id,
      sessionId: 's1',
      artifactIds: [7],
      note: 'Read option 2.',
      at: 1000,
      canPairWithQuestion: true,
    });
    const arrives = (client: QueryClient, request: ArtifactRequest | null, current = session()) =>
      act(() =>
        client.setQueryData(keys.overview('s1'), {
          ...withPhases(twoPhases, [plan])['overview.get'](),
          artifactRequest: request,
          session: current,
        }),
      );
    const agentAsks = { name: 'The agent asks you to look' };

    const reviewQuestion = session({
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Do you approve the plan?',
      attentionOptions: ['Approve', 'Revise'],
      updatedAt: 1200,
    });

    it('keeps Artifacts open when the turn ends with a review question', async () => {
      const { client } = setupArtifacts(twoPhases);
      await phasesRegion();
      const request = { ...asks(1), at: 1100 };
      arrives(client, request);
      await screen.findByText('Read option 2.');
      arrives(client, request, reviewQuestion);
      const activity = await sideTab(/Activity/);
      expect(await within(activity).findByRole('img', agentAsks)).toBeVisible();
      expect(await sideTab(/Artifacts/)).toHaveAttribute('aria-selected', 'true');
      await userEvent.click(activity);
      expect(screen.getByRole('button', { name: 'Approve' })).toBeVisible();
    });

    it.each([
      ['pending', 'Activity'],
      ['pending after reconnect', 'Activity'],
      ['cleared', 'Artifacts'],
      ['cleared during refresh', 'Artifacts'],
      ['pending during refresh', 'Activity'],
    ] as const)(
      'waits for Git to confirm a remembered question is %s before choosing %s',
      async (status, side) => {
        const { client } = setupArtifacts(twoPhases);
        await phasesRegion();
        const git = {
          items: [prItem(7, { waiting: [{ ...waitingComment(), question: 'Retry?' }] })],
          hosts: [],
          threads: [],
        };
        act(() => {
          client.setQueryData(keys.git('s1'), git);
        });
        await screen.findByText('Retry?');
        arrives(client, asks(1));
        await screen.findByText('Read option 2.');
        const reload = Promise.withResolvers<typeof git>();
        installBridge({ 'git.get': () => reload.promise });
        const refresh = status.endsWith('during refresh');
        const query = { queryKey: keys.git('s1') };
        const loading = refresh ? client.invalidateQueries(query) : client.resetQueries(query);
        if (refresh) await waitFor(() => expect(client.isFetching(query)).toBe(1));
        else
          await waitFor(() =>
            expect(screen.queryByRole('tab', { name: /Repositories/ })).toBeNull(),
          );
        arrives(client, asks(1), reviewQuestion);
        await screen.findByRole('tab', { name: /Activity/ });
        expect(await sideTab(/Artifacts/)).toHaveAttribute('aria-selected', 'true');
        if (status === 'pending after reconnect') {
          reload.reject(new Error('Offline'));
          await act(() => loading);
          await waitFor(() => expect(client.getQueryState(keys.git('s1'))?.status).toBe('error'));
          expect(await sideTab(/Artifacts/)).toHaveAttribute('aria-selected', 'true');
          act(() => {
            client.setQueryData(keys.git('s1'), git);
          });
        } else {
          reload.resolve(status.startsWith('pending') ? git : { ...git, items: [] });
          await act(() => loading);
        }
        await waitFor(() =>
          expect(screen.getByRole('tab', { name: new RegExp(side) })).toHaveAttribute(
            'aria-selected',
            'true',
          ),
        );
      },
    );

    it('opens Activity for a Git question alongside the review question', async () => {
      const { client } = setupArtifacts(twoPhases);
      await phasesRegion();
      arrives(client, asks(1), reviewQuestion);
      await screen.findByText('Read option 2.');
      act(() => {
        client.setQueryData(keys.git('s1'), {
          items: [
            prItem(7, { waiting: [{ ...waitingComment(), question: 'Retry?', askedAt: 1300 }] }),
          ],
          hosts: [],
          threads: [],
        });
      });
      expect(await screen.findByText('Retry?')).toBeVisible();
    });

    const mixed = [
      plan,
      artifact({
        id: 8,
        kind: 'issue',
        title: 'Fix import',
        url: 'https://github.com/acme/widgets/issues/8',
      }),
    ];

    it('keeps the requested file in view when the review lists an issue first', async () => {
      const { client } = setupArtifacts(twoPhases, [], mixed);
      await phasesRegion();
      const overview = {
        ...withPhases(twoPhases, mixed)['overview.get'](),
        artifactRequest: { ...asks(1), artifactIds: [8, 7] },
      };
      act(() => client.setQueryData(keys.overview('s1'), overview));
      await userEvent.click(await screen.findByRole('button', { name: '1 in Artifacts' }));
      act(() => visibleTextarea(agentRegion()).focus());
      act(() => client.setQueryData(keys.overview('s1'), { ...overview, session: reviewQuestion }));
      expect(await within(await sideTab(/Activity/)).findByRole('img', agentAsks)).toBeVisible();
      expect(await sideTab(/Artifacts/)).toHaveAttribute('aria-selected', 'true');
    });

    it.each([
      {
        kind: 'permission',
        canPairWithQuestion: true,
        attention: 'Allow running tests?',
        when: 'during review',
      },
      {
        kind: 'question',
        canPairWithQuestion: false,
        attention: 'Retry the failed check?',
        when: 'in a later turn',
      },
    ] as const)(
      'opens Activity for a $kind prompt $when',
      async ({ kind, canPairWithQuestion, attention }) => {
        const { client } = setupArtifacts(twoPhases);
        await phasesRegion();
        const request = asks(1);
        arrives(client, request);
        await screen.findByText('Read option 2.');
        arrives(
          client,
          { ...request, canPairWithQuestion },
          session({ state: 'needs_you', attentionKind: kind, attention, updatedAt: 1200 }),
        );
        expect(await screen.findByText(attention)).toBeVisible();
        expect(await sideTab(/Activity/)).toHaveAttribute('aria-selected', 'true');
      },
    );

    it('keeps mixed review requests reachable when only one tab fits', async () => {
      fitSideTabs(1);
      const { client } = setupArtifacts(twoPhases, [], mixed);
      await userEvent.click(await sideTab(/^Phases$/));
      act(() =>
        client.setQueryData(keys.overview('s1'), {
          ...withPhases(twoPhases, mixed)['overview.get'](),
          artifactRequest: { ...asks(1), artifactIds: [7, 8] },
        }),
      );
      await userEvent.click(
        await screen.findByRole('button', { name: /More tabs.*review artifacts and repositories/ }),
      );
      const repositories = screen.getByRole('button', { name: /Repositories/ });
      expect(within(repositories).getByRole('img', agentAsks)).toBeVisible();
      await userEvent.click(repositories);
      await userEvent.click(screen.getByRole('button', { name: '1 in Artifacts' }));
      expect(await sideTab(/^Artifacts 1$/)).toHaveFocus();
      expect(screen.getByRole('button', { name: /More tabs.*review repositories/ })).toBeVisible();
      await userEvent.click(screen.getByRole('button', { name: '1 in Repositories' }));
      expect(await sideTab(/^Repositories$/)).toHaveFocus();
      expect(screen.getByRole('button', { name: /More tabs.*review artifacts/ })).toBeVisible();
    });

    it('announces a request on More tabs when Artifacts does not fit', async () => {
      fitSideTabs(1);
      const { client } = setupArtifacts(twoPhases);
      await userEvent.click(await sideTab(/^Phases$/));
      arrives(client, asks(1));
      expect(
        await screen.findByRole('button', { name: /More tabs.*review artifacts/ }),
      ).toBeVisible();
      arrives(client, null);
      expect(await screen.findByRole('button', { name: 'More tabs' })).toBeVisible();
    });

    it('opens the artifacts once, and keeps the focus in the agent terminal', async () => {
      const { client } = setupArtifacts(twoPhases);
      const phasesTab = await sideTab(/^Phases$/);
      const agent = visibleTextarea(agentRegion());
      act(() => agent.focus());
      arrives(client, asks(1));
      expect(await screen.findByText('Read option 2.')).toBeInTheDocument();
      expect(agent).toHaveFocus();
      await userEvent.click(phasesTab);
      arrives(client, { ...asks(1), note: 'Read option 3.' });
      await waitFor(() =>
        expect(client.getQueryData(['overview', 's1'])).toMatchObject({
          artifactRequest: { note: 'Read option 3.' },
        }),
      );
      expect(phasesTab).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('img', agentAsks)).toBeInTheDocument();
      act(() => agent.focus());
      arrives(client, asks(2));
      expect(await screen.findByText('Read option 2.')).toBeInTheDocument();
      expect(screen.queryByRole('img', agentAsks)).toBeNull();
    });

    const permission = session({
      state: 'needs_you',
      attentionKind: 'permission',
      attention: 'Allow running tests?',
      updatedAt: 1200,
    });
    const combined = 'Review requested';

    it('leaves Activity for the artifacts, also when Activity has the focus', async () => {
      const { client } = setupArtifacts(twoPhases);
      await userEvent.click(await sideTab(/^Activity$/));
      await userEvent.click(screen.getByRole('button', { name: 'My messages' }));
      arrives(client, asks(1));
      expect(await screen.findByText('Read option 2.')).toBeVisible();
      expect(await sideTab(/^Artifacts 1$/)).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('link', { name: plan.title })).toHaveFocus();
    });

    it('returns to the artifacts when the prompt that opened Activity is gone', async () => {
      const { client } = setupArtifacts(twoPhases);
      await phasesRegion();
      const agent = visibleTextarea(agentRegion());
      act(() => agent.focus());
      arrives(client, asks(1));
      await screen.findByText('Read option 2.');
      arrives(client, asks(1), permission);
      expect(await screen.findByText('Allow running tests?')).toBeVisible();
      expect(screen.getByText(combined)).toBeVisible();
      arrives(client, asks(1));
      await waitFor(async () =>
        expect(await sideTab(/^Artifacts 1$/)).toHaveAttribute('aria-selected', 'true'),
      );
      expect(agent).toHaveFocus();
    });

    it('moves the focus to the artifact when the focused answer button goes away', async () => {
      const { client } = setupArtifacts(twoPhases);
      await phasesRegion();
      arrives(client, asks(1), permission);
      await userEvent.click(await sideTab(/Activity/));
      act(() => screen.getByRole('button', { name: 'Allow once' }).focus());
      arrives(client, asks(1));
      await waitFor(() => expect(screen.getByRole('link', { name: plan.title })).toHaveFocus());
    });

    it('moves the focus to the artifact only after an open dialog closes', async () => {
      const { client } = setupArtifacts(twoPhases);
      await userEvent.click(await sideTab(/^Activity$/));
      await userEvent.click(screen.getByRole('button', { name: 'My messages' }));
      const dialog = render(
        <Dialog label="New session" onClose={vi.fn()}>
          <input aria-label="Folder" />
        </Dialog>,
      );
      arrives(client, asks(1));
      expect(await screen.findByText('Read option 2.')).toBeVisible();
      expect(screen.getByLabelText('Folder')).toHaveFocus();
      dialog.unmount();
      await waitFor(() => expect(screen.getByRole('link', { name: plan.title })).toHaveFocus());
    });

    it('moves the focus to the newest request after a dialog closes', async () => {
      const notes = artifact({ id: 10, title: 'Retry notes' });
      const { client } = setupArtifacts(twoPhases, [], [plan, notes]);
      const requests = (id: number, artifactId: number, note: string) =>
        act(() =>
          client.setQueryData(keys.overview('s1'), {
            ...withPhases(twoPhases, [plan, notes])['overview.get'](),
            artifactRequest: { ...asks(id), artifactIds: [artifactId], note },
          }),
        );
      await userEvent.click(await sideTab(/^Activity$/));
      await userEvent.click(screen.getByRole('button', { name: 'My messages' }));
      const dialog = render(
        <Dialog label="New session" onClose={vi.fn()}>
          <input aria-label="Folder" />
        </Dialog>,
      );
      requests(1, plan.id, 'Read the plan.');
      await screen.findByText('Read the plan.');
      requests(2, notes.id, 'Read the notes.');
      await screen.findByText('Read the notes.');
      dialog.unmount();
      await waitFor(() => expect(screen.getByRole('link', { name: notes.title })).toHaveFocus());
    });

    it('moves the focus to a requested issue that the filter hid', async () => {
      const pull = artifact({
        id: 9,
        kind: 'pr',
        title: 'Retry imports',
        url: 'https://github.com/acme/widgets/pull/9',
      });
      const both = [pull, mixed[1]!];
      const { client } = setupArtifacts(twoPhases, [], both);
      await userEvent.click(await sideTab(/Activity/));
      await userEvent.click(screen.getByRole('button', { name: 'My messages' }));
      act(() =>
        client.setQueryData(keys.overview('s1'), {
          ...withPhases(twoPhases, both)['overview.get'](),
          artifactRequest: { ...asks(1), artifactIds: [8] },
        }),
      );
      await waitFor(() => expect(screen.getByRole('link', { name: /Issue #8/ })).toHaveFocus());
    });

    it('does not repeat a request for only artifacts in Activity', async () => {
      const { client } = setupArtifacts(twoPhases);
      await phasesRegion();
      arrives(client, asks(1));
      await screen.findByText('Read option 2.');
      const activity = await sideTab(/^Activity$/);
      await userEvent.click(activity);
      expect(activity).toHaveAttribute('aria-selected', 'true');
      expect(screen.queryByText(combined)).toBeNull();
      expect(within(await sideTab(/Artifacts/)).getByRole('img', agentAsks)).toBeVisible();
    });

    it('keeps a question and a new request together in Activity while the owner works there', async () => {
      const { client } = setupArtifacts(twoPhases);
      await phasesRegion();
      arrives(client, null, reviewQuestion);
      await userEvent.click(await screen.findByRole('button', { name: 'My messages' }));
      arrives(client, asks(1), reviewQuestion);
      expect(await screen.findByText(combined)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Approve' })).toBeVisible();
    });

    it('lists a request for files and issues together in Activity', async () => {
      const { client } = setupArtifacts(twoPhases, [], mixed);
      await phasesRegion();
      act(() =>
        client.setQueryData(keys.overview('s1'), {
          ...withPhases(twoPhases, mixed)['overview.get'](),
          artifactRequest: { ...asks(1), artifactIds: [7, 8] },
        }),
      );
      await screen.findByText('Read option 2.');
      await userEvent.click(await sideTab(/Activity/));
      expect(screen.getByText(combined)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Fix import' })).toBeVisible();
    });

    it('stays at the artifacts when the request ends', async () => {
      const { client } = setupArtifacts(twoPhases);
      await sideTab(/^Phases$/);
      arrives(client, asks(1));
      await screen.findByText('Read option 2.');
      arrives(client, null);
      await waitFor(() => expect(screen.queryByText('Read option 2.')).toBeNull());
      expect(await sideTab(/^Artifacts 1$/)).toHaveAttribute('aria-selected', 'true');
    });

    it('does not hide the shell that the owner types in', async () => {
      const { client } = setupArtifacts(twoPhases, [1]);
      const [row] = await rows();
      const shellTextarea = visibleTextarea(row!);
      act(() => shellTextarea.focus());
      arrives(client, asks(1));
      expect(await screen.findByRole('img', agentAsks)).toBeInTheDocument();
      expect(shellTextarea).toHaveFocus();
      expect(row).toBeVisible();
    });

    it('does not hide the shells while a dialog is open', async () => {
      const { client } = setupArtifacts(twoPhases, [1]);
      const [row] = await rows();
      const dialog = render(
        <Dialog label="Open the file" onClose={vi.fn()}>
          <button type="button">Open</button>
        </Dialog>,
      );
      arrives(client, asks(1));
      expect(await screen.findByRole('img', agentAsks)).toBeInTheDocument();
      expect(row).toBeVisible();
      dialog.unmount();
    });

    it('opens the artifacts in a hidden Terminal tab, also while a dialog is open elsewhere', async () => {
      const { client, rerender } = setupArtifacts(twoPhases);
      await sideTab(/^Phases$/);
      rerender(<Harness visible={false} />);
      const dialog = render(
        <Dialog label="Remove the worktree" onClose={vi.fn()}>
          <button type="button">Remove</button>
        </Dialog>,
      );
      arrives(client, asks(1));
      await waitFor(() =>
        expect(client.getQueryData(['overview', 's1'])).toMatchObject({
          artifactRequest: { id: 1 },
        }),
      );
      dialog.unmount();
      rerender(<Harness visible />);
      expect(await sideTab(/^Artifacts 1$/)).toHaveAttribute('aria-selected', 'true');
    });
  });

  it('focuses the first shell when it opens over the activity', async () => {
    const { openShells } = setupArtifacts();
    await userEvent.click(await sideTab(/^Activity$/));
    await openShells([1]);
    expect(await sideTab(/^Shells 1$/)).toHaveAttribute('aria-selected', 'true');
    expect(visibleTextarea((await rows())[0]!)).toHaveFocus();
  });

  it('focuses a restarted shell even when it comes first in creation order', async () => {
    const { openShells } = setupArtifacts([], [2]);
    await rows();
    await userEvent.click(await sideTab(/^Activity$/));
    await openShells([1, 2]);
    expect(visibleTextarea((await rows())[1]!)).toHaveFocus();
  });

  it('focuses the new shell when a dialog closes with no control to return to', async () => {
    const { openShells } = setupArtifacts();
    await userEvent.click(await sideTab(/^Activity$/));
    (document.activeElement as HTMLElement).blur();
    const dialog = render(
      <Dialog label="Open the file" onClose={vi.fn()}>
        <input aria-label="File" />
      </Dialog>,
    );
    await openShells([1]);
    const shell = visibleTextarea((await rows())[0]!);
    expect(screen.getByLabelText('File')).toHaveFocus();
    dialog.unmount();
    await waitFor(() => expect(shell).toHaveFocus());
  });

  it('focuses the newly opened tab even when the last focused shell was in another row', async () => {
    const { openShells } = setupArtifacts([], [1, 2]);
    const [top, bottom] = await rows();
    act(() => visibleTextarea(bottom!).focus());
    await userEvent.click(await sideTab(/^Activity$/));
    await openShells([1, 2, 3]);
    await waitFor(() => expect(selectedTab(top!)).toBe('Shell 3'));
    expect(visibleTextarea(top!)).toHaveFocus();
  });

  describe('for a session in a project', () => {
    beforeEach(() => localStorage.clear());

    /** Renders a project session. The overview answers once overviewReady resolves. */
    const setupProject = (
      shells: number,
      phases: Phase[] = [],
      overviewReady: Promise<void> = Promise.resolve(),
    ) => {
      const answers = withPhases(phases);
      const bridge = installBridge({
        ...answers,
        'overview.get': async () => {
          await overviewReady;
          return answers['overview.get']();
        },
        'projects.get': (): ProjectView => ({
          project: {
            id: 'p1',
            name: 'Session export',
            summary: '',
            ownerId: 'm1',
            createdAt: 0,
            updatedAt: 0,
          },
          steps: [
            { id: 'a', title: 'Agree on the format', state: 'next', sessionId: null, links: [] },
          ],
          sessionIds: ['s1'],
          repositories: [],
          pending: [],
        }),
        'sessions.list': () => [session()],
        'config.get': () => defaultConfig(),
        'terminals.list': () => [
          terminal({}),
          ...Array.from({ length: shells }, (_, index) => shell(index + 1)),
        ],
        'terminals.attach': () => ({ buffer: '', end: 0 }),
        'terminals.detach': () => null,
        'terminals.resize': () => null,
      });
      return { ...bridge, ...renderWithQueries(<Harness projectId="p1" />) };
    };

    it('shows the steps of the project before the session reports phases', async () => {
      setupProject(0);
      const track = await within(await phasesRegion()).findByRole('group', {
        name: 'Steps of the project',
      });
      expect(within(track).getByRole('img', { name: /Agree on the format/ })).toBeVisible();
    });

    it('shows the phases below the steps once the phases of a project session load', async () => {
      const overview = Promise.withResolvers<void>();
      const { request } = setupProject(0, twoPhases, overview.promise);
      // The agent terminal attaches once the list of terminals loads, before the overview.
      await waitFor(() =>
        expect(request).toHaveBeenCalledWith('terminals.attach', expect.anything()),
      );
      overview.resolve();
      const region = await phasesRegion();
      expect(
        await within(region).findByRole('group', { name: 'Steps of the project' }),
      ).toBeVisible();
      expect(within(region).getByText('Plan the change')).toBeInTheDocument();
    });

    it('starts a phase closed after a report without phases', async () => {
      const build = (stepId: string): Phase[] => [
        {
          title: 'Build',
          state: 'next',
          stepId,
          items: [{ title: `Part of ${stepId}`, state: 'next' }],
        },
      ];
      const { client } = setupProject(0, build('a'));
      const toggle = () => screen.findByRole('button', { name: /Build/ });
      await userEvent.click(await toggle());
      expect(await toggle()).toHaveAttribute('aria-expanded', 'true');
      const report = (phases: Phase[]) =>
        act(() => client.setQueryData(keys.overview('s1'), withPhases(phases)['overview.get']()));
      report([]);
      expect(await screen.findByText('This session reported no phases yet.')).toBeVisible();
      report(build('b'));
      expect(await toggle()).toHaveAttribute('aria-expanded', 'false');
    });

    it('offers a Phases tab beside the shells before the session reports phases', async () => {
      setupProject(1);
      expect(await rows()).toHaveLength(1);
      await userEvent.click(await sideTab(/^Phases$/));
      expect(await phasesRegion()).toBeInTheDocument();
    });
  });
});

describe('TerminalView speech', () => {
  it('shows a speech error of the session while its agent does not run', async () => {
    installBridge({
      'config.get': () => defaultConfig(),
      'terminals.list': () => [],
    });
    renderWithQueries(
      <SpeechContext
        value={{
          view: { phase: 'error', message: 'The text was not sent.' },
          target: 's1',
          cancelDraft: vi.fn(),
          talk: vi.fn(() => true),
          dismiss: vi.fn(),
        }}
      >
        <Harness />
      </SpeechContext>,
    );
    expect(await screen.findByText('The agent is not running.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The text was not sent.');
    expect(screen.queryByRole('button', { name: 'Start listening' })).not.toBeInTheDocument();
  });
});
