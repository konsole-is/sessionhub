import { beforeEach, expect, it } from 'vitest';
import { projectView, session } from '../../test/fixtures.ts';
import { isFirstLaunch, readStoredLaunch, storeSetup } from './first-launch.ts';

beforeEach(() => localStorage.clear());

const launch = (use: Partial<Parameters<typeof isFirstLaunch>[0]> = {}) =>
  isFirstLaunch({ sessions: [], projects: [], stored: readStoredLaunch(), ...use });

it('is a first launch with no session, no project and nothing stored', () => {
  expect(launch()).toBe(true);
});

it('is a first launch when every session started outside sessionhub', () => {
  expect(launch({ sessions: [session({ outside: true })] })).toBe(true);
});

it('is no first launch after sessionhub started a session, also an archived one', () => {
  const outside = session({ id: 's2', outside: true });
  expect(launch({ sessions: [outside, session({ outside: false })] })).toBe(false);
  expect(launch({ sessions: [session({ outside: false, state: 'archived' })] })).toBe(false);
});

it('is no first launch with a project', () => {
  expect(launch({ projects: [projectView().project] })).toBe(false);
});

it.each(['done', 'skipped'] as const)('is no first launch after setup was %s', (result) => {
  storeSetup(result);
  expect(launch()).toBe(false);
});

it('is no first launch after the window opened a session', () => {
  localStorage.setItem('sessionhub.lastSession', 's1');
  expect(launch()).toBe(false);
});
