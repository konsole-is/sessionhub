import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../../App.tsx';
import { appHandlers } from '../../stories/appData.ts';
import { builtInThemes } from './builtInThemes.ts';
import { ThemesProvider } from './store.tsx';

/**
 * The whole app with sample data, in each built-in theme. The tabs, the sidebar and the Settings
 * page work, and Settings, Themes changes the theme.
 */
const meta = {
  title: 'Themes/Whole app',
  component: App,
  parameters: { bridge: { handlers: appHandlers } },
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

const inTheme = (activeId: string): Story => ({
  decorators: [
    (Story) => {
      localStorage.setItem('sessionhub.lastSession', 's1');
      return (
        <ThemesProvider initial={{ activeId }}>
          <Story />
        </ThemesProvider>
      );
    },
  ],
});

const [midnight, daylight, neon, phosphor, ember] = builtInThemes.map((theme) => theme.id);

export const Midnight = inTheme(midnight!);
export const Daylight = inTheme(daylight!);
export const Neon = inTheme(neon!);
export const Phosphor = inTheme(phosphor!);
export const Ember = inTheme(ember!);
