import { describe, expect, it } from 'vitest';
import { itemStep, nextZone, type Layout, type Move, type Zone } from './focus-map.ts';

const sessions: Zone = { kind: 'sessions' };
const name: Zone = { kind: 'name' };
const buttons: Zone = { kind: 'buttons' };
const tabs: Zone = { kind: 'tabs' };
const panel: Zone = { kind: 'panel' };
const agent: Zone = { kind: 'agent' };
const shell = (row: number): Zone => ({ kind: 'shell', row });
const phases: Zone = { kind: 'phases' };
const page: Zone = { kind: 'page' };

const twoShells: Layout = {
  shellRows: 2,
  tab: 'terminal',
  lastShellRow: null,
  phases: false,
  page: false,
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
    ['shell row, Shift Up: the row above', shell(1), 'up', twoShells, shell(0)],
    ['top shell row, Shift Up: tab row', shell(0), 'up', twoShells, tabs],
    ['any shell row, Shift Left: agent terminal', shell(1), 'left', twoShells, agent],
    ['agent terminal, Shift Up: tab row', agent, 'up', twoShells, tabs],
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

  it('goes from the tab row into the open Overview or Changes tab, and back up', () => {
    expect(
      nextZone(tabs, 'down', {
        shellRows: 0,
        tab: 'overview',
        lastShellRow: null,
        phases: false,
        page: false,
      }),
    ).toEqual(panel);
    expect(
      nextZone(tabs, 'down', {
        shellRows: 0,
        tab: 'changes',
        lastShellRow: null,
        phases: false,
        page: false,
      }),
    ).toEqual(panel);
    expect(
      nextZone(panel, 'up', {
        shellRows: 0,
        tab: 'changes',
        lastShellRow: null,
        phases: false,
        page: false,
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
        phases: false,
        page: false,
      }),
    ).toBeNull();
  });

  it('goes from the agent terminal to the shell row that last had the focus', () => {
    expect(nextZone(agent, 'right', { ...twoShells, lastShellRow: 1 })).toEqual(shell(1));
  });

  it('goes to the top shell row when the row that last had the focus is gone', () => {
    expect(nextZone(agent, 'right', { ...twoShells, lastShellRow: 2 })).toEqual(shell(0));
  });

  it('goes from the agent terminal to the phases when they show in place of the shells', () => {
    const phasesShown: Layout = {
      shellRows: 0,
      tab: 'terminal',
      lastShellRow: 1,
      phases: true,
      page: false,
    };
    expect(nextZone(agent, 'right', phasesShown)).toEqual(phases);
    expect(nextZone(phases, 'left', phasesShown)).toEqual(agent);
    expect(nextZone(phases, 'up', phasesShown)).toEqual(tabs);
    expect(nextZone(phases, 'right', phasesShown)).toBeNull();
    expect(nextZone(phases, 'down', phasesShown)).toBeNull();
  });
});

describe('itemStep', () => {
  it('steps through the sessions list with Up and Down', () => {
    expect(itemStep(sessions, 'down')).toBe(1);
    expect(itemStep(sessions, 'up')).toBe(-1);
    expect(itemStep(sessions, 'right')).toBeNull();
  });

  it('steps through the header buttons and the tabs with Left and Right', () => {
    for (const zone of [buttons, tabs]) {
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
