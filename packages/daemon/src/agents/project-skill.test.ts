import { describe, expect, it } from 'vitest';
import { PROJECT_RULE } from '@sessionhub/protocol';
import {
  PROJECT_LAUNCH_RULE,
  PROJECT_SKILL_MARKDOWN,
  PROJECT_SKILL_NAME,
  PROJECT_UPDATE_TOOLS,
} from './project-skill.ts';
import { toolDescriptions, toolSchemas } from './tool-schemas.ts';

describe('the project skill', () => {
  it('names itself in its front matter', () => {
    expect(PROJECT_SKILL_MARKDOWN).toMatch(
      new RegExp(`^---\\nname: ${PROJECT_SKILL_NAME}\\ndescription: .+\\n---\\n`),
    );
    expect(PROJECT_SKILL_NAME).toBe('sessionhub-project');
  });

  it('names only tools and arguments that exist', () => {
    const tools = new Set(Object.keys(toolSchemas));
    const arguments_ = new Set([
      'step_id',
      'session_id',
      ...Object.keys(toolSchemas.end_turn.shape),
      'change_id',
      'reply_to',
      'file_id',
      'expected_version',
      'shared_files',
      'project_review',
      'decision_id',
    ]);
    // Every tool name has an underscore, so a word without one is a value, such as `doing`.
    const named = [...PROJECT_SKILL_MARKDOWN.matchAll(/`([a-z]+_[a-z_]+)`/g)].map(
      (match) => match[1]!,
    );
    expect(named.filter((name) => !tools.has(name) && !arguments_.has(name))).toEqual([]);
    for (const tool of ['read_project', 'propose_plan_change', 'report_status', 'send_to_session'])
      expect(named).toContain(tool);
  });

  it('groups working instructions by task', () => {
    const headings = [...PROJECT_SKILL_MARKDOWN.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    expect(headings).toEqual([
      'What a step is',
      'What stays in your session',
      'At the start',
      'When something changes',
      'Design, decisions and project files',
      'Changing the plan',
      'What a step waits for',
      'Before you ask another session',
      "Other people's text",
    ]);
  });

  it('names a tool that records each kind of settled change', () => {
    const section = PROJECT_SKILL_MARKDOWN.split('\n## ').find((part) =>
      part.startsWith('When something changes'),
    )!;
    const tools = [...section.matchAll(/use `([a-z_]+)`/g)].map((match) => match[1]!);
    expect(tools).toHaveLength(5);
    for (const tool of tools) expect(PROJECT_UPDATE_TOOLS).toContain(tool);
    expect(Object.keys(toolSchemas)).toEqual(expect.arrayContaining([...PROJECT_UPDATE_TOOLS]));
  });

  it('tells the agent to end the turn with a question after a stop, as the stop answer does', () => {
    const plan = PROJECT_SKILL_MARKDOWN.split('\n## ').find((part) =>
      part.startsWith('Changing the plan'),
    )!;
    expect(plan).toContain('Do not send it again');
    expect(plan).toContain('`end_turn`');
    expect(plan).toContain('waiting_for: "answer"');
  });

  it('sends the agent to read_status for the sessions that a message reaches, and else to the owner', () => {
    const ask = PROJECT_SKILL_MARKDOWN.split('\n## ').find((part) =>
      part.startsWith('Before you ask another session'),
    )!;
    expect(ask).toContain('only your parent session and your\ndirect child sessions');
    expect(ask).toContain('`read_status`');
    expect(ask).toContain('ask the\nowner');
  });

  it('makes the launch rule hold only while read_status shows a project', () => {
    expect(PROJECT_LAUNCH_RULE).toBe(
      `The rule below holds while read_status shows a project.\n${PROJECT_RULE}`,
    );
  });

  it('names no agent product and no configuration folder', () => {
    expect(PROJECT_SKILL_MARKDOWN).not.toMatch(/claude|codex|gemini/i);
  });
});

it('teaches the same routing with skills and with MCP guidance alone', () => {
  for (const instructions of [
    PROJECT_SKILL_MARKDOWN,
    [
      PROJECT_RULE,
      ...Object.entries(toolDescriptions).map(([name, description]) => name + ' ' + description),
    ].join(' '),
  ]) {
    for (const tool of [
      'read_step',
      'read_change',
      'read_design',
      'read_decision',
      'search_project',
      'publish_project',
      'propose_decision',
      'clarify_design',
      'propose_correction',
      'share_project_file',
      'comment_on_decision',
      'revise_decision',
    ])
      expect(instructions).toContain(tool);
    expect(instructions).toContain('change_id');
  }
});

it.each([
  ['the skill', PROJECT_SKILL_MARKDOWN],
  ['the short rule', PROJECT_RULE],
  ['the tool description', toolDescriptions.share_project_file],
])('%s shares the agreed planning documents unasked and other files on request', (_, text) => {
  const plain = text.replace(/\s+/g, ' ');
  expect(plain).toMatch(/design specification or (an )?implementation plan/i);
  expect(plain).toMatch(/whole project/i);
  expect(plain).toMatch(/owner agree/i);
  expect(plain).toMatch(/without being asked/i);
  expect(plain).toMatch(/other file(s)? only on explicit request/i);
  expect(plain).toMatch(/after you change .+ share it again .+file_id.+expected_version/i);
});

it('reminds the agent to share the planning documents where it publishes the project', () => {
  expect(toolDescriptions.publish_project).toContain('share_project_file');
});
