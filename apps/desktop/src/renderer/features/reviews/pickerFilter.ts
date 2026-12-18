import { fuzzyScore, type ReviewCandidate, type ReviewRepository } from '@sessionhub/protocol';

/** Whether the owner typed or pasted a link, and not a name or a filter. */
export const isLink = (text: string) => /^\s*https?:\/\//i.test(text);

/** The repositories whose name or slug matches `query`, best match first, as in the launcher. */
export function matchRepositories(
  repositories: ReviewRepository[],
  query: string,
): ReviewRepository[] {
  const text = query.trim();
  if (!text) return repositories;
  return repositories
    .map((repository) => ({
      repository,
      score: Math.max(
        fuzzyScore(text, repository.name) ?? -Infinity,
        fuzzyScore(text, repository.slug) ?? -Infinity,
      ),
    }))
    .filter(({ score }) => score > -Infinity)
    .sort((a, b) => b.score - a.score)
    .map(({ repository }) => repository);
}

/**
 * The pull requests that hold each word of `query` in their number, title, author, branch or
 * repository, in the order given.
 */
export function filterPullRequests(
  pullRequests: ReviewCandidate[],
  query: string,
): ReviewCandidate[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return pullRequests.filter(({ number, title, author, headRefName, slug }) => {
    const text = `#${number} ${title} ${author} ${headRefName} ${slug}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
