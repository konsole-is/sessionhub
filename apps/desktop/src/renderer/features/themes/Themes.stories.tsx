import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../../App.tsx';
import { appHandlers } from '../../stories/appData.ts';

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
export const Christmas: Story = { parameters: { theme: 'christmas' } };
