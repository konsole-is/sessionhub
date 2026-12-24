import { render, screen, waitFor } from '@testing-library/react';
import { builtInThemes, type Theme } from '@sessionhub/protocol/themes';
import { beforeEach, expect, it, vi } from 'vitest';
import { ThemeStyles } from '../themes/ThemeStyles.tsx';
import { Diagram } from './Diagram.tsx';

let variables: Record<string, string> = {};
const draw = vi.fn();
vi.mock('mermaid', () => ({
  default: {
    initialize: (options: { themeVariables: Record<string, string> }) =>
      (variables = options.themeVariables),
    render: (id: string, source: string) => draw(id, source),
  },
}));

const theme = (name: string) => builtInThemes.find(({ id }) => id === name)!;
const inTheme = (look: Theme) => (
  <>
    <ThemeStyles theme={look} />
    <Diagram source="flowchart LR" />
  </>
);

beforeEach(() => {
  draw.mockReset();
  draw.mockImplementation(async () => ({
    svg: `<svg aria-label="${variables.primaryBorderColor}" />`,
  }));
});

it('draws the diagram again in the colors of a new theme', async () => {
  const { rerender } = render(inTheme(theme('midnight')));
  await screen.findByLabelText(theme('midnight').base.accent);
  rerender(inTheme(theme('neon')));
  await screen.findByLabelText(theme('neon').base.accent);
});

it('keeps the diagram on the page while it draws it again', async () => {
  const { rerender } = render(inTheme(theme('midnight')));
  await waitFor(() => expect(draw).toHaveBeenCalledTimes(1));
  rerender(inTheme(theme('neon')));
  await waitFor(() => expect(draw).toHaveBeenCalledTimes(2));
  expect(draw.mock.calls[1]![0]).not.toBe(draw.mock.calls[0]![0]);
});

it('shows the source when it does not parse', async () => {
  draw.mockRejectedValue(new Error('Parse error'));
  render(inTheme(theme('midnight')));
  await waitFor(() => expect(screen.getByText('flowchart LR')).toBeInTheDocument());
});
