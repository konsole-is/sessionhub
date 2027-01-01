import type { HostComment, HostItemLink, HostUser } from '@sessionhub/protocol';

export const userFields = 'author { login __typename }';
export const commentFields = `id url body createdAt publishedAt lastEditedAt ${userFields}`;
export const pageBefore = 'pageInfo { hasPreviousPage startCursor }';
/** The last comments of an issue or a pull request, and how many it has. */
export const conversationFields = `comments(last: 100) { totalCount nodes { ${commentFields} } ${pageBefore} }`;
/** A pull request or an issue that another item names. */
export const linkFields = 'number url title repository { nameWithOwner }';

export interface UserNode {
  login: string;
  __typename?: string;
}

export interface CommentNode {
  id: string;
  url?: string;
  body: string;
  createdAt: string;
  publishedAt?: string | null;
  lastEditedAt?: string | null;
  /** Only on a comment of a review thread. */
  state?: 'PENDING' | 'SUBMITTED';
  /** Only on a comment of a review thread. */
  pullRequestReview?: { id: string } | null;
  author: UserNode | null;
}

export interface PageInfoBefore {
  hasPreviousPage: boolean;
  startCursor: string | null;
}

export interface ConversationNode {
  totalCount?: number;
  pageInfo?: PageInfoBefore;
  nodes: CommentNode[];
}

export interface LinkNode {
  number: number;
  url: string;
  title?: string | null;
  repository?: { nameWithOwner: string } | null;
}

/** A deleted account has no author, and GitHub shows it as "ghost". */
export function toUser(node: UserNode | null | undefined): HostUser {
  return { login: node?.login ?? 'ghost', bot: node?.__typename === 'Bot' };
}

export function toComment(node: CommentNode): HostComment {
  const publishedAt = node.publishedAt ? Date.parse(node.publishedAt) : null;
  const createdAt = Date.parse(node.createdAt);
  return {
    id: node.id,
    url: node.url,
    author: toUser(node.author),
    body: node.body,
    createdAt,
    ...(publishedAt !== null && publishedAt > createdAt ? { publishedAt } : {}),
    editedAt: node.lastEditedAt ? Date.parse(node.lastEditedAt) : null,
    ...(node.state === 'PENDING' ? { pending: true } : {}),
    ...(node.pullRequestReview?.id ? { reviewId: node.pullRequestReview.id } : {}),
  };
}

export function toConversation(node: ConversationNode | null | undefined): {
  comments: HostComment[];
  commentCount: number;
} {
  const comments = (node?.nodes ?? []).map(toComment);
  return { comments, commentCount: node?.totalCount ?? comments.length };
}

export function toLink(node: LinkNode, closes: boolean): HostItemLink {
  return {
    url: node.url,
    repo: node.repository?.nameWithOwner ?? node.url.split('/').slice(3, 5).join('/'),
    number: node.number,
    title: node.title ?? null,
    closes,
  };
}

/** `links` without a second link to the same item. The first one stays. */
export function uniqueLinks(links: HostItemLink[]): HostItemLink[] {
  const seen = new Set<string>();
  return links.filter((link) => {
    const key = `${link.repo}#${link.number}`.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
