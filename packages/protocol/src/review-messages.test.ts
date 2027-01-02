import { describe, expect, it } from 'vitest';
import type { HostReviewThread, ReviewPullRequest } from './model.ts';
import {
  asksForProposals,
  asksForUpdate,
  autoreviewLabel,
  DEFAULT_AUTOREVIEW_INSTRUCTIONS,
  DEFAULT_OWN_AUTOREVIEW_INSTRUCTIONS,
  DEFAULT_REMINDER,
  FOLLOW_INSTRUCTIONS_LIMIT,
  isAutoreviewText,
  REVIEW_RULE,
  REVIEW_SKILL_NAME,
  reminderText,
  reviewFollowMessage,
  reviewNewHeadMessage,
  reviewProposeMessage,
  reviewReference,
  reviewUpdateMessage,
  reviewStartPrompt,
  updateText,
  withAutoreviewLabel,
  type FollowUp,
  type OpenPoint,
} from './review-messages.ts';

const pr: ReviewPullRequest & { head: string; base: string } = {
  head: 'b'.repeat(40),
  base: 'a'.repeat(40),
  slug: 'o/r',
  number: 7,
  url: 'https://github.com/o/r/pull/7',
  title: 'Retry failed uploads',
  author: 'mona',
  baseRefName: 'main',
  headRefName: 'retry-uploads',
  state: 'open',
  isOwn: false,
};

const thread = (patch: Partial<HostReviewThread>): HostReviewThread => ({
  id: 'T1',
  path: 'src/upload.ts',
  startLine: null,
  line: 12,
  resolved: false,
  outdated: false,
  comments: [
    {
      id: 'C1',
      author: { login: 'octocat', bot: false },
      body: 'Why retry three times?\nThe server already retries.',
      createdAt: 1,
      editedAt: null,
    },
  ],
  reviewId: null,
  ...patch,
});

describe('reviewReference', () => {
  it('names the repository and the number of the pull request', () => {
    expect(reviewReference('o/r', 7)).toBe('[sessionhub review · o/r #7]');
  });
});

describe('review messages', () => {
  it('each start with the reference of the pull request', () => {
    for (const message of [
      reviewStartPrompt(pr, ''),
      reviewProposeMessage(pr, []),
      reviewNewHeadMessage(pr, 'a'.repeat(40), 'b'.repeat(40)),
    ])
      expect(message.startsWith('[sessionhub review · o/r #7]')).toBe(true);
  });

  it('start prompt names the tools of a review session and forbids changes', () => {
    const prompt = reviewStartPrompt(pr, '');
    expect(prompt).toContain('Retry failed uploads');
    expect(prompt).toContain('explain_changes');
    expect(prompt).toContain('reply_to_comment');
    expect(prompt).toContain('propose_review_comments');
    expect(prompt).toContain('[sessionhub comment N');
    expect(prompt).toMatch(/do not change files, commit or push/i);
  });

  it('start prompt loads the review skill, with the short rule for agents without skills', () => {
    const prompt = reviewStartPrompt(pr, '');
    expect(prompt).toContain(`Load the ${REVIEW_SKILL_NAME} skill now`);
    expect(prompt).toContain(REVIEW_RULE);
    expect(prompt).toContain('report_status');
  });

  it('new head message asks for the summary of what the new commits change', () => {
    const message = reviewNewHeadMessage(pr, 'a'.repeat(40), 'b'.repeat(40));
    expect(message).toContain('send the briefing again and update the');
    expect(message).toContain('not what you did');
  });

  it('new head message sends the agent to its earlier groups before it groups the files again', () => {
    const message = reviewNewHeadMessage(pr, 'a'.repeat(40), 'b'.repeat(40));
    expect(message).toContain('read_explanations');
    expect(message.indexOf('read_explanations')).toBeLessThan(message.indexOf('explain_changes'));
  });

  it("start prompt ends with the owner's instructions", () => {
    const prompt = reviewStartPrompt(pr, '\n  Name the risks first.\n\nBe brief.\n');
    expect(prompt).toBe(
      `${reviewStartPrompt(pr, '')}\n\nThe owner's instructions:\nName the risks first.\n\nBe brief.`,
    );
  });

  it('start prompt names no instructions while they are blank', () => {
    expect(reviewStartPrompt(pr, ' \n ')).toBe(reviewStartPrompt(pr, ''));
    expect(reviewStartPrompt(pr, '')).not.toContain("The owner's instructions");
  });

  it('start prompt tells the agent that it runs the review with autoreview', () => {
    const prompt = reviewStartPrompt(pr, '', true);
    expect(prompt).toContain('You run this review for the owner');
    expect(prompt).not.toContain('only when the owner asks');
    expect(reviewStartPrompt(pr, '')).not.toContain('You run this review');
  });

  it('propose message lists only the unresolved host threads, by the first line of their first comment', () => {
    const message = reviewProposeMessage(pr, [
      thread({}),
      thread({ id: 'T2', path: 'src/done.ts', line: 3, resolved: true }),
    ]);
    expect(message).toContain('src/upload.ts:12 by octocat: Why retry three times?');
    expect(message).not.toContain('The server already retries.');
    expect(message).not.toContain('src/done.ts');
    expect(message).toContain('propose_review_comments');
    expect(message).toContain(`head ${pr.head}`);
    expect(message).toContain(`base ${pr.base}`);
    expect(message).toContain(`base_branch ${pr.baseRefName}`);
  });

  it('propose message lists the comments of the review and the rejected ones apart', () => {
    const comment = {
      id: 1,
      path: 'src/upload.ts',
      fromLine: null,
      toLine: 4,
      replyTo: null,
      body: 'Name the limit.\nIt is not clear.',
      origin: 'agent' as const,
      state: 'proposed' as const,
      outdated: false,
      createdAt: 1,
      updatedAt: 1,
    };
    const message = reviewProposeMessage(
      pr,
      [],
      [
        comment,
        { ...comment, id: 2, toLine: 9, body: 'Use a constant.', state: 'rejected' },
        { ...comment, id: 3, toLine: 12, body: 'Sent before.', state: 'submitted' },
      ],
    );
    expect(message).toMatch(
      /already in the review.*\n {2}src\/upload\.ts:4: Name the limit\.\n[^]*rejected.*\n {2}src\/upload\.ts:9: Use a constant\.$/,
    );
    expect(message).not.toContain('Sent before.');
  });

  it('propose message names a host thread without a current line by its path', () => {
    const message = reviewProposeMessage(pr, [thread({ line: null, outdated: true })]);
    expect(message).toContain('src/upload.ts by octocat: Why retry three times?');
  });

  it('new head message gives both heads and the checkout of the new head', () => {
    const oldHead = 'a'.repeat(40);
    const newHead = 'b'.repeat(40);
    const message = reviewNewHeadMessage(pr, oldHead, newHead);
    expect(message).toContain(oldHead);
    expect(message).toContain(`git checkout --detach ${newHead}`);
    expect(message).toContain('explain_changes');
  });
});

describe('reviewFollowMessage', () => {
  const concern = (id: string, body: string) => ({
    id,
    place: 'src/retry.ts:19',
    state: 'not resolved',
    earlier: null,
    comments: [{ author: 'owner', body }],
  });
  const follow = (patch: Partial<Parameters<typeof reviewFollowMessage>[0]> = {}) => ({
    message: 3,
    pullRequest: pr,
    events: ['mona pushed.'],
    head: 'a'.repeat(40),
    base: 'b'.repeat(40),
    newHead: false,
    sameChanges: false,
    reviewed: true,
    approved: null,
    concerns: [concern('T_1', 'Too slow.')],
    toRead: [],
    comments: [],
    ...patch,
  });

  it('leaves out the end when the owner cleared the instructions', () => {
    expect(reviewFollowMessage(follow(), 'Be strict.')).toMatch(/instructions:\nBe strict\.$/);
    expect(reviewFollowMessage(follow(), ' \n')).not.toContain('instructions:');
  });

  it('cuts long comments, but no concern, to fit the input box of an agent', () => {
    const many = Array.from({ length: 12 }, (_, index) => concern(`T_${index}`, 'x'.repeat(3000)));
    const text = reviewFollowMessage(follow({ concerns: many }), 'Be strict.');
    expect(text.length).toBeLessThan(8000);
    for (const { id } of many) expect(text).toContain(`${id} · src/retry.ts:19`);
    expect(text).toContain('read the rest on the host');
    expect(text).toMatch(/Be strict\.$/);
  });

  it('gives each comment of the owner to go through, with what is no concern in it', () => {
    const toRead = [
      { id: 'R_1', what: 'the overall comment of a review', body: 'Nice.\nUse the queue.' },
      { id: 'C_2', what: 'a comment', body: 'Add a test.', notConcerns: ['Add a test.'] },
    ];
    const text = reviewFollowMessage(follow({ concerns: [], toRead }), '');
    expect(text).toContain('R_1 · the overall comment of a review: Nice.\n  Use the queue.');
    expect(text).toContain('C_2 · a comment: Add a test.\n  The owner said');
    expect(text).toContain('no other open concern');
  });

  it('asks for the whole pull request when the owner did not review it', () => {
    expect(reviewFollowMessage(follow(), '')).not.toContain('all of its changes');
    const text = reviewFollowMessage(follow({ reviewed: false }), '');
    expect(text).toContain('The owner did not review this pull request:');
    expect(text).toContain('Go through all of its changes first.');
  });

  it('names the commit that sessionhub approved last', () => {
    const text = reviewFollowMessage(follow({ approved: 'c'.repeat(40) }), '');
    expect(text).toContain(`sessionhub approved the commit ${'c'.repeat(40)} for the owner.`);
  });

  it('shortens long conversations, but leaves out no concern', () => {
    const talk = Array.from({ length: 6 }, (_, index) => ({
      author: 'owner',
      body: `${index} ${'x'.repeat(3000)}`,
    }));
    const many = Array.from({ length: 12 }, (_, index) => ({
      ...concern(`T_${index}`, ''),
      comments: talk,
    }));
    const text = reviewFollowMessage(follow({ concerns: many }), 'Be strict.');
    expect(text.length).toBeLessThanOrEqual(8000);
    for (const { id } of many) expect(text).toContain(`${id} · src/retry.ts:19`);
    expect(text).toMatch(/more comments, read them on the host/);
    expect(text).toMatch(/Be strict\.$/);
  });

  it('counts what does not fit, and keeps the start and the instructions', () => {
    const count = 200;
    const text = reviewFollowMessage(
      follow({
        events: Array.from({ length: count }, (_, index) => `mona answered in T_${index}.`),
        concerns: Array.from({ length: count }, (_, index) => concern(`T_${index}`, 'Slow.')),
        comments: Array.from({ length: count }, (_, index) => ({
          id: `IC_${index}`,
          author: 'mona',
          body: 'y'.repeat(90),
        })),
      }),
      'Be strict.',
    );
    expect(text.length).toBeLessThanOrEqual(8000);
    expect(text).toContain('T_0 · src/retry.ts:19');
    expect(text).toMatch(/and \d+ more concerns/);
    expect(text).toContain(`Give it message 3, head ${'a'.repeat(40)}`);
    expect(text).toMatch(/Be strict\.$/);
  });

  it('fits with the longest instructions, names and places that it can get', () => {
    const at = { ...concern('T', 'x'.repeat(90)), place: `${'d/'.repeat(500)}retry.ts:19` };
    const own = `${'y'.repeat(FOLLOW_INSTRUCTIONS_LIMIT - 1)}.`;
    const text = reviewFollowMessage(
      follow({ events: Array(50).fill(`mona answered on ${at.place}.`), concerns: [at, at, at] }),
      own,
    );
    expect(text.length).toBeLessThanOrEqual(8000);
    expect(text).toMatch(/and \d+ more concerns/);
    expect(text.endsWith(own)).toBe(true);
  });

  it('keeps the start and the last comments of a long conversation before it cuts each short', () => {
    const comments = Array.from({ length: 60 }, (_, index) => ({
      author: 'mona',
      body: `Comment ${index} ${'x'.repeat(250)}`,
    }));
    const text = reviewFollowMessage(
      follow({ concerns: [{ ...concern('T_1', ''), comments }] }),
      '',
    );
    for (const index of [0, 55, 59]) expect(text).toContain(`Comment ${index} ${'x'.repeat(250)}`);
    expect(text).toContain('54 more comments, read them on the host');
  });

  it('says that the owner has no open concern', () => {
    expect(reviewFollowMessage(follow({ concerns: [] }), '')).toContain('no open concern');
  });
});

describe('withAutoreviewLabel', () => {
  it('puts the name of the agent on a line of its own before the text', () => {
    expect(withAutoreviewLabel('claude', 'Why?')).toBe('[Claude Autoreview]\n\nWhy?');
    expect(withAutoreviewLabel('codex', 'Why?')).toBe('[Codex Autoreview]\n\nWhy?');
  });

  it('does not repeat a label that the agent wrote', () => {
    const text = withAutoreviewLabel('claude', 'Why?');
    expect(withAutoreviewLabel('claude', text)).toBe(text);
    expect(withAutoreviewLabel('claude', '[Claude Autoreview] Why?')).toBe(text);
  });

  it('recognizes autoreview labels and ignores auto-fix labels', () => {
    expect(isAutoreviewText(withAutoreviewLabel('claude', 'Why?'))).toBe(true);
    expect(isAutoreviewText('  [Gemini Autoreview]\r\n\r\nCheck this.')).toBe(true);
    expect(isAutoreviewText('[Codex Autoreview]')).toBe(true);
    expect(isAutoreviewText('[Claude]\n\nFixed in commit abc123.')).toBe(false);
    expect(isAutoreviewText('[Claude Autoreview] inline text')).toBe(false);
    expect(isAutoreviewText('Quoted:\n[Claude Autoreview]\n\nWhy?')).toBe(false);
  });
});

describe('reviewFollowMessage with autoreview', () => {
  const follow = (autoreview: Partial<NonNullable<FollowUp['autoreview']>> = {}): FollowUp => ({
    message: 3,
    pullRequest: pr,
    events: ['mona pushed.'],
    head: 'a'.repeat(40),
    base: 'b'.repeat(40),
    newHead: false,
    sameChanges: false,
    reviewed: false,
    approved: null,
    concerns: [],
    toRead: [],
    comments: [],
    autoreview: { label: autoreviewLabel('claude'), started: false, unsent: [], ...autoreview },
  });

  it('asks for the comments before the assessment, and for no new review of the owner', () => {
    const text = reviewFollowMessage(follow(), DEFAULT_AUTOREVIEW_INSTRUCTIONS);
    expect(text).toContain('You run this review for the owner:');
    expect(text.indexOf('propose_review_comments')).toBeLessThan(text.indexOf('assess_review'));
    expect(text).toContain('Do not use review_again');
    expect(text).toContain('[Claude Autoreview]');
    expect(text).toContain(`Give it message 3, head ${'a'.repeat(40)}`);
    expect(text).not.toContain('use ask_owner, and say what you found');
    expect(text.endsWith(DEFAULT_AUTOREVIEW_INSTRUCTIONS)).toBe(true);
  });

  it('asks for the whole pull request only before the first review', () => {
    const whole = 'Go through all of its changes';
    expect(reviewFollowMessage(follow(), '')).toContain(whole);
    expect(reviewFollowMessage(follow({ started: true }), '')).not.toContain(whole);
  });

  it('lists the comments that did not go out, and fits with many of them', () => {
    const unsent = [
      { place: 'src/upload.ts:12', body: 'Name the limit.\nIt is not clear.' },
      { place: null, body: 'Please add a test.' },
    ];
    const text = reviewFollowMessage(follow({ unsent }), '');
    expect(text).toContain('src/upload.ts:12: Name the limit.\n  It is not clear.');
    expect(text).toContain('overall comment: Please add a test.');
    expect(text).toContain('Propose again');
    const many = Array.from({ length: 200 }, () => ({ place: 'a.ts:1', body: 'x'.repeat(500) }));
    const long = reviewFollowMessage(follow({ unsent: many }), 'Be strict.');
    expect(long.length).toBeLessThanOrEqual(8000);
    expect(long).toMatch(/and \d+ more comments/);
    expect(long.endsWith('Be strict.')).toBe(true);
  });

  it('explains that GitHub accepts no approval on an own pull request', () => {
    const text = reviewFollowMessage(
      { ...follow(), pullRequest: { ...pr, isOwn: true } },
      DEFAULT_OWN_AUTOREVIEW_INSTRUCTIONS,
    );
    expect(text).toContain('The owner wrote this pull request, so GitHub accepts no approval.');
    expect(text).toContain('sessionhub sends no approval and notifies the owner');
    expect(text).toContain('Finish the review when every concern is settled');
    expect(text).not.toContain('Approve when every concern is settled');
  });

  it('fits with the longest instructions', () => {
    const own = `${'y'.repeat(FOLLOW_INSTRUCTIONS_LIMIT - 1)}.`;
    const text = reviewFollowMessage(follow(), own);
    expect(text.length).toBeLessThanOrEqual(8000);
    expect(text.endsWith(own)).toBe(true);
  });
});

describe('reminderText', () => {
  const concern = (patch: Partial<OpenPoint> = {}): OpenPoint => ({
    path: 'retry.go',
    from: 19,
    to: 19,
    words: 'What happens when half of the backup is applied?',
    url: 'https://github.com/acme/widgets/pull/1#discussion_r1',
    ...patch,
  });

  it('lists each concern with its place, the words of the owner and a link', () => {
    const point = concern({ path: null, from: null, to: null, words: 'Can we split this?' });
    expect(reminderText(DEFAULT_REMINDER, [concern({ from: 17 }), point])).toBe(
      [
        'Thanks! These points from my review are still open:',
        '',
        '- `retry.go`, lines 17-19: "What happens when half of the backup is applied?" ([link](https://github.com/acme/widgets/pull/1#discussion_r1))',
        '- "Can we split this?" ([link](https://github.com/acme/widgets/pull/1#discussion_r1))',
        '',
        'Can you fix or answer them, and then request my review again? If I missed something, tell me in the thread.',
      ].join('\n'),
    );
  });

  it('keeps the words of a concern on one line, without its code blocks', () => {
    const words = 'Use a constant.\n\n```suggestion\nconst a = 1;\n```\nIt is  used twice.';
    expect(reminderText('{concerns}', [concern({ words, url: null })])).toBe(
      '- `retry.go`, line 19: "Use a constant. It is used twice."',
    );
    const block = '```suggestion\nconst a = 1;\n```';
    expect(reminderText('{concerns}', [concern({ words: block, url: null })])).toBe(
      '- `retry.go`, line 19',
    );
  });

  it('cuts long words after a word', () => {
    const text = reminderText('{concerns}', [concern({ words: 'word '.repeat(200), url: null })]);
    expect(text.length).toBeLessThan(350);
    expect(text).toMatch(/word…"$/);
  });

  it('names a concern on a whole file, or with lines that are gone, by its file', () => {
    expect(reminderText('{concerns}', [concern({ from: null, to: null, url: null })])).toBe(
      '- `retry.go`: "What happens when half of the backup is applied?"',
    );
  });

  it('puts the list at the end of a template that does not say where', () => {
    expect(reminderText('Still open:\n', [concern({ words: 'Why?', url: null })])).toBe(
      'Still open:\n\n- `retry.go`, line 19: "Why?"',
    );
  });

  it('uses the default for a blank template, and takes the words as they are', () => {
    expect(reminderText('  ', [concern()])).toBe(reminderText(DEFAULT_REMINDER, [concern()]));
    expect(reminderText('{concerns}', [concern({ words: "$& and $'", url: null })])).toBe(
      '- `retry.go`, line 19: "$& and $\'"',
    );
  });
});

describe('reviewUpdateMessage', () => {
  it('keeps the id and the place of each concern when the conversations do not fit', () => {
    const many = Array.from({ length: 12 }, (_, index) => ({
      id: `T_${index}`,
      place: `src/retry.ts:${index}`,
      state: 'not resolved',
      earlier: null,
      comments: [{ author: 'owner', body: 'x'.repeat(3000) }],
    }));
    const text = reviewUpdateMessage(pr, many);
    expect(text.length).toBeLessThan(8000);
    for (const { id, place } of many) expect(text).toContain(`${id} · ${place}`);
    expect([text, 'write_update'].map(asksForUpdate)).toEqual([true, false]);
  });

  it('is not mistaken for a comment that quotes a request', () => {
    const update = reviewUpdateMessage(pr, []);
    const proposals = reviewProposeMessage(pr, []);
    const quotes = [update, proposals].flatMap((text) => [
      text,
      `Look:\n${text}`,
      `Look:\r${text}`,
    ]);
    const quoting = reviewUpdateMessage(pr, [
      {
        id: 'T_1',
        place: 'src/retry.ts:1',
        state: 'not resolved',
        earlier: null,
        comments: quotes.map((body) => ({ author: 'mona', body })),
      },
    ])
      .split('\n')
      .slice(1)
      .join('\n');
    expect([asksForUpdate(quoting), asksForProposals(quoting)]).toEqual([false, false]);
    const title = `${update} ${proposals}`;
    const start = reviewStartPrompt({ ...pr, title }, '');
    expect([asksForUpdate(start), asksForProposals(start)]).toEqual([false, false]);
    // The agent can get a request behind other text.
    expect(asksForUpdate(`Another message.\n\n${update}`)).toBe(true);
    expect(asksForProposals(`Another message.\n\n${proposals}`)).toBe(true);
  });
});

describe('updateText', () => {
  const url = 'https://github.com/o/r/pull/7#c1';
  const open: OpenPoint = { path: 'a.ts', from: 4, to: 6, words: 'No limit\n yet.', url };
  const point = { path: null, from: null, to: null, url: null };

  it('lists what is missing with its place and link, one line each', () => {
    const { body, decisions } = updateText([open, { ...point, words: 'No runbook.' }], []);
    expect(body.split('\n').slice(2)).toEqual([
      `- \`a.ts\`, lines 4-6: No limit yet. ([link](${url}))`,
      '- No runbook.',
    ]);
    expect(decisions).toBeNull();
  });

  it('names what waits for the owner apart from the work of the author', () => {
    const { body, decisions } = updateText([], [open, point]);
    expect(body).toBe('');
    expect(decisions).toContain(`about [\`a.ts\`, lines 4-6](${url}), a point of my comment.`);
  });
});
