import type { Meta, StoryObj } from '@storybook/react-vite';
import { defaultConfig } from '@sessionhub/protocol';
import { SettingsView } from '../settings/SettingsView.tsx';
import { AppTheme } from './AppTheme.tsx';

const using = (use: string) => ({
  bridge: {
    handlers: {
      'config.get': () => {
        const config = defaultConfig();
        return { ...config, theme: { ...config.theme, use } };
      },
    },
  },
});

/** The Themes page of Settings. Apply changes the story until the page reloads. */
const meta = {
  title: 'Themes/Settings page',
  component: SettingsView,
  args: { onClose: () => {}, initialSection: 'themes' },
  parameters: using('midnight'),
  decorators: [
    (Story) => (
      <>
        <AppTheme />
        <Story />
      </>
    ),
  ],
} satisfies Meta<typeof SettingsView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const FirstVisit: Story = {};

export const DaylightInUse: Story = { parameters: using('daylight') };
