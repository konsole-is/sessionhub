import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../../App.tsx';
import { appHandlers } from '../../stories/appData.ts';
import { session } from '../../stories/fixtures.ts';

/** The whole app with sample data, in each built-in theme. The tabs and the sidebar work. */
const meta = {
  title: 'Themes/Whole app',
  component: App,
  parameters: { bridge: { handlers: appHandlers } },
  decorators: [
    (Story) => {
      localStorage.setItem('sessionhub.lastSession', 's1');
      return <Story />;
    },
  ],
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Midnight: Story = { parameters: { theme: 'midnight' } };
export const Daylight: Story = { parameters: { theme: 'daylight' } };
export const Neon: Story = { parameters: { theme: 'neon' } };
export const Phosphor: Story = { parameters: { theme: 'phosphor' } };
export const Ember: Story = { parameters: { theme: 'ember' } };
export const InTheMatrix: Story = { name: 'In the Matrix', parameters: { theme: 'in-the-matrix' } };
export const OctopusGarden: Story = { parameters: { theme: 'octopus-garden' } };
/** The session list is long enough to run over the octopus. */
export const OctopusGardenLongList: Story = {
  parameters: {
    theme: 'octopus-garden',
    bridge: {
      handlers: {
        ...appHandlers,
        'sessions.list': () =>
          Array.from({ length: 24 }, (_, index) =>
            session({
              id: `s${index + 1}`,
              title: `${['Retry failed restores', 'Fix the cache warmup', 'Update the README'][index % 3]} ${index + 1}`,
              state: (['working', 'needs_you', 'idle'] as const)[index % 3],
              createdAt: index + 1,
            }),
          ),
      },
    },
  },
};
export const Christmas: Story = { parameters: { theme: 'christmas' } };
