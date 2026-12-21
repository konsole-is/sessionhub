import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { backupBriefing } from '../../stories/fixtures.ts';
import { installBridge } from '../../test/bridge.ts';
import { Briefing } from './Briefing.tsx';

const sections = () =>
  within(screen.getByRole('region', { name: 'Briefing' }))
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent);

describe('Briefing', () => {
  it('shows the six sections in reading order', () => {
    render(<Briefing briefing={backupBriefing} />);
    expect(sections()).toEqual([
      'Background',
      'The bigger picture',
      'Intent',
      'How it works',
      'Consequences',
      'Open questions',
    ]);
  });

  it('says that nothing states a section, and that the session found no points', () => {
    render(
      <Briefing
        briefing={{
          ...backupBriefing,
          biggerPicture: { text: null, sources: [] },
          openQuestions: { points: [], sources: [] },
        }}
      />,
    );
    expect(screen.getByText('Not stated in the pull request or its issues.')).toBeVisible();
    expect(screen.getByText('The review session found none.')).toBeVisible();
  });

  it('names the sources of a section, with a link where one is known', () => {
    render(<Briefing briefing={backupBriefing} />);
    expect(screen.getByRole('link', { name: 'Epic #17100' })).toHaveAttribute(
      'href',
      'https://github.com/acme/operator/issues/17100',
    );
  });

  it('opens a source in the browser', async () => {
    installBridge();
    const openUrl = vi.spyOn(window.sessionhub!, 'openUrl');
    render(<Briefing briefing={backupBriefing} />);
    await userEvent.click(screen.getByRole('link', { name: 'Epic #17100' }));
    expect(openUrl).toHaveBeenCalledWith('https://github.com/acme/operator/issues/17100');
  });

  it('opens the changed lines of a point, and names them on hover', async () => {
    const onOpenLines = vi.fn();
    render(<Briefing briefing={backupBriefing} onOpenLines={onOpenLines} />);
    const [first] = screen.getAllByRole('button', { name: 'Show the change' });
    expect(first).toHaveAttribute('title', 'pkg/backup/restore.go, lines 104-118');
    await userEvent.setup().click(first!);
    expect(onOpenLines).toHaveBeenCalledWith({
      path: 'pkg/backup/restore.go',
      fromLine: 104,
      line: 118,
    });
  });

  it('offers no line links when nothing can open them', () => {
    render(<Briefing briefing={backupBriefing} />);
    expect(screen.queryByRole('button', { name: 'Show the change' })).toBeNull();
  });
});
