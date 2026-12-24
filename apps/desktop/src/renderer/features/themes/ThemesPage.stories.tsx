import type { Meta, StoryObj } from '@storybook/react-vite';
import { defaultConfig } from '@sessionhub/protocol';
import {
  builtInThemes,
  themeSettingsSchema,
  type Look,
  type Theme,
} from '@sessionhub/protocol/themes';
import { SettingsView } from '../settings/SettingsView.tsx';
import { AppTheme } from './AppTheme.tsx';
import { OPEN_DRAFT } from './draft.ts';

const builtIn = (id: string) => builtInThemes.find((theme) => theme.id === id)!;

const own = (id: string, name: string, from: string, base: Partial<Look>): Theme => ({
  ...builtIn(from),
  id,
  name,
  description: '',
  base: { ...builtIn(from).base, ...base },
  sections: {},
});

const ocean = own('ocean', 'Deep water', 'neon', {
  background: { angle: 180, stops: ['#06182b', '#041019'] },
  panel: '#0b2338',
  border: { color: '#1f4f73', width: 1, style: 'solid' },
  accent: '#5cc8ff',
  glow: { color: '#5cc8ff', strength: 0.3 },
});
const paper = own('paper', 'Paper', 'daylight', {
  background: '#f7f1e3',
  panel: '#fffaf0',
  border: { color: '#dccfb2', width: 1, style: 'solid' },
  accent: '#a0522d',
  interfaceFont: "Georgia, 'Times New Roman', serif",
});
const amber = own('amber', 'Amber screen', 'phosphor', {
  background: '#0a0602',
  panel: '#150d04',
  border: { color: '#6b4310', width: 1, style: 'dashed' },
  accent: '#ffb000',
  glow: { color: '#ffb000', strength: 0.25 },
});
const rose = own('rose', 'Rose', 'ember', { accent: '#ff8fb1', background: '#1d1016' });
const late = own('late', 'Late night', 'neon', { accent: '#ffd166', background: '#120a24' });

const using = (theme: Record<string, unknown>, draft?: Theme) => ({
  draft,
  bridge: {
    handlers: {
      'config.get': () => ({ ...defaultConfig(), theme: themeSettingsSchema.parse(theme) }),
    },
  },
});

/** The Themes page of Settings. Every button works until the page reloads. */
const meta = {
  title: 'Themes/Settings page',
  component: SettingsView,
  args: { onClose: () => {}, initialSection: 'themes' },
  parameters: using({}),
  beforeEach: ({ parameters }) => {
    const theme = parameters.draft as Theme | undefined;
    const draft = theme && { theme, start: theme, from: theme.id === 'draft' ? 'neon' : theme.id };
    if (draft) sessionStorage.setItem(OPEN_DRAFT, JSON.stringify(draft));
    return () => sessionStorage.removeItem(OPEN_DRAFT);
  },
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

export const DaylightInUse: Story = { parameters: using({ use: 'daylight' }) };

export const WithSavedThemes: Story = {
  parameters: using({ use: 'ocean', saved: [ocean, paper] }),
};

/** Customize a theme and save it: the page asks which saved theme it replaces. */
export const AllPlacesUsed: Story = {
  parameters: using({ saved: [ocean, paper, amber, rose, late] }),
};

/** An agent proposed this look, and the owner kept it in the 10-second window. */
export const KeptFromAnAgent: Story = {
  parameters: using({ use: 'kept', kept: { ...ocean, id: 'kept' }, saved: [paper] }),
};

/** The file holds a theme that no text is readable in, so the app shows other colors for it. */
export const UnreadableTheme: Story = {
  parameters: using({
    use: 'broken',
    saved: [own('broken', 'Black and white', 'midnight', { panel: '#ffffff' })],
  }),
};

/** Pick a section in the list or in the picture, and change its values. */
export const Editor: Story = {
  parameters: using({}, { ...builtIn('neon'), id: 'draft', name: 'My Neon' }),
};

/** An agent changed the saved theme after the owner opened it, so a save makes a new theme. */
export const EditorOfAChangedTheme: Story = {
  parameters: using({ saved: [ocean] }, { ...ocean, base: { ...ocean.base, corners: 0 } }),
};

/** White panels on a black background leave no readable text color, so there is no way to save. */
export const EditorRefusesAClash: Story = {
  parameters: using({}, own('draft', 'My Midnight', 'midnight', { panel: '#ffffff' })),
};
