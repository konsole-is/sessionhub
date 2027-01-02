import { describe, expect, it } from 'vitest';
import { itemStep, nextZone, type Layout, type Move, type Zone } from './focus-map.ts';

const sessions: Zone = { kind: 'sessions' };
const name: Zone = { kind: 'name' };
const buttons: Zone = { kind: 'buttons' };
const tabs: Zone = { kind: 'tabs' };
const panel: Zone = { kind: 'panel' };
const agent: Zone = { kind: 'agent' };
const shell = (row: number): Zone => ({ kind: 'shell', row });
const sideBody: Zone = { kind: 'sideBody' };
const page: Zone = { kind: 'page' };
const agentBar: Zone = { kind: 'agentBar' };
const shellBar = (row: number): Zone => ({ kind: 'shellBar', row });
const sideTabs: Zone = { kind: 'sideTabs' };

const twoShells: Layout = {
  shellRows: 2,
  tab: 'terminal',
  lastShellRow: null,
  sideBody: false,
  page: false,
  sideTabs: false,
};

describe('nextZone', () => {
  const pageShown: Layout = { ...twoShells, shellRows: 0, page: true };

  it('goes from the sessions list to the page when one shows, and back', () => {
    expect(nextZone(sessions, 'right', pageShown)).toEqual(page);
    expect(nextZone(page, 'left', pageShown)).toEqual(sessions);
  });

  it.each<Move>(['up', 'down', 'right'])('goes nowhere from the page on Shift %s', (move) => {
    expect(nextZone(page, move, pageShown)).toBeNull();
  });

  it.each<[string, Zone, Move, Layout, Zone]>([
    ['agent terminal, Shift Left: sessions list', agent, 'left', twoShells, sessions],
    ['agent terminal, Shift Right: top shell row', agent, 'right', twoShells, shell(0)],
    ['shell row, Shift Down: the row below', shell(0), 'down', twoShells, shell(1)],
    ['shell row, Shift Up: its header', shell(1), 'up', twoShells, shellBar(1)],
    ['any shell row, Shift Left: agent terminal', shell(1), 'left', twoShells, agent],
    ['agent terminal, Shift Up: its header', agent, 'up', twoShells, agentBar],
    ['tab row, Shift Up: session name', tabs, 'up', twoShells, name],
    ['tab row, Shift Down: the terminal', tabs, 'down', twoShells, agent],
    ['session name, Shift Right: header buttons', name, 'right', twoShells, buttons],
    ['session name, Shift Down: tab row', name, 'down', twoShells, tabs],
    ['header buttons, Shift Left past the first: session name', buttons, 'left', twoShells, name],
    ['header buttons, Shift Down: tab row', buttons, 'down', twoShells, tabs],
    ['sessions list, Shift Right: agent terminal', sessions, 'right', twoShells, agent],
    ['session name, Shift Left: sessions list', name, 'left', twoShells, sessions],
    ['tab row, Shift Left past the first tab: sessions list', tabs, 'left', twoShells, sessions],
    ['the open tab, Shift Left: sessions list', panel, 'left', twoShells, sessions],
  ])('%s', (_, from, move, layout, to) => {
    expect(nextZone(from, move, layout)).toEqual(to);
  });

  it.each(['changes', 'git', 'review', 'reviews'] as const)(
    'keeps focus in %s when leaving its right panel',
    (tab) => {
      const layout = { ...twoShells, tab, sideBody: true, sideTabs: true };
      expect(nextZone(sideBody, 'left', layout)).toEqual(panel);
      expect(nextZone(sideTabs, 'left', layout)).toEqual(tabs);
      expect(nextZone(tabs, 'right', layout)).toEqual(sideTabs);
      expect(nextZone(panel, 'right', layout)).toEqual(sideBody);
    },
  );

  it('goes from the tab row into the open Overview or Changes tab, and back up', () => {
    expect(
      nextZone(tabs, 'down', {
        shellRows: 0,
        tab: 'overview',
        lastShellRow: null,
        sideBody: false,
        page: false,
        sideTabs: false,
      }),
    ).toEqual(panel);
    expect(
      nextZone(tabs, 'down', {
        shellRows: 0,
        tab: 'changes',
        lastShellRow: null,
        sideBody: false,
        page: false,
        sideTabs: false,
      }),
    ).toEqual(panel);
    expect(
      nextZone(panel, 'up', {
        shellRows: 0,
        tab: 'changes',
        lastShellRow: null,
        sideBody: false,
        page: false,
        sideTabs: false,
      }),
    ).toEqual(tabs);
  });

  it.each<[string, Zone, Move]>([
    ['sessions list, Shift Left', sessions, 'left'],
    ['session name, Shift Up', name, 'up'],
    ['agent terminal, Shift Down', agent, 'down'],
    ['the open tab, Shift Right', panel, 'right'],
    ['bottom shell row, Shift Down', shell(1), 'down'],
    ['shell row, Shift Right', shell(0), 'right'],
  ])('goes nowhere on a move that the table does not list: %s', (_, from, move) => {
    expect(nextZone(from, move, twoShells)).toBeNull();
  });

  it('goes nowhere on Shift Right from the agent terminal when no shell is open', () => {
    expect(
      nextZone(agent, 'right', {
        shellRows: 0,
        tab: 'terminal',
        lastShellRow: null,
        sideBody: false,
        page: false,
        sideTabs: false,
      }),
    ).toBeNull();
  });

  it('goes from the agent terminal to the shell row that last had the focus', () => {
    expect(nextZone(agent, 'right', { ...twoShells, lastShellRow: 1 })).toEqual(shell(1));
  });

  it('goes to the top shell row when the row that last had the focus is gone', () => {
    expect(nextZone(agent, 'right', { ...twoShells, lastShellRow: 2 })).toEqual(shell(0));
  });

  it('goes from the agent terminal to the side body when it shows in place of the shells', () => {
    const bodyShown: Layout = {
      shellRows: 0,
      tab: 'terminal',
      lastShellRow: 1,
      sideBody: true,
      page: false,
      sideTabs: false,
    };
    expect(nextZone(agent, 'right', bodyShown)).toEqual(sideBody);
    expect(nextZone(sideBody, 'left', bodyShown)).toEqual(agent);
    expect(nextZone(sideBody, 'up', bodyShown)).toEqual(tabs);
    expect(nextZone(sideBody, 'right', bodyShown)).toBeNull();
    expect(nextZone(sideBody, 'down', bodyShown)).toBeNull();
  });
});

describe('nextZone in the terminal headers', () => {
  const sideShown: Layout = { ...twoShells, sideTabs: true };
  const bodyShown: Layout = { ...twoShells, shellRows: 0, sideBody: true, sideTabs: true };

  it.each<[string, Zone, Move, Layout, Zone]>([
    ['agent header, Shift Up: tab row', agentBar, 'up', twoShells, tabs],
    ['agent header, Shift Down: agent terminal', agentBar, 'down', twoShells, agent],
    ['agent header, Shift Left: sessions list', agentBar, 'left', twoShells, sessions],
    ['agent header, Shift Right: side tabs', agentBar, 'right', sideShown, sideTabs],
    ['agent header, Shift Right: top shell header', agentBar, 'right', twoShells, shellBar(0)],
    ['shell header, Shift Down: its shell', shellBar(1), 'down', twoShells, shell(1)],
    ['top shell header, Shift Up: tab row', shellBar(0), 'up', twoShells, tabs],
    ['top shell header, Shift Up: side tabs', shellBar(0), 'up', sideShown, sideTabs],
    ['lower shell header, Shift Up: the shell above', shellBar(1), 'up', twoShells, shell(0)],
    ['shell header, Shift Left: agent terminal', shellBar(1), 'left', twoShells, agent],
    ['side body, Shift Up: side tabs', sideBody, 'up', bodyShown, sideTabs],
    ['side tabs, Shift Up: tab row', sideTabs, 'up', sideShown, tabs],
    ['side tabs, Shift Left: agent header', sideTabs, 'left', sideShown, agentBar],
    ['side tabs, Shift Down: side body', sideTabs, 'down', bodyShown, sideBody],
    ['side tabs, Shift Down: top shell header', sideTabs, 'down', sideShown, shellBar(0)],
  ])('%s', (_, from, move, layout, to) => {
    expect(nextZone(from, move, layout)).toEqual(to);
  });

  it.each<[string, Zone, Move]>([
    ['shell header, Shift Right', shellBar(0), 'right'],
    ['side tabs, Shift Right', sideTabs, 'right'],
  ])('goes nowhere on %s', (_, from, move) => {
    expect(nextZone(from, move, sideShown)).toBeNull();
  });
});

describe('itemStep', () => {
  it('steps through the sessions list with Up and Down', () => {
    expect(itemStep(sessions, 'down')).toBe(1);
    expect(itemStep(sessions, 'up')).toBe(-1);
    expect(itemStep(sessions, 'right')).toBeNull();
  });

  it('steps through the header buttons and the tabs with Left and Right', () => {
    for (const zone of [buttons, tabs, agentBar, shellBar(0), sideTabs]) {
      expect(itemStep(zone, 'right')).toBe(1);
      expect(itemStep(zone, 'left')).toBe(-1);
      expect(itemStep(zone, 'up')).toBeNull();
    }
  });

  it('has no items to step through in the other zones', () => {
    for (const zone of [name, panel, agent, shell(0)]) {
      for (const move of ['left', 'right', 'up', 'down'] as const)
        expect(itemStep(zone, move)).toBeNull();
    }
  });
});
