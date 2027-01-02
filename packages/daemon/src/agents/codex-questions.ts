import { hash } from 'node:crypto';
import { statSync } from 'node:fs';
import { readRegularFile } from '../fs/regular-file.ts';

export interface CodexQuestion {
  id: string;
  groupId: string;
  turnId: string;
  title: string;
  options: string[];
  at: number;
}

interface OpenQuestion {
  question: CodexQuestion;
  record: { start: number; length: number; digest: string };
}

const blockSize = 512 * 1024;
const replyBlock =
  /^<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>$/;

function parse(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function timestamp(at: unknown): number {
  return typeof at === 'string' ? Date.parse(at) : NaN;
}

/** Tracks unanswered async questions in transcript order from launch time in milliseconds. */
export class CodexQuestions {
  private readonly file: string;
  private readonly threadId: string;
  private readonly since: number;
  private open = new Map<string, OpenQuestion>();
  private beforeRestart?: Map<string, OpenQuestion>;
  private readonly seen = new Set<string>();
  private readonly answered = new Set<string>();
  private readonly interrupted = new Set<string>();
  private interruptedThrough = -Infinity;
  private source?: string;
  private modified?: bigint;
  private size = 0;
  private searchEnd?: number;
  private offset = 0;
  private suffix = Buffer.alloc(0);
  private skipping = false;
  private current = false;

  constructor(file: string, threadId: string, since: number) {
    this.file = file;
    this.threadId = threadId;
    this.since = since;
  }

  get pending(): readonly CodexQuestion[] {
    return Array.from(this.open.values(), (entry) => entry.question);
  }

  /** Existing cards stay visible while the reader catches up with a replacement file. */
  get visible(): readonly CodexQuestion[] {
    return Array.from((this.beforeRestart ?? this.open).values(), (entry) => entry.question);
  }

  /** True only when the last read reached the end of a readable file on a record boundary. */
  get caughtUp(): boolean {
    return this.current;
  }

  /** Retry for new data or errors. onGroup sees pending IDs before replies in the same block. */
  read(onGroup?: () => void): void {
    const wasCurrent = this.current;
    this.current = false;
    try {
      const stat = statSync(this.file, { bigint: true });
      if (!stat.isFile()) return;
      const source = `${stat.dev}/${stat.ino}`;
      const size = Number(stat.size);
      if (
        wasCurrent &&
        !this.open.size &&
        this.source === source &&
        size === this.size &&
        this.modified === stat.mtimeNs
      ) {
        this.current = true;
        return;
      }
      if (
        source !== this.source ||
        size < this.size ||
        (size === this.size && this.modified !== stat.mtimeNs) ||
        (size > this.size && !this.openRecordsMatch())
      )
        this.restart(size);
      this.modified = stat.mtimeNs;
      this.source = source;
      this.size = size;
      const block = this.block();
      if (!block) return;
      const after = statSync(this.file, { bigint: true });
      if (
        after.dev !== stat.dev ||
        after.ino !== stat.ino ||
        after.size < stat.size ||
        (after.size === stat.size && after.mtimeNs !== stat.mtimeNs)
      )
        return;
      this.advance(block.start, block.bytes, onGroup);
      if (size === 0 && this.beforeRestart?.size) return;
      this.current =
        this.searchEnd === undefined && this.offset === Number(after.size) && !this.skipping;
      if (this.current) delete this.beforeRestart;
    } catch {
      // A rollout file can disappear between reads.
    }
  }

  private openRecordsMatch(): boolean {
    const records = new Set(Array.from(this.open.values(), (entry) => entry.record));
    for (const { start, length, digest } of records) {
      const prefix = start === 0 ? 0 : 1;
      const span = prefix + length + 1;
      const bytes = readRegularFile(this.file, span, {
        followSymlinks: true,
        fromEnd: true,
        endAt: start + length + 1,
      })?.bytes;
      if (
        bytes?.length !== span ||
        (prefix && bytes[0] !== 10) ||
        bytes.at(-1) !== 10 ||
        hash('sha256', bytes.subarray(prefix, -1)) !== digest
      )
        return false;
    }
    return true;
  }

  private restart(size: number): void {
    if (this.open.size) this.beforeRestart ??= this.open;
    this.open = new Map();
    this.seen.clear();
    this.skipping = false;
    this.offset = 0;
    this.suffix = Buffer.alloc(0);
    this.searchEnd = size;
  }

  private block(): { start: number; bytes: Buffer } | undefined {
    const end = this.searchEnd ?? Math.min(this.size, this.offset + blockSize);
    const start = this.searchEnd === undefined ? this.offset : Math.max(0, end - blockSize);
    const length = end - start + this.suffix.length;
    const part = readRegularFile(this.file, length, {
      followSymlinks: true,
      fromEnd: true,
      endAt: end,
    });
    if (!part || part.bytes.length !== length) return;
    // A truncated file can grow past the last offset between polls and keep its inode.
    if (!part.bytes.subarray(0, this.suffix.length).equals(this.suffix)) {
      this.restart(this.size);
      return this.block();
    }
    return { start, bytes: part.bytes.subarray(this.suffix.length) };
  }

  private advance(start: number, bytes: Buffer, onGroup?: () => void): void {
    let first = 0;
    // On resume, find the launch boundary from the end before publishing any questions.
    if (this.searchEnd !== undefined && start > 0) {
      first = bytes.indexOf(10) + 1;
      const lines = bytes.toString('utf8', first, bytes.lastIndexOf(10)).split('\n');
      if (!first || !lines.some((line) => timestamp(parse(line)?.timestamp) < this.since)) {
        this.searchEnd = start;
        return;
      }
    }
    this.searchEnd = undefined;
    let newline: number;
    while ((newline = bytes.indexOf(10, first)) >= 0) {
      if (!this.skipping) {
        const before = this.open.size;
        this.consume(bytes.subarray(first, newline), start + first);
        if (this.open.size > before) onGroup?.();
      }
      this.skipping = false;
      first = newline + 1;
    }
    // Leave an incomplete line on disk. Discard oversized records through the next newline.
    if (bytes.length - first === blockSize) this.skipping = true;
    const consumed = this.skipping ? bytes.length : first;
    if (consumed) this.suffix = Buffer.from(bytes.subarray(Math.max(0, consumed - 256), consumed));
    this.offset = start + consumed;
  }

  private consume(line: Buffer, start: number): void {
    if (!line.includes('"item_completed"')) return;
    const record = parse(line.toString('utf8'));
    const event = record?.payload;
    if (
      record?.type !== 'event_msg' ||
      event?.type !== 'item_completed' ||
      event.thread_id !== this.threadId
    )
      return;
    const at = event.completed_at_ms ?? timestamp(record.timestamp);
    if (!Number.isFinite(at) || at < this.since) return;
    const item = event.item;
    if (item?.type === 'UserMessage' && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (part?.type !== 'text' || typeof part.text !== 'string') continue;
        const body = replyBlock.exec(part.text.trim())?.[1];
        const replies = body && parse(body);
        if (Array.isArray(replies)) {
          for (const reply of replies) {
            const id = reply?.questionItemId;
            if (!this.open.has(id) && !this.beforeRestart?.has(id)) continue;
            this.answered.add(id);
            this.open.delete(id);
            this.beforeRestart?.delete(id);
          }
        }
      }
      return;
    }

    const groupId = item?.id;
    const turnId = event.turn_id;
    if (
      item?.type !== 'AgentMessage' ||
      item.delivery !== 'async' ||
      !Array.isArray(item.questions) ||
      typeof groupId !== 'string' ||
      !groupId ||
      typeof turnId !== 'string' ||
      !turnId ||
      this.interrupted.has(turnId)
    )
      return;
    if (at <= this.interruptedThrough) {
      this.interrupt(turnId);
      return;
    }
    if (this.seen.has(groupId)) return;
    this.seen.add(groupId);
    const source = { start, length: line.length, digest: hash('sha256', line) };
    for (const [index, question] of item.questions.entries()) {
      if (typeof question?.title !== 'string' || !question.title.trim()) continue;
      const { title } = question;
      const options = question.options ?? [];
      if (!Array.isArray(options) || !options.every((o) => typeof o === 'string')) continue;
      const id = JSON.stringify(['request_user_input_async', groupId, index]);
      if (this.answered.has(id)) continue;
      this.open.set(id, { question: { id, groupId, turnId, title, options, at }, record: source });
    }
  }

  /** Without a turn ID, retire turns with questions at or before the interrupt time. */
  interrupt(turnId?: string, at = Date.now()): void {
    const questions = [...this.open.values(), ...(this.beforeRestart?.values() ?? [])];
    if (turnId) this.interrupted.add(turnId);
    else {
      this.interruptedThrough = Math.max(this.interruptedThrough, at);
      for (const { question } of questions) {
        if (question.at <= this.interruptedThrough) this.interrupted.add(question.turnId);
      }
    }
    for (const { question } of questions) {
      if (!this.interrupted.has(question.turnId)) continue;
      this.open.delete(question.id);
      this.beforeRestart?.delete(question.id);
    }
  }
}
