import type { Meta, StoryObj } from '@storybook/react-native-web-vite';
import { useState, type ComponentProps } from 'react';
import { Preview } from './preview';
import { previewHingeWidth } from './pane-layout';
import { samples } from './sessions';
import { projectRollout } from './review-sample';
import { useAppearance } from './theme';
import { midnight, themeSettingsSchema } from '@sessionhub/protocol/themes';

const sizes = {
  Folded: 390,
  Unfolded: 720,
  Duo: 720 + previewHingeWidth,
  iPad: 1024,
  Window: '100%',
} as const;
type Size = keyof typeof sizes;
type StoryProps = Omit<
  ComponentProps<typeof Preview>,
  'activityTab' | 'phoneDrawers' | 'projectNavigation' | 'hingeWidth'
> & {
  initialSize?: Size;
};

function SessionPreview({ initialSize, ...props }: StoryProps) {
  const { colors } = useAppearance();
  const [size, setSize] = useState(initialSize);
  const preview = (
    <Preview
      {...props}
      activityTab
      phoneDrawers
      projectNavigation
      hingeWidth={size === 'Duo' ? previewHingeWidth : 0}
    />
  );
  if (!size) {
    return (
      <div
        style={{
          background: colors.ground,
          display: 'flex',
          flexDirection: 'column',
          margin: 'auto',
          maxWidth: 430,
          height: '100dvh',
        }}
      >
        {preview}
      </div>
    );
  }
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100dvh',
        background: colors.panel,
      }}
    >
      <div
        role="group"
        aria-label="Preview width"
        style={{
          display: 'flex',
          justifyContent: 'center',
          gap: 4,
          padding: 6,
          flexWrap: 'wrap',
          borderBottom: '1px solid ' + colors.line,
        }}
      >
        {(Object.keys(sizes) as Size[]).map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={name === size}
            onClick={() => setSize(name)}
            style={{
              background: name === size ? colors.accent : colors.raised,
              color: name === size ? colors.ground : colors.text,
              font: '600 12px system-ui',
              cursor: 'pointer',
              minHeight: 36,
              border: 0,
              borderRadius: 10,
              padding: '6px 9px',
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <div
        style={{
          alignSelf: 'center',
          display: 'flex',
          flexDirection: 'column',
          flex: 1,
          minHeight: 0,
          width: sizes[size],
          maxWidth: '100%',
          background: colors.ground,
        }}
      >
        {preview}
      </div>
    </div>
  );
}

const meta = {
  title: 'Mobile/Sessions',
  component: SessionPreview,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof SessionPreview>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Home: Story = {};
export const Themes: Story = {
  name: 'Desktop themes',
  args: {
    initialSize: 'Folded',
    initialSettingsOpen: true,
    desktopTheme: themeSettingsSchema.parse({
      use: 'harbor',
      saved: [
        {
          ...midnight,
          id: 'harbor',
          name: 'Harbor',
          base: {
            ...midnight.base,
            background: '#0a1c24',
            panel: '#112c38',
            accent: '#6edcc6',
            border: { ...midnight.base.border, color: '#264451' },
          },
          sections: {},
        },
      ],
    }),
  },
};
export const NewSession: Story = {
  name: 'New session · 50 repositories',
  args: { initialSize: 'Folded', initialNew: true },
};
const project = {
  initialSize: 'iPad',
  initialTab: 'Projects',
  initialProject: 'SessionHub',
} as const;
export const Project: Story = {
  name: 'Project overview and plan',
  args: project,
};
export const Design: Story = {
  args: { ...project, initialProjectPage: 'Design' },
};
export const Decisions: Story = {
  args: { ...project, initialProjectPage: 'Decisions' },
};
export const SessionGroups: Story = {
  name: 'Active, Done and Ended sessions',
  args: {
    initialSize: 'Folded',
    initialSessions: samples.filter((s) => s.state !== 'needs_you' && s.project !== 'SessionHub'),
  },
};
export const Adaptive: Story = {
  name: 'Foldable and iPad',
  args: { initialSize: 'Unfolded' },
};
export const CodeReview: Story = {
  name: 'Code review · 120 files',
  args: {
    initialSize: 'Folded',
    initialView: 'Changes',
    initialSessions: [projectRollout, ...samples],
  },
};
export const Repositories: Story = {
  args: { initialSize: 'iPad', initialView: 'Chat', initialPanel: 'Repositories' },
};
export const Artifacts: Story = {
  args: { initialSize: 'iPad', initialView: 'Chat', initialPanel: 'Artifacts' },
};
export const Phases: Story = {
  args: { initialSize: 'iPad', initialView: 'Chat', initialPanel: 'Phases' },
};
export const Terminal: Story = { args: { initialView: 'Terminal' } };
export const Overview: Story = { args: { initialView: 'Overview' } };
export const Activity: Story = {
  args: { initialSize: 'Folded', initialView: 'Chat', initialPanel: 'Activity' },
};
export const ActivityTab: Story = {
  name: 'Chat and phone drawers',
  args: { initialSize: 'Folded', initialView: 'Chat' },
};
export const DuoChat: Story = {
  name: 'Duo · Full-width chat and shared images',
  args: { initialSize: 'Duo', initialView: 'Chat', initialSidebarHidden: true },
};
export const Git: Story = {
  args: { initialSize: 'iPad', initialView: 'Git' },
};
export const PullRequestReview: Story = {
  name: 'Pull request review · Private and public replies',
  args: { initialSize: 'Folded', initialView: 'Git', initialReview: true },
};
export const Projects: Story = { args: { initialTab: 'Projects' } };
export const Alerts: Story = { args: { initialTab: 'Alerts' } };
export const LongAnswers: Story = {
  args: {
    initialTab: 'Alerts',
    initialSessions: [
      {
        ...samples[0]!,
        attentionOptions: [
          'Keep the pink octopus on all devices',
          'Try a darker background and show me another preview',
          'Use the monochrome version',
        ],
      },
      samples[1]!,
    ],
  },
};
export const Empty: Story = { args: { initialSessions: [] } };
export const Busy: Story = {
  args: {
    initialSessions: Array.from({ length: 20 }, (_, i) => ({
      ...samples[i % samples.length]!,
      id: String(i),
      exampleId: samples[i % samples.length]!.id,
      title: samples[i % samples.length]!.title + ' #' + (i + 1),
    })),
  },
};
