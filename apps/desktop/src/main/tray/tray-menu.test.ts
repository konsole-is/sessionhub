import { expect, it, vi } from 'vitest';
import type { TrayView } from '../../shared/tray-view.ts';
import { trayMenu } from './tray-menu.ts';

const actions = () => ({ open: vi.fn(), openSession: vi.fn(), openPanel: vi.fn(), quit: vi.fn() });
const view = (over: Partial<TrayView> = {}): TrayView => ({
  waiting: 0,
  working: 1,
  summary: '1 working',
  rows: [{ id: 's1', title: 'Fix the cart', state: 'working' }],
  more: 0,
  ...over,
});
const labels = (items: ReturnType<typeof trayMenu>) =>
  items.map((item) => (item.type === 'separator' ? '-' : item.label));

it('lists the summary, the sessions and the actions', () => {
  expect(labels(trayMenu(view({ more: 3 }), actions()))).toEqual([
    '1 working',
    'Fix the cart',
    '3 more…',
    '-',
    'Open sessionhub',
    'Show floating panel',
    '-',
    'Quit (agents keep working)',
  ]);
});

it('names how the pull request of a review ended, and marks the review as done', () => {
  const rows: TrayView['rows'] = [
    { id: 's1', title: `Review ${'x'.repeat(80)}`, state: 'idle', ended: 'merged' },
    { id: 's2', title: 'Review #8', state: 'idle' },
  ];
  const dot = vi.fn();
  const items = trayMenu(view({ rows }), actions(), dot);
  expect(labels(items).slice(1, 3)).toEqual([`Review ${'x'.repeat(52)}… · Merged`, 'Review #8']);
  expect(dot.mock.calls).toEqual([
    ['idle', true],
    ['idle', false],
  ]);
});

it('runs the action of each item', () => {
  const run = actions();
  const items = trayMenu(view({ more: 1 }), run);
  const click = (label: string) =>
    (items.find((item) => item.label === label)!.click as () => void)();
  click('Fix the cart');
  expect(run.openSession).toHaveBeenCalledWith('s1');
  click('1 more…');
  click('Open sessionhub');
  expect(run.open).toHaveBeenCalledTimes(2);
  click('Show floating panel');
  expect(run.openPanel).toHaveBeenCalledOnce();
  click('Quit (agents keep working)');
  expect(run.quit).toHaveBeenCalledOnce();
});

it('shows a title as it is, also with an ampersand, and cuts a long one', () => {
  const rows = ['Search & filters', 'x'.repeat(80)].map((title, index) => ({
    id: `s${index}`,
    title,
    state: 'idle' as const,
  }));
  // A single ampersand marks a shortcut letter in a menu.
  expect(labels(trayMenu(view({ rows }), actions())).slice(1, 3)).toEqual([
    'Search && filters',
    `${'x'.repeat(59)}…`,
  ]);
});
