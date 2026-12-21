import { REVIEW_SKILL_NAME } from '@sessionhub/protocol';

/**
 * The review skill: how an agent works in a review session, whose worktree is at the head of a
 * pull request that the session reads and does not change. `install` writes it beside the
 * sessionhub skill. The start prompt of a review session tells the agent to load it, and carries
 * the short form, `REVIEW_RULE`, for agents that take no skills.
 */
export { REVIEW_SKILL_NAME };

export const REVIEW_SKILL_MARKDOWN = `---
name: ${REVIEW_SKILL_NAME}
description: Use in a review session, when a message starts with [sessionhub review ...], before you report the status of a review session, and when new commits arrive on the pull request that you review.
---

# Reviewing a pull request in sessionhub

A review session reads a pull request of someone else. Your worktree is at the head of
the pull request. You do not change files, commit or push.

The owner uses the session to understand the pull request and decide what to say to its
author. The owner reads the Overview tab first. Write everything there about the pull
request, not about your work. "I checked out the new head and ran the tests" tells the
owner nothing about the pull request. "Restores now find only backups whose names carry
the new prefix" does.

## The summary

Call \`read_status\`, then \`report_status\` after your first \`explain_changes\` and each
time your view of the pull request changes. The \`summary\` explains the pull request to
an owner who has not read it:

1. What the pull request does and why: the problem it solves or the feature it adds, in
   the words of a user of the code. Name the behavior, not the files.
2. How it works: the main parts and how they fit together, in two or three sentences.
3. What is still open: the risks, bugs and questions that you found, each in one
   sentence with the place in the code. Say when you are not sure.

Aim for four to eight plain sentences. Leave out what you did to find this out, such as
the commands that you ran or the commits that you checked out. Say which tests you ran
only when the result matters to a risk.

## Phases

Keep one phase for the review, such as "Review #42", with a one-sentence \`note\` on where
it stands, such as "Two open risks; no proposals yet". Add a step for a concern only when
the owner must decide on it. Do not add phases for rounds, new heads or questions.

## New commits

When a message says that new commits arrived, check out the new head and call
\`explain_changes\` again. Then update the summary: what the new commits change in the
pull request, and which earlier concerns they settle or leave open. Keep the explanation
of the whole pull request; the owner reads only the summary.

## Answers in chat

The last message of a turn is what the owner sees when no summary exists yet. Write it as
you write the summary: about the pull request, its risks and the answer to the question,
not about the steps that you took.

## explain_changes

Group the files of the pull request into changes. The \`summary\` of each change says what
it does in the pull request and why, so that the owner can review the groups in order.
It does not say what you think of it. Put your concerns in the session summary, or in
proposals when the owner asks for them.

## Questions and proposals

- A message that starts with [sessionhub comment N ...] is a private question of the
  owner about lines of the pull request. Answer it with \`reply_to_comment\`.
- Propose review comments with \`propose_review_comments\` only when the owner asks for
  them. Write each for the author of the pull request: the problem, why it matters, and
  what to change.

## end_turn

End each turn with \`end_turn\`. Use \`waiting_for: "nothing"\` after you answered or
updated the summary, and "answer" when you need the owner to decide something.
`;
