import { describe, expect, it } from 'vitest';
import { REVIEW_RULE } from '@sessionhub/protocol';
import { REVIEW_SKILL_MARKDOWN, REVIEW_SKILL_NAME } from './review-skill.ts';
import { toolSchemas } from './tool-schemas.ts';

function section(heading: string): string {
  return REVIEW_SKILL_MARKDOWN.split('\n## ').find((part) => part.startsWith(heading))!;
}

describe('the review skill', () => {
  it('names itself in its front matter', () => {
    expect(REVIEW_SKILL_MARKDOWN).toMatch(
      new RegExp(`^---\\nname: ${REVIEW_SKILL_NAME}\\ndescription: .+\\n---\\n`),
    );
    expect(REVIEW_SKILL_NAME).toBe('sessionhub-review');
  });

  it('names only tools and arguments that exist', () => {
    const tools = new Set(Object.keys(toolSchemas));
    const named = [...REVIEW_SKILL_MARKDOWN.matchAll(/`([a-z]+_[a-z_]+)`/g)].map(
      (match) => match[1]!,
    );
    expect(named.filter((name) => !tools.has(name) && name !== 'waiting_for')).toEqual([]);
    for (const tool of ['report_status', 'explain_changes', 'reply_to_comment', 'end_turn'])
      expect(named).toContain(tool);
  });

  it('asks for a summary of the pull request, not of the work of the session', () => {
    const summary = section('The summary');
    expect(summary).toContain('`report_status`');
    expect(summary).toContain('What the pull request does and why');
    expect(summary).toContain('What is still open');
    expect(summary).toContain('Leave out what you did');
  });

  it('asks to update the summary with what new commits change', () => {
    const commits = section('New commits');
    expect(commits).toContain('`explain_changes`');
    expect(commits).toContain('update the summary');
  });

  it('carries the short rule for agents without skills in its own words', () => {
    expect(REVIEW_RULE).toContain('report_status');
    expect(REVIEW_RULE).toContain('not your work');
  });

  it('names no agent product and no configuration folder', () => {
    expect(REVIEW_SKILL_MARKDOWN).not.toMatch(/claude|codex|gemini/i);
  });
});
