import type { HostReviewThread, ReviewPullRequest } from './model.ts';

export const REVIEW_QUESTION_NOTICE = 'The session asks you about review feedback in the Git tab';

/** The reference that starts each message of a review session, such as `[sessionhub review · o/r #7]`. */
export function reviewReference(slug: string, number: number): string {
  return `[sessionhub review · ${slug} #${number}]`;
}

/** The skill that a review session loads before anything else. The daemon installs it. */
export const REVIEW_SKILL_NAME = 'sessionhub-review';

/** The short form of the review skill, for an agent that takes no skills. */
export const REVIEW_RULE =
  'Send report_status with a briefing of the pull request, not of your work: its background, ' +
  'the bigger picture, its intent, how it works, its consequences and the open questions, ' +
  'in plain words without the names of files or functions. Send text null for a section that ' +
  'nothing states, and an empty list of points when there are none. The summary gives what the pull request does and what matters most. ' +
  'When new commits arrive, send the briefing again. ' +
  'Answer in chat about the pull request too, not about the steps that you took.';

function reference(pr: ReviewPullRequest): string {
  return reviewReference(pr.slug, pr.number);
}

/**
 * The first prompt of a review session for the pull request `pr`. It ends with the owner's
 * `instructions`, unless they are blank.
 */
export function reviewStartPrompt(pr: ReviewPullRequest, instructions: string): string {
  const own = instructions.trim();
  return [
    `${reference(pr)} This is a review session for the pull request "${pr.title}" by ${pr.author}`,
    `(${pr.url}), which merges ${pr.headRefName} into ${pr.baseRefName}.`,
    'Your worktree is at the head commit of the pull request.',
    '',
    `Load the ${REVIEW_SKILL_NAME} skill now and follow it. Without skills: ${REVIEW_RULE}`,
    '',
    'You read the code and answer the owner. Do not change files, commit or push.',
    '',
    'First, call explain_changes to group the files of the pull request into reviewable changes,',
    'with a short note for each group. Then report the briefing and the summary of the pull request',
    'with report_status.',
    '',
    'A message that starts with [sessionhub comment N ...] is a private question of the owner',
    'about lines of the pull request. Answer it with reply_to_comment.',
    '',
    'Propose review comments only with propose_review_comments, and only when the owner asks',
    'for them. The owner accepts, edits or rejects each one before it goes out.',
    ...(own ? ['', "The owner's instructions:", own] : []),
  ].join('\n');
}

/** The first line of a host thread, as `path:line by author: first line of its first comment`. */
function hostThreadLine(thread: HostReviewThread): string {
  const place = thread.line === null ? thread.path : `${thread.path}:${thread.line}`;
  const [first] = thread.comments;
  const author = first?.author.login ?? 'unknown';
  const text = first?.body.split('\n')[0] ?? '';
  return `  ${place} by ${author}: ${text}`;
}

/**
 * The message that asks the review session to propose comments for the whole pull request
 * `pr`. It lists each unresolved thread of `hostThreads`, so that the session does not repeat
 * them.
 */
export function reviewProposeMessage(
  pr: ReviewPullRequest,
  hostThreads: HostReviewThread[],
): string {
  const open = hostThreads.filter((thread) => !thread.resolved);
  const lines = [
    `${reference(pr)} Go through the whole pull request and propose review comments with`,
    'propose_review_comments: bugs, risks and unclear code that the author should change.',
    'Leave out what is only a matter of taste.',
  ];
  if (open.length > 0)
    lines.push(
      '',
      'Reviewers already left these open threads. Do not repeat them:',
      ...open.map(hostThreadLine),
    );
  return lines.join('\n');
}

/** The message that tells the review session that the pull request `pr` moved to a new head. */
export function reviewNewHeadMessage(
  pr: ReviewPullRequest,
  oldHead: string,
  newHead: string,
): string {
  return [
    `${reference(pr)} New commits arrived: the head moved from ${oldHead} to ${newHead}.`,
    `Run git checkout --detach ${newHead} in your worktree, then call explain_changes again`,
    'for the files of the pull request at the new head. Then send the briefing again and update the',
    'summary of report_status: say what the new commits change in the pull request, not what you did.',
  ].join('\n');
}
