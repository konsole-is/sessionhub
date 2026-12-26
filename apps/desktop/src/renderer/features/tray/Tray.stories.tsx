import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Button } from '../../components/Button.tsx';
import { CloseNotice } from './CloseNotice.tsx';
import { menuBarIcon, svgUrl, trayIcon, type TrayLook } from './tray-icon.ts';
import { TrayPreview } from './TrayPreview.tsx';
import styles from './TrayPreview.module.css';

const sessions = [
  { id: '1', title: 'Fix the cart total', state: 'needs_you' },
  { id: '2', title: 'Add gift cards', state: 'working' },
  { id: '3', title: 'Speed up search', state: 'working' },
  { id: '4', title: 'Update the shipping rates', state: 'waiting' },
  { id: '5', title: 'Clean up old coupons', state: 'idle' },
] as const;
const calm = sessions.filter(({ state }) => state !== 'needs_you');

const meta = {
  title: 'Tray',
  component: TrayPreview,
  args: { desktop: 'ubuntu', sessions: [...sessions] },
  decorators: [
    (Story) => (
      <div style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TrayPreview>;

export default meta;
type Story = StoryObj<typeof meta>;

const looks: Array<{ look: TrayLook; name: string; text: string }> = [
  {
    look: 'eyes',
    name: 'A. The sunglasses come off (recommended)',
    text: 'All is well while the octopus wears its sunglasses. When an agent needs you, it looks at you and shows an amber dot.',
  },
  {
    look: 'dot',
    name: 'B. A dot only',
    text: 'The octopus stays the same, and an amber dot shows that an agent needs you.',
  },
  {
    look: 'count',
    name: 'C. A number',
    text: 'The number says how many agents need you. It hides a part of the octopus.',
  },
];

function Sample({ svgs, light }: { svgs: string[]; light?: boolean }) {
  return (
    <div className={`${styles.sample} ${light ? styles.onLight : ''}`}>
      {svgs.map((svg, index) => (
        <img key={index} src={svgUrl(svg)} alt="" width={22} height={22} />
      ))}
      <img src={svgUrl(svgs.at(-1)!)} alt="" width={72} height={72} />
      <span>all well, needs you, enlarged</span>
    </div>
  );
}

/** The three looks at their real size, and enlarged. */
export const Looks: Story = {
  render: () => (
    <div className={styles.compare}>
      {looks.map(({ look, name, text }) => (
        <section key={look}>
          <h2>{name}</h2>
          <p>{text}</p>
          <div className={styles.row}>
            <Sample svgs={[trayIcon(look, 0), trayIcon(look, 2)]} />
            <Sample light svgs={[trayIcon(look, 0), trayIcon(look, 2)]} />
          </div>
        </section>
      ))}
      <section>
        <h2>macOS menu bar</h2>
        <p>macOS shows icons in one color, so the number of agents that need you is next to it.</p>
        <div className={styles.row}>
          <Sample svgs={[menuBarIcon(0, '#ffffff'), menuBarIcon(2, '#ffffff')]} />
          <Sample light svgs={[menuBarIcon(0, '#1d1d1f'), menuBarIcon(2, '#1d1d1f')]} />
        </div>
      </section>
    </div>
  ),
};

export const Ubuntu: Story = {};
export const UbuntuAllWell: Story = { args: { sessions: calm } };
export const MacOS: Story = { args: { desktop: 'macos', light: true } };
export const Windows: Story = { args: { desktop: 'windows' } };
export const NoSessions: Story = { args: { sessions: [] } };

function Notice(props: Omit<Parameters<typeof CloseNotice>[0], 'onClose' | 'onConfirm'>) {
  const [said, setSaid] = useState<string | null>(null);
  if (said === null)
    return (
      <CloseNotice
        {...props}
        onClose={() => setSaid('The window stays open.')}
        onConfirm={() => setSaid('The window closed. The next close asks nothing.')}
      />
    );
  return (
    <div style={{ display: 'grid', placeContent: 'center', gap: 16, height: '100%' }}>
      <p>{said}</p>
      <Button autoFocus onClick={() => setSaid(null)}>
        Show the notice again
      </Button>
    </div>
  );
}

export const CloseWithAgents: Story = { render: () => <Notice working={3} tray="linux" /> };
export const CloseWithoutAgents: Story = { render: () => <Notice working={0} tray="linux" /> };
export const CloseWithoutTray: Story = { render: () => <Notice working={3} tray={null} /> };
