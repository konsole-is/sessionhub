import type { Meta, StoryObj } from '@storybook/react-vite';
import { defaultConfig } from '@sessionhub/protocol';
import { SettingsView } from '../settings/SettingsView.tsx';
import settings from '../settings/Settings.module.css';
import { daylight, ember, midnight, neon, phosphor } from './builtin.ts';
import { ThemesProvider, type ThemesState } from './store.tsx';
import type { Theme } from './theme.ts';
import { ThemesSection } from './ThemesSection.tsx';

const saved = (id: string, name: string, theme: Theme, patch: Partial<Theme['base']>): Theme => ({
  ...theme,
  id,
  name,
  description: '',
  base: { ...theme.base, ...patch },
  sections: {},
});

const ocean = saved('ocean', 'Deep water', neon, {
  background: { angle: 180, stops: ['#06182b', '#041019'] },
  panel: '#0b2338',
  border: { color: '#1f4f73', width: 1, style: 'solid' },
  accent: '#5cc8ff',
  glow: { color: '#5cc8ff', strength: 0.3 },
});
const paper = saved('paper', 'Paper', daylight, {
  background: '#f7f1e3',
  panel: '#fffaf0',
  border: { color: '#dccfb2', width: 1, style: 'solid' },
  accent: '#a0522d',
  interfaceFont: "Georgia, 'Times New Roman', serif",
});
const amber = saved('amber', 'Amber screen', phosphor, {
  background: '#0a0602',
  panel: '#150d04',
  border: { color: '#6b4310', width: 1, style: 'dashed' },
  accent: '#ffb000',
  glow: { color: '#ffb000', strength: 0.25 },
});
const rose = saved('rose', 'Rose', ember, { accent: '#ff8fb1', background: '#1d1016' });
const five = [
  ocean,
  paper,
  amber,
  rose,
  saved('late', 'Late night', neon, { accent: '#ffd166', background: '#120a24' }),
];

const inPage = (initial: Partial<ThemesState> = {}): Story => ({
  decorators: [
    (Story) => (
      <ThemesProvider initial={initial}>
        <Story />
      </ThemesProvider>
    ),
  ],
});

/** The Themes page of Settings. Every button works until the page reloads. */
const meta = {
  title: 'Themes/Settings page',
  component: SettingsView,
  args: { onClose: () => {}, initialSection: 'themes' },
  parameters: { bridge: { handlers: { 'config.get': () => defaultConfig() } } },
} satisfies Meta<typeof SettingsView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const FirstVisit: Story = inPage();

export const WithSavedThemes: Story = inPage({ saved: [ocean, paper], activeId: 'ocean' });

/** Customize a theme and save it: the page asks which saved theme it replaces. */
export const AllPlacesUsed: Story = inPage({ saved: five });

/** An agent proposed this look, and the owner kept it in the 10-second window. */
export const KeptFromAnAgent: Story = inPage({
  saved: [paper],
  unsaved: {
    ...ocean,
    id: 'proposed',
    name: 'Deep water',
    description: 'From the session “Retry failed restores”.',
  },
  activeId: 'proposed',
});

const editing = (theme: Theme): Story => ({
  render: () => (
    <ThemesProvider>
      <main data-section="settings" className={settings.page}>
        <div className={settings.panel}>
          <ThemesSection editing={theme} />
        </div>
      </main>
    </ThemesProvider>
  ),
});

/** Pick a section in the list or in the picture, and change its values. */
export const Editor: Story = editing({
  ...structuredClone(neon),
  id: 'draft',
  name: 'My Neon',
});

/** White panels on a black background leave no readable text color, so the theme cannot be saved. */
export const EditorRefusesAClash: Story = editing({
  ...structuredClone(midnight),
  id: 'draft',
  name: 'My Midnight',
  base: { ...midnight.base, panel: '#ffffff' },
});
