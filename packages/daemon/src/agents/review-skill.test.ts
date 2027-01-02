import { describe, expect, it } from 'vitest';
import { REVIEW_RULE } from '@sessionhub/protocol';
import { PROJECT_SKILL_MARKDOWN } from './project-skill.ts';
import { REVIEW_SKILL_MARKDOWN, REVIEW_SKILL_NAME } from './review-skill.ts';
import { toolSchemas } from './tool-schemas.ts';

function section(heading: string): string {
  return REVIEW_SKILL_MARKDOWN.split('\n## ').find((part) => part.startsWith(heading))!;
}

const briefingFields = Object.keys(
  toolSchemas.report_status.shape.briefing.unwrap().shape,
) as string[];

const assessment = toolSchemas.assess_review.shape;
const concern = assessment.concerns.removeDefault().element.shape;

describe('the review skill', () => {
  it('names itself in its front matter', () => {
    expect(REVIEW_SKILL_MARKDOWN).toMatch(
      new RegExp(`^---\\nname: ${REVIEW_SKILL_NAME}\\ndescription: .+\\n---\\n`),
    );
    expect(REVIEW_SKILL_NAME).toBe('sessionhub-review');
  });

  it('names only tools, briefing sections and arguments that exist', () => {
    const tools = new Set(Object.keys(toolSchemas));
    const known = new Set([
      ...briefingFields,
      ...Object.keys(toolSchemas.report_status.shape.phases.unwrap().element.shape),
      'from_line',
      'waiting_for',
      'request_changes',
      'text_id',
      ...Object.keys(assessment),
      ...Object.keys(concern),
      ...concern.decision.options,
      ...assessment.outcome.options,
    ]);
    // Every tool name has an underscore, so a word without one is a value, such as `doing`.
    const named = [...REVIEW_SKILL_MARKDOWN.matchAll(/`([a-z]+_[a-z_]+)`/g)].map(
      (match) => match[1]!,
    );
    expect(named.filter((name) => !tools.has(name) && !known.has(name))).toEqual([]);
    for (const tool of [
      'report_status',
      'explain_changes',
      'propose_review_comments',
      'update_review_comment',
      'assess_review',
      'end_turn',
    ])
      expect(named).toContain(tool);
  });

  it('lists the sections of the briefing in the order of the tool', () => {
    const table = section('The briefing').split('### ')[0]!;
    const rows = [...table.matchAll(/^\| `([a-z_]+)` \|/gm)].map((match) => match[1]);
    expect(rows).toEqual(briefingFields);
  });

  it('asks for behavior in plain words, not the names of files or functions', () => {
    const briefing = section('The briefing');
    expect(briefing).toContain('### Write behavior, not names');
    expect(briefing).toContain('cannot follow the names of files, functions, types');
  });

  it('gives how it works as two to four short steps, with the cases left to the code', () => {
    const briefing = section('The briefing');
    expect(briefing).toContain('a numbered list of two to four steps');
    expect(briefing).toContain('one sentence of at most 25 words');
    expect(briefing).toContain('The rules for each case');
  });

  it('gives the summary as two sentences: what the pull request does, and what matters most', () => {
    const summary = section('The summary');
    expect(summary).toContain('It has two sentences');
    expect(summary).toContain('The second names the one consequence or open question');
  });

  it('leaves the review phases to sessionhub with or without the skill', () => {
    expect(PROJECT_SKILL_MARKDOWN).toContain('In a review session, sessionhub keeps the link');
    for (const instructions of [section('Phases'), REVIEW_RULE]) {
      expect(instructions).toContain('sessionhub updates the review phases');
      expect(instructions).toContain('step_id');
    }
  });

  it('asks for null instead of a guess when nothing states a section', () => {
    const briefing = section('The briefing');
    expect(briefing).toContain('Do not guess a section');
    expect(briefing).toContain('send `text` null');
  });

  it('tells consequences, which are certain, apart from open questions, which are doubts', () => {
    const briefing = section('The briefing');
    expect(briefing).toContain('A consequence is certain if the code is correct');
    expect(briefing).toContain('Do not put a doubt here');
  });

  it('asks to read the groups back and to send the whole briefing again when new commits arrive', () => {
    const commits = section('New commits');
    expect(commits).toMatch(/`read_explanations`[\s\S]*`explain_changes`/);
    expect(commits).toContain('send the whole `briefing` again');
  });

  it('writes up a discussion without the points of open threads, with the overall review', () => {
    const writeUp = section('Writing up the review');
    expect(writeUp).toContain('already made in an open thread');
    expect(writeUp).toContain('in `review`: a `body`');
    expect(writeUp).toContain('`verdict`');
  });

  it('carries the short rule for agents without skills in its own words', () => {
    expect(REVIEW_RULE).toContain('report_status');
    expect(REVIEW_RULE).toContain('briefing');
    expect(REVIEW_RULE).toContain('not of your work');
  });

  it('names no agent product and no configuration folder', () => {
    expect(REVIEW_SKILL_MARKDOWN).not.toMatch(/claude|codex|gemini/i);
  });
});
