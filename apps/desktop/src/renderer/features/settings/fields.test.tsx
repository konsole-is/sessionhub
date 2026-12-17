import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CheckSetting, RadioSetting, TextSetting, type SaveOutcome } from './fields.tsx';

const saved = () => vi.fn((): Promise<SaveOutcome> => Promise.resolve('saved'));

describe('CheckSetting', () => {
  it('is a switch named by its label that saves the other state on a click', async () => {
    const onSave = saved();
    render(
      <CheckSetting label="Play a sound" hint="Once a turn." checked={false} onSave={onSave} />,
    );
    const toggle = screen.getByRole('switch', { name: 'Play a sound' });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription('Once a turn.');
    await userEvent.setup().click(toggle);
    expect(onSave).toHaveBeenCalledWith(true);
  });

  it('shows the saved state, so a cancelled save leaves it as it was', async () => {
    const onSave = vi.fn((): Promise<SaveOutcome> => Promise.resolve('cancelled'));
    render(<CheckSetting label="Play a sound" checked onSave={onSave} />);
    await userEvent.setup().click(screen.getByRole('switch', { name: 'Play a sound' }));
    expect(onSave).toHaveBeenCalledWith(false);
    expect(screen.getByRole('switch', { name: 'Play a sound' })).toBeChecked();
  });

  it('shows the reason of a refused save next to the switch', () => {
    render(<CheckSetting label="Play a sound" checked onSave={saved()} error="Not allowed" />);
    expect(screen.getByRole('alert')).toHaveTextContent('Not allowed');
    expect(screen.getByRole('switch', { name: 'Play a sound' })).toHaveAccessibleDescription(
      'Not allowed',
    );
  });
});

describe('RadioSetting', () => {
  const options = [
    { value: 'idle', label: 'When the agent waits for input' },
    { value: 'now', label: 'At once' },
  ] as const;

  it('is a group of radios named by its label, and a click saves the other option', async () => {
    const onSave = saved();
    render(<RadioSetting label="Send it" value="idle" options={[...options]} onSave={onSave} />);
    const group = screen.getByRole('radiogroup', { name: 'Send it' });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'When the agent waits for input' })).toBeChecked();
    await userEvent.setup().click(screen.getByRole('radio', { name: 'At once' }));
    expect(onSave).toHaveBeenCalledWith('now');
  });

  it('saves nothing on a click on the chosen option', async () => {
    const onSave = saved();
    render(<RadioSetting label="Send it" value="idle" options={[...options]} onSave={onSave} />);
    await userEvent
      .setup()
      .click(screen.getByRole('radio', { name: 'When the agent waits for input' }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('moves to the next option and saves it with an arrow key', async () => {
    const onSave = saved();
    render(<RadioSetting label="Send it" value="idle" options={[...options]} onSave={onSave} />);
    const user = userEvent.setup();
    await user.tab();
    expect(screen.getByRole('radio', { name: 'When the agent waits for input' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'At once' })).toHaveFocus();
    expect(onSave).toHaveBeenCalledWith('now');
  });

  it('wraps around from the last option to the first', async () => {
    const onSave = saved();
    render(<RadioSetting label="Send it" value="now" options={[...options]} onSave={onSave} />);
    const user = userEvent.setup();
    await user.tab();
    await user.keyboard('{ArrowDown}');
    expect(onSave).toHaveBeenCalledWith('idle');
  });
});

describe('faded settings', () => {
  it('dim the row and keep the control working', async () => {
    const onSave = saved();
    render(<CheckSetting label="Sound" checked={false} onSave={onSave} faded />);
    const toggle = screen.getByRole('switch', { name: 'Sound' });
    expect(toggle).toBeEnabled();
    expect(toggle.closest('[class*="faded"]')).not.toBeNull();
    await userEvent.setup().click(toggle);
    expect(onSave).toHaveBeenCalledWith(true);
  });

  it('are not dimmed without the prop', () => {
    render(<TextSetting label="Editor command" value="code" onSave={saved()} />);
    expect(
      screen.getByRole('textbox', { name: 'Editor command' }).closest('[class*="faded"]'),
    ).toBeNull();
  });
});
