import { firstPullRequest, phaseLinks, type Phase, type PhaseItem } from '@sessionhub/protocol';

/**
 * The phases of a new report, with the done work of the previous report that it left out
 * put back: a done phase or step whose title the new report has nowhere, the done steps of
 * a phase that it sends without them, and each pull request link that it drops from a
 * phase or step of the same title. Work that is not done may be dropped, because plans change.
 * `kept` names each thing that was put back, for the reply to the agent.
 */
export function keepPhaseHistory(
  previous: Phase[],
  next: Phase[],
): { phases: Phase[]; kept: string[] } {
  const kept: string[] = [];
  const titles = new Set(
    next.flatMap((phase) => [phase.title, ...(phase.items ?? []).map((item) => item.title)]),
  );
  const phases: Phase[] = next.map((phase) => ({
    ...phase,
    ...(phase.items ? { items: [...phase.items] } : {}),
  }));
  for (const old of previous) {
    const phase = phases.find((candidate) => candidate.title === old.title);
    if (!phase) continue;
    if (keepPullRequests(old, phase)) kept.push(`the pull request of "${phase.title}"`);
    const oldItems = old.items ?? [];
    oldItems.forEach((oldItem, index) => {
      const items = phase.items ?? [];
      const item = items.find((candidate) => candidate.title === oldItem.title);
      if (item) {
        if (keepPullRequests(oldItem, item))
          kept.push(`the pull request of the step "${item.title}" of "${phase.title}"`);
      } else if (oldItem.state === 'done' && !titles.has(oldItem.title)) {
        phase.items = insertInPlace(items, oldItems, index, { ...oldItem });
        kept.push(`the step "${oldItem.title}" of "${phase.title}"`);
      }
    });
  }
  previous.forEach((old, index) => {
    if (old.state !== 'done' || titles.has(old.title)) return;
    const copy: Phase = { ...old, ...(old.items ? { items: [...old.items] } : {}) };
    phases.splice(0, phases.length, ...insertInPlace(phases, previous, index, copy));
    kept.push(`the phase "${old.title}"`);
  });
  return { phases, kept };
}

/** Adds the pull request links of `old` that `step` lacks to `step`. Says whether it added one. */
function keepPullRequests(old: PhaseItem, step: PhaseItem): boolean {
  const links = phaseLinks(step);
  const urls = new Set(links.map((link) => ('url' in link ? link.url : null)));
  const dropped = phaseLinks(old).filter((link) => link.kind === 'pr' && !urls.has(link.url));
  if (dropped.length === 0) return false;
  step.links = [...links, ...dropped];
  step.pullRequest = firstPullRequest(step.links);
  return true;
}

/**
 * `list` with `entry` after the nearest entry before it in `order` that `list` has, or
 * first when `list` has none of them.
 */
function insertInPlace<T extends PhaseItem>(list: T[], order: T[], index: number, entry: T): T[] {
  for (let before = index - 1; before >= 0; before -= 1) {
    const at = list.findIndex((candidate) => candidate.title === order[before]!.title);
    if (at >= 0) return [...list.slice(0, at + 1), entry, ...list.slice(at + 1)];
  }
  return [entry, ...list];
}
