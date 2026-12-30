import { describe, expect, it } from 'vitest';
import type {
  RpcError} from '@sessionhub/protocol';
import {
  emptyProjectDesign,
  type ProjectStep,
  type ProjectView,
} from '@sessionhub/protocol';
import { chooseSteps } from './start-steps.ts';

const step = (id: string, title: string, more: Partial<ProjectStep> = {}): ProjectStep => ({
  id,
  title,
  state: 'next',
  sessionId: null,
  links: [],
  ...more,
});
const waits = (on: string) => ({ waits: [{ on, reason: 'It comes first', by: null }] });

function plan(steps: ProjectStep[], more: Partial<ProjectView> = {}): ProjectView {
  return {
    project: {
      id: 'p',
      name: 'Export',
      summary: '',
      ownerId: 'm',
      createdAt: 0,
      updatedAt: 0,
    },
    steps,
    sessionIds: [],
    repositories: [],
    pending: [],
    ...more,
  };
}

const choose = (view: ProjectView, ids: string[], ignoreWaits = false) =>
  chooseSteps(view, ids, ignoreWaits, (id) => `Title of ${id}`);

function refusal(call: () => unknown): { code: unknown; message: string } {
  try {
    call();
  } catch (error) {
    const { code, message } = error as RpcError;
    return { code, message };
  }
  throw new Error('no refusal');
}

describe('the choice of steps for a new session', () => {
  const parser = step('parser', 'Parser');
  const command = step('command', 'Export  command\n- "x"');

  it('names one step in the title and the prompt', () => {
    const chosen = choose(plan([parser, command]), ['parser']);
    expect(chosen.title).toBe('Parser');
    expect(chosen.prompt).toContain(
      'Work on this step of the project plan:\n- "Parser" (step_id parser)',
    );
    expect(chosen.prompt).not.toContain('command');
    expect(chosen.prompt).not.toContain('The owner chose to start');
  });

  it('gives several steps in plan order, each title on one line', () => {
    const chosen = choose(plan([parser, command]), ['command', 'parser']);
    expect(chosen.steps.map(({ id }) => id)).toEqual(['parser', 'command']);
    expect(chosen.title).toBe('Parser and 1 more');
    expect(chosen.prompt).toContain(
      '- "Parser" (step_id parser)\n- "Export command - "x"" (step_id command)\n',
    );
  });

  it('takes the title of the phase that holds all the steps', () => {
    const design = {
      ...emptyProjectDesign(),
      phases: [{ id: 'one', title: 'Export files', stepIds: ['parser', 'command'], links: [] }],
    } as unknown as ProjectView['design'];
    expect(choose(plan([parser, command], { design }), ['parser', 'command']).title).toBe(
      'Export files',
    );
    expect(
      choose(plan([parser, command, step('docs', 'Docs')], { design }), ['parser', 'docs']).title,
    ).toBe('Parser and 1 more');
  });

  it('refuses no steps, a step that is gone and a step that is not free', () => {
    const view = plan(
      [
        step('held', 'Held', { sessionId: 's' }),
        step('done', 'Done', { state: 'done' }),
        step('starting', 'Starting'),
        parser,
      ],
      { starting: ['starting'] },
    );
    expect(refusal(() => choose(view, [])).code).toBe('invalid');
    expect(refusal(() => choose(view, ['parser', 'gone'])).code).toBe('unknown_step');
    expect(refusal(() => choose(view, ['parser', 'held']))).toEqual({
      code: 'step_taken',
      message: '"Held" belongs to the session "Title of s".',
    });
    expect(refusal(() => choose(view, ['done'])).code).toBe('step_taken');
    expect(refusal(() => choose(view, ['starting'])).code).toBe('step_taken');
  });

  it('refuses a step that waits, unless the start takes what it waits for too', () => {
    const view = plan([parser, step('docs', 'Docs', waits('parser'))]);
    expect(refusal(() => choose(view, ['docs']))).toEqual({
      code: 'step_waits',
      message: '"Docs" waits for "Parser".',
    });
    expect(choose(view, ['docs', 'parser']).prompt).not.toContain('The owner chose to start');
  });

  it('starts on a step whose wait ended', () => {
    const view = plan([{ ...parser, state: 'done' }, step('docs', 'Docs', waits('parser'))]);
    expect(choose(view, ['docs']).steps).toHaveLength(1);
  });

  it('tells the agent which waits the owner skipped', () => {
    const view = plan([parser, step('docs', 'Docs', waits('parser'))]);
    expect(choose(view, ['docs'], true).prompt).toContain(
      'The owner chose to start although the plan says:\n- "Docs" waits for "Parser"\n',
    );
  });
});
