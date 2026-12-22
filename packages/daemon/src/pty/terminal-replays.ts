import { randomUUID } from 'node:crypto';
import { RpcError, type ReplaySize, type ResultOf } from '@sessionhub/protocol';

type Page = ResultOf<'terminals.replay'>;

/** One connection can have several panes replaying the same terminal independently. */
export class TerminalReplays {
  private readonly opening = new Set<{ terminalId: string }>();
  private readonly pending = new Map<
    string,
    { terminalId: string; pages: IterableIterator<string>; next: string }
  >();

  async start(
    terminalId: string,
    snapshot: Promise<{ pages: IterableIterator<string>; sizes?: ReplaySize[] }>,
  ): Promise<Page & { sizes?: ReplaySize[] }> {
    const opening = { terminalId };
    this.opening.add(opening);
    try {
      const { pages, sizes } = await snapshot;
      if (!this.opening.has(opening)) return { buffer: '' };
      return { sizes, ...this.first(terminalId, pages) };
    } finally {
      this.opening.delete(opening);
    }
  }

  private first(terminalId: string, pages: IterableIterator<string>): Page {
    // Keep abandoned cursors bounded. Further panes can still use the legacy snapshot.
    if (this.pending.size >= 64) return { buffer: Array.from(pages).join('') };
    const buffer: string = pages.next().value ?? '';
    const next = pages.next();
    if (next.done) return { buffer };
    const replayId = randomUUID();
    this.pending.set(replayId, { terminalId, pages, next: next.value });
    return { buffer, replayId };
  }

  read(terminalId: string, replayId: string, cancel = false): Page {
    const replay = this.pending.get(replayId);
    if (!replay || replay.terminalId !== terminalId)
      throw new RpcError('No such terminal replay', 'not_found');
    const buffer = replay.next;
    if (!cancel) {
      const next = replay.pages.next();
      if (!next.done) {
        replay.next = next.value;
        return { buffer, replayId };
      }
    }
    this.pending.delete(replayId);
    return { buffer: cancel ? '' : buffer };
  }

  detach(terminalId: string): void {
    for (const opening of this.opening)
      if (opening.terminalId === terminalId) this.opening.delete(opening);
    for (const [id, replay] of this.pending) {
      if (replay.terminalId === terminalId) this.pending.delete(id);
    }
  }
}
