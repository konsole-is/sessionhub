import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { SessionWorkspace } from './preview';
import { samples } from './sessions';

afterEach(cleanup);

function setup() {
  const user = userEvent.setup();
  const sessions = [
    {
      ...samples[0]!,
      documents: [
        {
          name: 'notes.md',
          body: '# Test notes\n\n- **Apple**\n- Android\n\nUse `sample.png`.\n\n![Photo](https://example.org/a.png)\n\n<script>hello()</script>',
        },
        { name: 'readme.txt', body: '# Plain text' },
      ],
    },
  ];
  const view = (width: number) => (
    <SessionWorkspace width={width} initialPanel="Artifacts" initialSessions={sessions} />
  );
  const { rerender } = render(view(390));
  return {
    press: (name: string) => user.click(screen.getByRole('button', { name })),
    resize: (width: number) => rerender(view(width)),
  };
}
test('the reader formats Markdown locally without loading linked images or interpreting HTML', async () => {
  const { press } = setup();
  await press('notes.md');
  expect(screen.getByRole('heading', { name: 'Test notes' })).toBeDefined();
  expect(screen.getByText('Apple')).toBeDefined();
  expect(screen.getByText('Android')).toBeDefined();
  expect(screen.getByText('sample.png')).toBeDefined();
  expect(document.querySelector('img[src*="example.org"],script')).toBeNull();
  await press('Close file');
  await press('readme.txt');
  expect(screen.getByText('# Plain text')).toBeDefined();
});
test('zoom survives unfolding, resets to fit and starts fresh for the next document', async () => {
  const { press, resize } = setup();
  await press('notes.md');
  await press('Zoom in');
  expect(screen.getByText('125%')).toBeDefined();
  resize(1160);
  expect(screen.queryByRole('tab', { name: 'Chat' })).toBeNull();
  expect(screen.getByText('125%')).toBeDefined();
  await press('Zoom in');
  await press('Zoom out');
  expect(screen.getByText('125%')).toBeDefined();
  await press('Fit to width');
  expect(screen.getByText('100%')).toBeDefined();
  await press('Zoom in');
  await press('Close file');
  await press('readme.txt');
  expect(screen.getByText('100%')).toBeDefined();
});
