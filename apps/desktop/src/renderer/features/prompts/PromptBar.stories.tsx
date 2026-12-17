import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { PromptBar } from './PromptBar.tsx';
import type { SavedPrompt } from './prompt-bar.ts';

const short: SavedPrompt[] = [
  { name: 'Continue', text: 'Continue.' },
  { name: 'Review loop', text: 'Run the review loop on the open PR until it is clean.' },
  { name: 'Ship it', text: 'Review locally, open the PR,\nthen merge.' },
];

const long: SavedPrompt[] = [
  ...short,
  {
    name: 'Full release',
    text: [
      'Cut a release of the desktop app.',
      '',
      '1. Read the merged pull requests since the last tag.',
      '2. Draft the release notes in plain English, grouped by feature and fix.',
      '3. Bump the version in package.json and in the Electron builder configuration.',
      '4. Run the whole test suite, the type check and the linter, and fix what fails.',
      '5. Tag the release, push the tag, and wait for the release workflow.',
      '6. Make sure that the AppImage and the .deb install and start on a clean machine.',
      '7. Publish the release and post the notes in the team channel.',
    ].join('\n'),
  },
];

const many: SavedPrompt[] = [
  ...long,
  { name: 'Fix CI', text: 'Read the failing check, find the cause, and fix it.' },
  { name: 'Explain', text: 'Explain the last change in plain words.' },
  { name: 'Tests', text: 'Add tests for the change, then run them with coverage.' },
  { name: 'Rebase', text: 'Rebase the branch on main and solve the conflicts.' },
  { name: 'Docs', text: 'Update the README for the change.' },
  { name: 'Stop', text: 'Stop and wait for me.' },
];

const lines = [
  '╭─────────────────────────────────────────────╮',
  '│ ✻ Welcome to the agent                       │',
  '╰─────────────────────────────────────────────╯',
  '',
  '> Fix the flaky restore test',
  '',
  '● Read(packages/daemon/src/restore.ts)',
  '  ⎿ Read 212 lines',
  '● The retry timer starts before the mock clock. I will move the start.',
  '● Update(packages/daemon/src/restore.ts)',
  '  ⎿ Updated 4 lines',
  '● Bash(pnpm test restore)',
  '  ⎿ 14 passed',
  '',
  '────────────────────────────────────────────────',
  '> ',
  '────────────────────────────────────────────────',
  '  ? for shortcuts',
];

/** An agent terminal column with a fake terminal, and a button that opens the panel again. */
function Column({ prompts }: { prompts: SavedPrompt[] }) {
  const [open, setOpen] = useState(true);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 520, maxWidth: 900 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          padding: '6px 12px',
          borderBottom: '1px solid var(--border)',
          color: 'var(--text-muted)',
          fontSize: 'var(--text-sm)',
        }}
      >
        <span>claude</span>
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Close the panel' : 'Open the panel'}
        </button>
      </div>
      <section
        style={{
          position: 'relative',
          flex: 1,
          minHeight: 0,
          overflow: 'hidden',
          background: 'var(--bg)',
        }}
      >
        <pre
          style={{
            margin: 0,
            padding: '8px 12px',
            color: 'var(--text-soft)',
            fontFamily: 'var(--font-mono)',
            fontSize: 13,
            lineHeight: 1.5,
          }}
        >
          {lines.join('\n')}
        </pre>
        {open && (
          <PromptBar
            sessionId="s1"
            prompts={prompts}
            onClose={() => setOpen(false)}
            onOpenSettings={() => {}}
          />
        )}
      </section>
    </div>
  );
}

const meta = {
  title: 'Prompts/PromptBar',
  component: Column,
  args: { prompts: long },
  parameters: { bridge: { handlers: { 'sessions.sendPrompt': () => true } } },
} satisfies Meta<typeof Column>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A short prompt, a long one that the box cuts, and "Show full prompt" to open it. */
export const ShortAndLong: Story = {};

/** Only short prompts: the panel keeps its height. */
export const Short: Story = { args: { prompts: short } };

/** Enough prompts to wrap the row. */
export const Many: Story = { args: { prompts: many } };

/** No saved prompts yet. */
export const Empty: Story = { args: { prompts: [] } };

/** More prompts than the column holds: the panel stops at the top of the column and scrolls. */
export const MoreThanTheColumn: Story = {
  args: {
    prompts: Array.from({ length: 40 }, (_, at) => ({
      name: `Prompt number ${at + 1}`,
      text: `The text of prompt ${at + 1}.`,
    })),
  },
};
