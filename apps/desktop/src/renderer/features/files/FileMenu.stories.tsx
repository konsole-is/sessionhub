import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Button } from '../../components/Button.tsx';
import { FileMenu } from './FileMenu.tsx';
import { fileChoices, type FileLink } from './linked-file.ts';

const meta = {
  title: 'Files/FileMenu',
  parameters: { bridge: { handlers: { 'files.openInEditor': () => null } } },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function Preview({ file }: { file: FileLink }) {
  const [open, setOpen] = useState(true);
  return (
    <div style={{ height: '100vh', padding: 40 }}>
      <Button onClick={() => setOpen(true)}>{file.path}</Button>
      {open && (
        <FileMenu
          title={file.path}
          at={{ x: 60, y: 80 }}
          choices={fileChoices(file, { sessionId: 's1', read: () => {}, showChanges: () => {} })}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

const file = { root: '/work/widgets-api', line: null, changed: false };

export const ChangedMarkdown: Story = {
  render: () => <Preview file={{ ...file, path: 'docs/plan.md', changed: true }} />,
};

export const HtmlReport: Story = {
  render: () => <Preview file={{ ...file, path: 'report.html' }} />,
};

export const Image: Story = {
  render: () => <Preview file={{ ...file, path: 'chart.png' }} />,
};

export const EditorFails: Story = {
  parameters: {
    bridge: {
      handlers: {
        'files.openInEditor': () => {
          throw new Error('the editor command is empty');
        },
      },
    },
  },
  render: () => <Preview file={{ ...file, path: 'src/retry.go' }} />,
};
