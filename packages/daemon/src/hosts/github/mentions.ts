import type { HostItemLink } from '@sessionhub/protocol';

/** The most mentions that one description adds, so that a long list does not flood the reads. */
const MAX_MENTIONS = 20;

const issueUrl = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)\b/g;
/** `#5` or `owner/repo#5`, after the start of a line, a space or an opening bracket. */
const shortRef = /(?<=^|[\s([])(?:([\w.-]+)\/([\w.-]+))?#(\d+)\b/gm;

/**
 * The items that the markdown `body` of an item of `owner/repo` names, in the order of the
 * text, without the text in code. A short reference such as `#5` can name a pull request
 * as well as an issue, so its link has the form of an issue link, which GitHub also
 * answers for a pull request.
 */
export function mentionsIn(body: string, owner: string, repo: string): HostItemLink[] {
  const text = body.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  const found = [...text.matchAll(issueUrl), ...text.matchAll(shortRef)].sort(
    (a, b) => a.index - b.index,
  );
  const links: HostItemLink[] = [];
  const seen = new Set<string>();
  for (const match of found) {
    const slug = match[1] ? `${match[1]}/${match[2]}` : `${owner}/${repo}`;
    const number = Number(match[3]);
    const key = `${slug}#${number}`.toLowerCase();
    if (number < 1 || seen.has(key)) continue;
    seen.add(key);
    links.push({
      url: `https://github.com/${slug}/issues/${number}`,
      repo: slug,
      number,
      title: null,
      closes: false,
    });
    if (links.length === MAX_MENTIONS) break;
  }
  return links;
}
