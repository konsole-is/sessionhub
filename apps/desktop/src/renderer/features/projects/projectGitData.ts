import type { HostItem } from '@sessionhub/protocol';
import { issueDetail, issueItem, prItem, pullRequestDetail } from '../../test/git.ts';

type GitExample = {
  repository: string;
  ownerSessionId: string;
  number: number;
  title: string;
  body: string;
  kind: 'pr' | 'issue';
  draft?: boolean;
  login?: string;
};

export function gitExample({
  repository,
  ownerSessionId,
  number,
  title,
  body,
  kind,
  draft,
  login = 'you',
}: GitExample): HostItem {
  const repo = 'example/' + repository;
  const author = { login, bot: false };
  const item = {
    key: 'github:' + repo + '#' + number,
    url: 'https://git.example/' + repo + (kind === 'pr' ? '/pull/' : '/issues/') + number,
    repo,
    ownerSessionId,
    sessionIds: [ownerSessionId],
    title,
    fetchedAt: Date.now(),
  };
  if (kind === 'issue') return issueItem(number, { ...item, issue: issueDetail({ author, body }) });
  return prItem(number, {
    ...item,
    mergeStatus: null,
    pullRequest: pullRequestDetail({
      author,
      body,
      state: draft ? 'draft' : 'open',
      headRefName: 'feature/' + title.toLowerCase().replaceAll(' ', '-'),
      updatedAt: item.fetchedAt,
      reviewDecision: null,
      approvals: 0,
      commits: [
        { oid: 'abc1234def', message: title, author: author.login, committedAt: item.fetchedAt },
      ],
      checks: [],
    }),
  });
}
