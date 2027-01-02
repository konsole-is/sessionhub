import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { Changes } from './changes';
import { sessionWork } from './session-work';
import { initialSettings } from './view-controls';
import { SessionWorkspace } from './preview';
import { samples } from './sessions';
import { projectRollout } from './review-sample';
import excerpts from '../.storybook/review-excerpts.json' with { type: 'json' };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const button = (name: string) => screen.getByRole('button', { name });

test('opening a source on a tablet reveals its linked test and both files count separately', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={1024} initialView="Changes" activityTab />);
  expect(screen.getByText('0 of 3 reviewed')).toBeDefined();
  expect(screen.getByText('1 test')).toBeDefined();
  expect(screen.queryByLabelText('Open src/brand.test.ts')).toBeNull();
  await user.click(button('Open src/brand.ts'));
  await user.click(button('Open src/brand.test.ts'));
  await user.click(button('Mark file reviewed'));
  expect(screen.getByText('1 of 3 reviewed')).toBeDefined();
  await user.click(button('Open src/brand.ts'));
  expect(button('Mark file reviewed')).toBeDefined();
  await user.click(button('Open app.json'));
  expect(screen.queryByLabelText('Open src/brand.test.ts')).toBeNull();
  await user.click(button('Show tests for src/brand.ts'));
  await user.click(button('Open src/brand.test.ts'));
  expect(button('Mark file unreviewed')).toBeDefined();
});

test('a phone can open a test directly and read its explanation without losing its place in the list', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialView="Changes" activityTab />);
  expect(screen.getByText('Update the home screen label')).toBeDefined();
  await user.click(button('Show tests for src/brand.ts'));
  await user.click(button('Open src/brand.test.ts'));
  expect(screen.queryByText(/catches the old spelling/i)).toBeNull();
  await user.click(button('Show change explanation'));
  expect(screen.getByText(/one word on the home screen/i)).toBeDefined();
  expect(screen.getByText(/catches the old spelling/i)).toBeDefined();
  await user.click(button('Hide change explanation'));
  expect(screen.queryByText(/catches the old spelling/i)).toBeNull();
  await user.click(button('Back to changed files'));
  expect(button('Open src/brand.test.ts')).toBeDefined();
  await user.click(button('Open src/brand.ts'));
  await user.click(button('Show change explanation'));
  expect(screen.queryByText(/catches the old spelling/i)).toBeNull();
  expect(screen.getByText(/corner radius/i)).toBeDefined();
});

test('a session without explanations keeps the folder list and opens the diff directly', async () => {
  const user = userEvent.setup();
  render(
    <SessionWorkspace
      width={390}
      initialView="Changes"
      initialSessions={samples.filter((s) => s.id === 'cart')}
    />,
  );
  expect(screen.getByText('src/')).toBeDefined();
  await user.click(button('Open src/cart.ts'));
  expect(button('Mark file reviewed')).toBeDefined();
  expect(screen.queryByLabelText('Show change explanation')).toBeNull();
});

test('only explicit links within the current change nest tests, even when their names differ', async () => {
  const user = userEvent.setup();
  const work = sessionWork(samples[0]!);
  const source = work.files.find((file) => file.path === 'src/brand.ts')!;
  const files = [
    { ...source, path: 'checks/label.ts', testOf: source.path },
    source,
    { ...source, path: 'src/brand.test.ts' },
    { ...source, path: 'checks/other.ts', testOf: source.path, change: undefined },
    { ...source, path: 'checks/missing.ts', testOf: 'src/off-page.ts' },
  ];
  render(
    <Changes
      work={{ ...work, files }}
      view={{}}
      update={() => {}}
      settings={initialSettings}
      split={false}
    />,
  );
  expect(button('Open src/brand.test.ts')).toBeDefined();
  expect(button('Open checks/other.ts')).toBeDefined();
  expect(button('Open checks/missing.ts')).toBeDefined();
  expect(screen.queryByLabelText('Open checks/label.ts')).toBeNull();
  await user.click(button('Show tests for src/brand.ts'));
  expect(button('Open checks/label.ts').textContent).toContain('checks/');
});

function largeReview() {
  const request = vi.fn(
    async (_url: string) =>
      new Response(JSON.stringify([20, 22, ' const next = selected;\n-old();\n+resume(next);'])),
  );
  vi.stubGlobal('fetch', request);
  render(<SessionWorkspace width={390} initialView="Changes" initialSessions={[projectRollout]} />);
  const user = userEvent.setup();
  return { user, request, press: (name: string) => user.click(button(name)) };
}

test('the large review starts with one group open and fetches only the selected excerpt', async () => {
  const { request, press } = largeReview();
  expect(screen.getByText('120 files')).toBeDefined();
  expect(screen.getByText('2 tests')).toBeDefined();
  const project = 'apps/desktop/src/renderer/features/projects/ProjectView.tsx';
  expect(button('Open ' + project)).toBeDefined();
  await press('Open a project workspace');
  expect(screen.queryByLabelText('Open ' + project)).toBeNull();
  await press('Resume ready project steps');
  expect(request).not.toHaveBeenCalled();
  await press('Open packages/daemon/src/projects/autopilot.ts');
  expect(await screen.findByText('resume(next);')).toBeDefined();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]?.[0]).toContain('autopilot.ts');
  await press('Mark file reviewed');
  await press('Back to changed files');
  expect(screen.getByText('1 of 120 reviewed')).toBeDefined();
  expect(screen.queryByLabelText('Open ' + project)).toBeNull();
  expect(button('Open packages/daemon/src/projects/autopilot.ts')).toBeDefined();
});

test('search finds a nested test directly and the unreviewed filter keeps the original review total', async () => {
  const { user, request, press } = largeReview();
  await user.type(screen.getByLabelText('Search changed files'), 'PLANSTART.TEST');
  const path = 'apps/desktop/src/renderer/features/projects/PlanStart.test.tsx';
  expect(button('Open ' + path)).toBeDefined();
  expect(request).not.toHaveBeenCalled();
  await press('Open ' + path);
  await screen.findByText('resume(next);');
  await press('Mark file reviewed');
  await press('Back to changed files');
  expect(screen.getByDisplayValue('PLANSTART.TEST')).toBeDefined();
  await press('Unreviewed');
  expect(screen.queryByLabelText('Open ' + path)).toBeNull();
  expect(screen.getByText('No matching files')).toBeDefined();
  expect(screen.getByText('1 of 120 reviewed')).toBeDefined();
  await press('Clear file search');
  await press('Start sessions from the plan');
  expect(button('Open apps/desktop/src/renderer/features/projects/PlanStart.tsx')).toBeDefined();
  await press('Unreviewed');
  expect(button('Open ' + path)).toBeDefined();
  await press('Open ' + path);
  expect(await screen.findByLabelText('Mark file unreviewed')).toBeDefined();
});

test('reviewing the next matching file skips completed files and keeps the list filtered', async () => {
  const { request, press, user } = largeReview();
  expect(screen.getAllByText('apps/desktop/src/renderer/features/projects/')).toHaveLength(1);
  await press('Open a project workspace');
  await user.type(screen.getByLabelText('Search changed files'), 'ProjectView.');
  await press('Open apps/desktop/src/renderer/features/projects/ProjectView.tsx');
  await screen.findByText('resume(next);');
  expect(screen.getByText('ProjectView.tsx')).toBeDefined();
  await press('Mark file reviewed');
  await press('Next unreviewed');
  await screen.findByText('resume(next);');
  expect(screen.getByText('ProjectView.test.tsx')).toBeDefined();
  await press('Mark file reviewed');
  await press('Next unreviewed');
  await screen.findByText('resume(next);');
  expect(screen.getByText('ProjectView.module.css')).toBeDefined();
  expect(request).toHaveBeenCalledTimes(3);
  await press('Back to changed files');
  expect(screen.getByDisplayValue('ProjectView.')).toBeDefined();
  expect(screen.getByText('2 of 120 reviewed')).toBeDefined();
  await press('Clear file search');
  expect(screen.queryByText('ProjectView.tsx')).toBeNull();
});

test('closing a loading file cancels the request and a failed excerpt can be retried', async () => {
  const { press, request } = largeReview();
  let signal: AbortSignal | undefined;
  request
    .mockImplementationOnce(async (_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    })
    .mockRejectedValueOnce(new Error('Offline'));
  const path = 'Open apps/desktop/src/renderer/features/projects/ProjectView.tsx';
  await press(path);
  expect(button('Mark file reviewed').getAttribute('aria-disabled')).toBe('true');
  await press('Back to changed files');
  expect(signal?.aborted).toBe(true);
  await press(path);
  await screen.findByText('Could not load excerpt');
  await press('Retry');
  await screen.findByText('resume(next);');
  expect(request).toHaveBeenCalledTimes(3);
});

test('each file in the large example has one separate excerpt of at most 16 lines', () => {
  const { files } = sessionWork(projectRollout);
  expect(files.map((file) => file.excerpt).sort()).toEqual(
    Object.keys(excerpts)
      .map((path) => './review/' + path + '.json')
      .sort(),
  );
  expect(files.every((file) => !file.lines.length)).toBe(true);
  for (const [, , patch] of Object.values(excerpts)) {
    expect(patch).toMatch(/^[+-]/m);
    expect(String(patch).split('\n').length).toBeLessThanOrEqual(16);
  }
});
