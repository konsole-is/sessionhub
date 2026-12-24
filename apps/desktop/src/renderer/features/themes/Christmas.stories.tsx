import type { Meta, StoryObj } from '@storybook/react-vite';
import { App } from '../../App.tsx';
import { appHandlers } from '../../stories/appData.ts';
import { christmas } from './christmas/christmas.ts';
import { ThemesProvider } from './store.tsx';

/**
 * The seasonal built-in theme, made the way an agent makes one with animations: three SVG files next to the
 * colors. Snow falls behind each section but the terminals, and Santa walks along the
 * bottom of the sidebar. Text always stays in front of a drawing.
 */
const meta = {
  title: 'Themes/Christmas',
  component: App,
  parameters: { bridge: { handlers: appHandlers } },
  decorators: [
    (Story) => {
      localStorage.setItem('sessionhub.lastSession', 's1');
      return (
        <ThemesProvider initial={{ activeId: christmas.id }}>
          <Story />
        </ThemesProvider>
      );
    },
  ],
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WholeApp: Story = {};
