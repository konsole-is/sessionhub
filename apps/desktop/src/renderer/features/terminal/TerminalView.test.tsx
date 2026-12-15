import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultConfig, type Terminal } from '@sessionhub/protocol';
import { FocusZonesProvider, useZoneRegistry } from '../../keys/FocusZones.tsx';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import type { Placement } from './placement.ts';
import { TerminalView } from './TerminalView.tsx';

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    buffer = { active: { type: 'normal' }, onBufferChange() {} };
    loadAddon() {}
    textarea: HTMLTextAreaElement | null = null;
    open(element: HTMLElement) {
      this.textarea = document.createElement('textarea');
      this.textarea.className = 'xterm-helper-textarea';
      element.append(this.textarea);
    }
    attachCustomKeyEventHandler() {}
    onData() {}
    onResize() {}
    focus() {
      this.textarea?.focus();
    }
    hasSelection() {
      return false;
    }
    write() {}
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

function Harness() {
  const zones = useZoneRegistry();
  const [placement, setPlacement] = useState<Placement>([]);
  return (
    <FocusZonesProvider value={zones}>
      <TerminalView
        session={session({ state: 'idle' })}
        connectionEpoch={1}
        placement={placement}
        onPlacement={setPlacement}
      />
    </FocusZonesProvider>
  );
}

function setup(shells: number, shellColumns?: number) {
  const config = defaultConfig();
  if (shellColumns) config.terminal.shellColumns = shellColumns;
  const bridge = installBridge({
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

const columns = () => screen.findAllByRole('region', { name: 'Shell' });
const tabNames = (column: HTMLElement) =>
  within(column)
    .queryAllByRole('tab')
    .map((tab) => tab.textContent);
const selectedTab = (column: HTMLElement) =>
  within(column)
    .getAllByRole('tab')
    .find((tab) => tab.getAttribute('aria-selected') === 'true')?.textContent;
const visibleTextarea = (region: HTMLElement) =>
  [...region.querySelectorAll<HTMLElement>('.xterm-helper-textarea')].find(
    (textarea) => !textarea.closest('[hidden]'),
  )!;
const pressTabKey = (target: HTMLElement, code: 'PageDown' | 'PageUp') =>
  fireEvent.keyDown(target, { key: code, code, ctrlKey: true });

describe('TerminalView shell columns', () => {
  beforeEach(() => {
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('opens a third shell as the second tab of the first column, with the default of two columns', async () => {
    setup(3);
    const [first, second] = await columns();
    expect(await screen.findAllByRole('region', { name: 'Shell' })).toHaveLength(2);
    expect(tabNames(first!)).toEqual(['Shell 1', 'Shell 3']);
    expect(selectedTab(first!)).toBe('Shell 3');
    expect(tabNames(second!)).toEqual([]);
    expect(within(second!).getByText('Shell 2')).toBeInTheDocument();
  });

  it('keeps to the most columns that the configuration gives', async () => {
    setup(3, 1);
    expect(await screen.findByRole('tab', { name: 'Shell 3' })).toBeInTheDocument();
    const found = await columns();
    expect(found).toHaveLength(1);
    expect(tabNames(found[0]!)).toEqual(['Shell 1', 'Shell 2', 'Shell 3']);
  });

  it('switches tabs in the focused column on Ctrl+Page Down and Up, and moves the focus with them', async () => {
    setup(5);
    await screen.findByRole('tab', { name: 'Shell 5' });
    const [first] = await columns();
    act(() => visibleTextarea(first!).focus());
    expect(pressTabKey(visibleTextarea(first!), 'PageUp')).toBe(false);
    expect(selectedTab(first!)).toBe('Shell 3');
    expect(visibleTextarea(first!)).toHaveFocus();
    pressTabKey(visibleTextarea(first!), 'PageUp');
    pressTabKey(visibleTextarea(first!), 'PageUp');
    expect(selectedTab(first!)).toBe('Shell 1');
    pressTabKey(visibleTextarea(first!), 'PageDown');
    expect(selectedTab(first!)).toBe('Shell 3');
    expect(visibleTextarea(first!)).toHaveFocus();
  });

  it('switches no tab of another column', async () => {
    setup(4);
    await screen.findByRole('tab', { name: 'Shell 4' });
    const [first, second] = await columns();
    act(() => visibleTextarea(second!).focus());
    pressTabKey(visibleTextarea(second!), 'PageUp');
    expect(selectedTab(second!)).toBe('Shell 2');
    expect(selectedTab(first!)).toBe('Shell 3');
  });

  it('leaves Ctrl+Page Down to the agent terminal', async () => {
    setup(3);
    await screen.findByRole('tab', { name: 'Shell 3' });
    const agent = visibleTextarea(screen.getByRole('region', { name: 'Agent terminal' }));
    act(() => agent.focus());
    expect(pressTabKey(agent, 'PageDown')).toBe(true);
  });

  it('opens a tab on a click, and keeps the terminal of a hidden tab', async () => {
    const { request } = setup(3);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Shell 1' }));
    const [first] = await columns();
    expect(selectedTab(first!)).toBe('Shell 1');
    await user.click(screen.getByRole('tab', { name: 'Shell 3' }));
    expect(request.mock.calls.filter(([method]) => method === 'terminals.detach')).toEqual([]);
    expect(request.mock.calls.filter(([method]) => method === 'terminals.attach')).toHaveLength(4);
  });

  it('closes the shell of the open tab, and puts the focus on the next tab of its column', async () => {
    let open = [1, 2, 3, 4, 5];
    installBridge({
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
    const { client } = renderWithQueries(<Harness />);
    await screen.findByRole('tab', { name: 'Shell 5' });
    const [first] = await columns();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Shell 3' }));
    act(() => visibleTextarea(first!).focus());
    // As Ctrl+Shift+W does, the click leaves the focus in the terminal.
    act(() => within(first!).getByRole('button', { name: 'Close shell' }).click());
    await waitFor(() => expect(open).not.toContain(3));
    await act(() => client.invalidateQueries({ queryKey: ['terminals'] }));
    await waitFor(() => expect(tabNames(first!)).toEqual(['Shell 1', 'Shell 5']));
    expect(selectedTab(first!)).toBe('Shell 5');
    expect(visibleTextarea(first!)).toHaveFocus();
  });
});

describe('TerminalView column widths', () => {
  beforeEach(() => {
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const handle = (name: string) => screen.getByRole('separator', { name });

  it('shows a handle between the agent terminal and the shells, and between two shell columns', async () => {
    setup(2);
    await screen.findByRole('separator', { name: 'Shell column 1 width' });
    expect(handle('Agent terminal width')).toBeInTheDocument();
    expect(screen.getAllByRole('separator')).toHaveLength(2);
  });

  it('shows no handle without a shell', async () => {
    setup(0);
    await screen.findByRole('region', { name: 'Agent terminal' });
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('follows a drag, and keeps the width after a remount', async () => {
    const first = setup(1);
    await screen.findByRole('separator', { name: 'Agent terminal width' });
    expect(handle('Agent terminal width')).toHaveAttribute('aria-valuenow', '60');
    fireEvent.pointerDown(handle('Agent terminal width'), { clientX: 600, pointerId: 1 });
    fireEvent.pointerMove(handle('Agent terminal width'), { clientX: 700, pointerId: 1 });
    fireEvent.pointerUp(handle('Agent terminal width'), { pointerId: 1 });
    expect(handle('Agent terminal width')).toHaveAttribute('aria-valuenow', '70');
    const [column] = await columns();
    expect(column!.style.flexGrow).toBe('0.3');
    first.unmount();
    setup(1);
    expect(await screen.findByRole('separator', { name: 'Agent terminal width' })).toHaveAttribute(
      'aria-valuenow',
      '70',
    );
  });

  it('moves with Left and Right while it has the focus, between two shell columns too', async () => {
    setup(2);
    const between = await screen.findByRole('separator', { name: 'Shell column 1 width' });
    expect(between).toHaveAttribute('aria-valuenow', '25');
    act(() => between.focus());
    fireEvent.keyDown(between, { key: 'ArrowRight', code: 'ArrowRight' });
    expect(between).toHaveAttribute('aria-valuenow', '27');
    fireEvent.keyDown(between, { key: 'ArrowLeft', code: 'ArrowLeft', shiftKey: true });
    expect(between).toHaveAttribute('aria-valuenow', '20');
    expect(handle('Agent terminal width')).toHaveAttribute('aria-valuenow', '50');
  });

  it('gives no column less than the smallest width', async () => {
    setup(1);
    const agent = await screen.findByRole('separator', { name: 'Agent terminal width' });
    fireEvent.pointerDown(agent, { clientX: 600, pointerId: 1 });
    fireEvent.pointerMove(agent, { clientX: 5000, pointerId: 1 });
    expect(agent).toHaveAttribute('aria-valuenow', '84');
    fireEvent.pointerMove(agent, { clientX: -5000, pointerId: 1 });
    expect(agent).toHaveAttribute('aria-valuenow', '16');
  });

  it('shares the width equally on a double click', async () => {
    setup(2);
    const agent = await screen.findByRole('separator', { name: 'Agent terminal width' });
    fireEvent.doubleClick(agent);
    expect(agent).toHaveAttribute('aria-valuenow', '33');
    expect(handle('Shell column 1 width')).toHaveAttribute('aria-valuenow', '33');
  });
});
