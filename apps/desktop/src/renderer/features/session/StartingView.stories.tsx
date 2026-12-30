import type { Meta, StoryObj } from '@storybook/react-vite';
import { defaultConfig } from '@sessionhub/protocol';
import { useEffect, useState, type ComponentProps } from 'react';
import { now, session } from '../../stories/fixtures.ts';
import type { StoryBridgeOptions } from '../../stories/storyBridge.ts';
import { SessionView } from './SessionView.tsx';
import { StartingView } from './StartingView.tsx';

const opened = session({ title: 'widgets-api', agent: 'codex', createdAt: now, updatedAt: now });

const meta = {
  title: 'Session/StartingView',
  component: StartingView,
  args: {
    start: {
      key: 'start:1',
      animation: 'matrix',
      name: opened.title,
      cwd: opened.cwd,
      agent: opened.agent,
      sessionId: null,
      error: null,
      retry: null,
    },
    animationsEnabled: true,
    readyId: null,
    onOpen: () => {},
    onRetry: () => {},
    onDismiss: () => {},
  },
} satisfies Meta<typeof StartingView>;

export default meta;
type Story = StoryObj<typeof meta>;

function LaunchPreview(props: ComponentProps<typeof StartingView>) {
  const [phase, setPhase] = useState<'loading' | 'ready' | 'terminal'>('loading');
  useEffect(() => {
    if (phase === 'ready') return;
    const timer = window.setTimeout(
      () => setPhase(phase === 'loading' ? 'ready' : 'loading'),
      2400,
    );
    return () => window.clearTimeout(timer);
  }, [phase]);

  if (phase === 'terminal') {
    return (
      <SessionView
        session={opened}
        childCount={0}
        runningBelow={0}
        tab="terminal"
        onTab={() => {}}
        focus={null}
        onFocusHandled={() => {}}
        onShowSession={() => {}}
        onOpenThreads={() => {}}
        connectionEpoch={0}
        shell={{ busy: false, error: null, open: () => {} }}
        onOpenSettings={() => {}}
        shellPlacement={[]}
        onShellPlacement={() => {}}
        side={null}
        onSide={() => {}}
      />
    );
  }
  return (
    <StartingView
      {...props}
      readyId={phase === 'ready' ? opened.id : null}
      onOpen={() => setPhase('terminal')}
    />
  );
}

export const Loading: Story = {
  render: (args) => <LaunchPreview {...args} />,
  parameters: {
    bridge: {
      handlers: {
        'config.get': defaultConfig,
        'projects.list': () => [],
        'git.get': () => ({ items: [], hosts: [], threads: [] }),
        'overview.get': () => ({
          session: opened,
          status: null,
          lastMessage: null,
          children: [],
          artifacts: [],
          activity: [],
        }),
        'terminals.list': () => [
          {
            id: 'agent',
            sessionId: opened.id,
            kind: 'agent',
            title: opened.agent,
            cwd: opened.cwd,
            alive: true,
          },
        ],
        'terminals.attach': () => ({
          buffer: [
            '\x1b[1;36m>_ OpenAI Codex\x1b[0m',
            `\x1b[2m   ${opened.cwd}\x1b[0m`,
            '',
            '\x1b[1m›\x1b[0m ',
          ].join('\r\n'),
        }),
        'terminals.resize': () => null,
        'terminals.detach': () => null,
      },
    } satisfies StoryBridgeOptions,
  },
};

export const USB: Story = {
  ...Loading,
  args: { start: { ...meta.args.start, animation: 'usb' } },
};

export const AnimationsOff: Story = {
  ...Loading,
  args: { animationsEnabled: false },
};

export const Failed: Story = {
  args: {
    start: {
      ...meta.args.start,
      error: 'Could not create a worktree because the repository has no commits.',
      retry: { label: 'Start in the main checkout', params: { inMainCheckout: true } },
    },
  },
};

export const ServerVersion: Story = {
  args: {
    start: {
      ...meta.args.start,
      agent: 'gemini',
      error:
        'The Antigravity server runs version 1.6.4, but the installed agy is version 1.6.6. Restart the server to continue, or run "agy server restart" in a terminal.',
      retry: { label: 'Restart server', params: { restartServer: 'idle' } },
    },
  },
};

export const ServerBusy: Story = {
  args: {
    start: {
      ...meta.args.start,
      agent: 'gemini',
      error: 'Antigravity has active turns: 2. A server restart interrupts them.',
      retry: { label: 'Restart anyway', params: { restartServer: 'force' } },
    },
  },
};

export const Review: Story = {
  args: {
    start: {
      ...meta.args.start,
      name: '#412 Renew the lease',
      review: { slug: 'acme/widgets-api', number: 412 },
    },
  },
};
