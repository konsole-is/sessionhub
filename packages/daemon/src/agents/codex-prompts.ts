import { hash, randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { HookEventParams, PendingQuestion, Session, SessionAlert } from '@sessionhub/protocol';
import type { LiveScreen } from '../pty/scrollback.ts';
import type { TerminalHost } from '../pty/terminal-host.ts';
import { takesInput } from '../review/takes-input.ts';
import { DraftTracker, KITTY_ENTER, terminalKeys } from '../sessions/draft-tracker.ts';
import type { SessionRecord } from '../store/store.ts';
import { codexFocus, codexMenu, foldedQuestionCount, menuDrawnAfter } from './codex-menu.ts';
import { CodexQuestions } from './codex-questions.ts';

export type InputSource = 'owner' | 'prompt' | 'automation' | 'release';

export interface HeldKeys {
  keys: string[];
  cancelled?: boolean;
  controls?: string;
  pasting?: boolean;
}

interface Run {
  terminal: string;
  generation: number;
  thread: string;
  file: string;
  prefix: string;
  reader: CodexQuestions;
  activeTurn?: string;
  questions: PendingQuestion[];
  queue: PendingQuestion[];
  notifiedGroups: Set<string>;
  sent: Set<string>;
  deferred: { index: number; count: number; at: number; skip: boolean }[];
  nextPosition?: { index: number; count: number; output: number };
  closedAtOutput?: number;
  choiceAfterOutput?: number;
  opening: boolean;
  waitingForPrompt?: InputSource;
  heldInput?: HeldKeys;
  navigating?: boolean;
  ownerQuestion?: string;
  selection?: { id: string | number; index: number; movedAtOutput?: number };
  editing: Map<string | number, DraftTracker>;
  pasteTarget?: 'dialog' | DraftTracker;
  input: number;
}

interface Options {
  host: TerminalHost;
  drafts: DraftTracker;
  session(id: string): SessionRecord | null;
  available(id: string, terminal: string): boolean;
  changed(id: string): void;
  alert(alert: SessionAlert): void;
}

const SKIP = '\x1d';
const INTERRUPT = '\x03';
const NEXT = '\x1b[1;2D';
const PREVIOUS = '\x1b[1;2C';

function displayedId({ id, title, options }: PendingQuestion) {
  return id + ':' + hash('sha256', JSON.stringify([title, options]), 'base64url');
}

function visibleChoices(screen: LiveScreen | null) {
  if (!screen) return;
  const row = screen.highlighted.findLast((i) => screen.lines[i]?.startsWith('  › '));
  if (row === undefined) return { count: 0 };
  const selected = screen.lines[row]?.match(/^ {2}› (\d+)\. /)?.[1];
  const other = screen.lines.findLast((line) => /^ {2}(› | {2})\d+\. Other\s*$/.test(line));
  if (selected && other)
    return { count: Number.parseInt(other.slice(4), 10) - 1, selected: Number(selected) - 1 };
}

/** Questions belong to the live Codex terminal, independently of whether a turn has stopped. */
export class CodexPrompts {
  private readonly runs = new Map<string, Run>();
  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
  }

  track(session: Session, terminal: string, event: HookEventParams) {
    const { id, agentSessionId: thread, transcriptPath: file } = session;
    const generation = this.options.host.generationOf(terminal);
    if (
      !thread ||
      !file ||
      !generation ||
      session.state === 'ended' ||
      session.state === 'archived'
    ) {
      this.runs.delete(id);
      return;
    }
    let run = this.runs.get(id);
    if (
      !run ||
      run.terminal !== terminal ||
      run.thread !== thread ||
      run.generation !== generation ||
      run.file !== file ||
      (event.event === 'SessionStart' && event.payload.source !== 'compact')
    ) {
      run = {
        terminal,
        generation,
        thread,
        file,
        prefix: 'codex:' + randomUUID() + ':',
        reader: new CodexQuestions(file, thread, event.at),
        questions: [],
        queue: [],
        notifiedGroups: new Set(),
        sent: new Set(),
        deferred: [],
        editing: new Map(),
        opening: false,
        input: 0,
      };
      this.runs.set(id, run);
    }
    if (
      session.attentionKind === 'permission' &&
      (event.event === 'PermissionRequest' || event.event === 'Notification')
    ) {
      run.closedAtOutput = this.options.host.outputEnd(terminal);
      run.input++;
    }
    const turn = event.payload.turn_id;
    if (event.event === 'UserPromptSubmit') {
      if (typeof turn === 'string' && turn) run.activeTurn = turn;
      else delete run.activeTurn;
    }
    if (event.event === 'Interrupt') {
      if (run.heldInput) run.heldInput.controls = '';
      run.deferred = [];
      for (const key of run.editing.keys()) if (typeof key === 'number') run.editing.delete(key);
      if (typeof run.selection?.id === 'number') delete run.selection;
      delete run.nextPosition;
      this.interrupt(session, typeof turn === 'string' && turn ? turn : run.activeTurn, event.at);
      delete run.activeTurn;
    }
  }

  interrupt(session: Session, turn?: string, at?: number) {
    const run = this.runs.get(session.id);
    if (!run || !this.current(session, run)) return;
    this.read(run);
    run.reader.interrupt(turn, at);
    run.input++;
    this.update(session, run);
  }

  private current(session: Session, run: Run) {
    return (
      session.state !== 'archived' &&
      session.state !== 'ended' &&
      !session.needsReopen &&
      session.agentSessionId === run.thread &&
      session.transcriptPath === run.file &&
      this.options.host.generationOf(run.terminal) === run.generation
    );
  }

  pending(session: Session) {
    const run = this.runs.get(session.id);
    if (!run?.questions.length || !this.current(session, run)) return;
    return run.questions.map((q) => ({ ...q, id: displayedId(q) }));
  }

  private active(id: string) {
    const run = this.runs.get(id);
    if (!run) return;
    const session = this.options.session(id);
    if (session && this.current(session, run)) return { session, run };
    this.runs.delete(id);
    if (session && run.questions.length) this.options.changed(id);
  }

  poll() {
    for (const id of this.runs.keys()) {
      const active = this.active(id);
      if (!active) continue;
      const { session, run } = active;
      this.read(run);
      this.update(session, run);
      if (
        run.waitingForPrompt &&
        (!this.blocksInput(id, run.waitingForPrompt) || this.heldControls(run))
      ) {
        delete run.waitingForPrompt;
        this.options.changed(id);
      }
    }
  }

  private consumed(run: Run, screen: LiveScreen | 'redrawing' | null) {
    if (run.closedAtOutput === undefined) return false;
    if (!menuDrawnAfter(screen, run.closedAtOutput, run.queue)) return true;
    delete run.closedAtOutput;
    return false;
  }

  private displayedFocus(run: Run, screen: LiveScreen | null) {
    const editor =
      run.ownerQuestion && run.editing.has(run.ownerQuestion)
        ? run.queue.find((q) => q.id === run.ownerQuestion)
        : undefined;
    return codexFocus(screen, run.queue, editor);
  }

  private focus(run: Run, screen: LiveScreen | null) {
    const focus = this.displayedFocus(run, screen);
    if (!focus || focus === 'unknown') return run.navigating ? 'unknown' : focus;
    if (this.consumed(run, screen)) return 'unknown';
    if (run.nextPosition) {
      if (!menuDrawnAfter(screen, run.nextPosition.output, run.queue)) return 'unknown';
      delete run.nextPosition;
    }
    if (focus !== 'prompt' && focus.count !== run.queue.length) return 'unknown';
    const question = focus === 'prompt' ? undefined : run.queue[focus.index];
    const active = question?.id;
    if (run.navigating && active !== run.ownerQuestion) return 'unknown';
    delete run.navigating;
    if (active) run.ownerQuestion = active;
    else delete run.ownerQuestion;
    if (
      question &&
      screen &&
      (run.selection?.id !== question.id ||
        run.selection.movedAtOutput === undefined ||
        menuDrawnAfter(screen, run.selection.movedAtOutput))
    ) {
      const selected = screen.highlighted.findLast((i) => screen.lines[i]?.startsWith('  › '));
      if (selected !== undefined) {
        const label = screen.lines[selected]?.match(/^ {2}› (\d+)\. /);
        if (label) run.selection = { id: question.id, index: Number(label[1]) - 1 };
      }
    }
    return focus;
  }

  private menu(run: Run) {
    const screen = this.options.host.liveScreen(run.terminal);
    if (screen === 'redrawing' || run.deferred.length || run.pasteTarget) return null;
    if (run.choiceAfterOutput !== undefined && !menuDrawnAfter(screen, run.choiceAfterOutput))
      return null;
    const focus = this.focus(run, screen);
    if (!focus || focus === 'unknown') return null;
    const menu = codexMenu(screen, run.queue);
    if (menu && run.editing.has(run.queue[menu.index]!.id)) return null;
    if (focus !== 'prompt' && menu?.index !== focus.index) return null;
    return menu;
  }

  private read(run: Run) {
    const position = run.nextPosition;
    if (!run.deferred.length && !position) return run.reader.read();
    let target: string | undefined;
    const match = () => {
      const queue = run.reader.pending.filter((q) => !run.sent.has(run.prefix + q.id));
      while (run.deferred.length) {
        const { count, index, at, skip } = run.deferred[0]!;
        if (queue.some((q, i) => i < count && q.at > at)) {
          run.deferred.shift();
          continue;
        }
        if (queue.length < count) break;
        run.deferred.shift();
        const [question] = queue.splice(index, 1);
        if (!question) continue;
        if (skip) run.reader.resolve(question.id);
        else run.sent.add(run.prefix + question.id);
      }
      if (position && !run.deferred.length && queue.length >= position.count)
        target ??= queue[position.index]?.id;
    };
    match();
    run.reader.read(match);
    if (position && target && !run.reader.pending.some((q) => q.id === target)) {
      run.editing.delete(position.index);
      if (run.selection?.id === position.index) delete run.selection;
      if (position.count === 1) run.closedAtOutput = position.output;
      delete run.nextPosition;
    }
  }

  private update(session: Session, run: Run) {
    const previous = run.questions;
    const pending = run.reader.visible;
    if (!previous.length && !pending.length) return;
    const questions: PendingQuestion[] = [];
    for (const q of pending) {
      const id = run.prefix + q.id;
      if (!run.reader.caughtUp && !previous.some((p) => p.id === id)) continue;
      questions.push({
        id,
        groupId: run.prefix + q.groupId,
        title: q.title,
        options: q.options,
        at: q.at,
        status: run.sent.has(id) ? 'sending' : 'terminal',
      });
    }
    // Codex advances the menu before the transcript confirms the answer.
    run.queue = questions.filter((q) => q.status !== 'sending');
    run.questions = questions;
    for (const q of previous) {
      if (run.queue.some((next) => next.id === q.id)) continue;
      run.editing.delete(q.id);
    }
    if (!run.deferred.length && (run.editing.size || typeof run.selection?.id === 'number')) {
      for (const [index, q] of run.queue.entries()) {
        if (run.selection?.id === index) run.selection.id = q.id;
        const draft = run.editing.get(index);
        if (!draft) continue;
        run.editing.set(q.id, draft);
        run.editing.delete(index);
      }
    }
    if (!run.queue.length) {
      delete run.navigating;
      delete run.ownerQuestion;
    } else if (run.reader.caughtUp) {
      if (run.ownerQuestion && !run.queue.some((q) => q.id === run.ownerQuestion)) {
        delete run.navigating;
        delete run.ownerQuestion;
      }
      const menu = this.menu(run);
      const q = menu && run.queue[menu.index];
      if (
        q &&
        q.options.length &&
        q.options.length <= 9 &&
        this.options.available(session.id, run.terminal)
      )
        q.status = 'ready';
    }
    if (isDeepStrictEqual(previous, questions)) return;
    this.options.changed(session.id);
    for (const q of questions) {
      if (run.notifiedGroups.has(q.groupId)) continue;
      run.notifiedGroups.add(q.groupId);
      this.options.alert({
        sessionId: session.id,
        title: session.title + ' has a question',
        body: q.title.slice(0, 160),
        prompt: true,
        questionGroupId: q.groupId,
      });
    }
  }

  redrawing(id: string) {
    const run = this.active(id)?.run;
    return !!run && this.options.host.liveScreen(run.terminal) === 'redrawing';
  }

  private heldControls(run: Run) {
    const controls = run.heldInput?.controls;
    if (!controls || run.pasteTarget || run.heldInput?.pasting) return '';
    const screen = this.options.host.liveScreen(run.terminal);
    if (screen === 'redrawing' || this.consumed(run, screen)) return '';
    const focus = this.displayedFocus(run, screen);
    if (focus !== 'prompt') return focus ? controls : '';
    const open = controls.indexOf(NEXT);
    return open < 0 ? '' : controls.slice(open);
  }

  holdInput(id: string, held: HeldKeys, data: string) {
    const run = this.active(id)?.run;
    if (!run || (!data.includes(SKIP) && !data.includes('\x1b') && !data.includes(INTERRUPT))) {
      held.keys.push(data);
      return '';
    }
    run.heldInput = held;
    const screen = this.options.host.liveScreen(run.terminal);
    const focus = screen !== 'redrawing' && this.displayedFocus(run, screen);
    const pending =
      held.controls || screen === 'redrawing' || focus === 'prompt' || (held.pasting && focus);
    let draft = '';
    let write = '';
    for (const { key, paste, pasting } of terminalKeys(data, held.pasting)) {
      held.pasting = pasting;
      if (!paste && key === INTERRUPT) {
        run.input++;
        held.cancelled = true;
        held.controls = '';
        write += key;
      } else if (pending && !paste && (key === SKIP || key === NEXT || key === PREVIOUS))
        held.controls = (held.controls ?? '') + key;
      else draft += key;
    }
    if (draft) held.keys.push(draft);
    return write;
  }

  sendHeldControls(id: string, held?: HeldKeys) {
    if (!held?.controls || held.pasting) return;
    const run = this.active(id)?.run;
    if (!run || run.heldInput !== held) return;
    const controls = this.heldControls(run);
    if (!controls) return;
    held.controls = '';
    const { write } = this.ownerInput(id, controls, held);
    if (write) this.options.host.write(run.terminal, write);
  }

  clearHeldInput(id: string, held?: HeldKeys) {
    const run = this.runs.get(id);
    if (run && run.heldInput === held) delete run.heldInput;
  }

  blocksInput(id: string, source: InputSource = 'automation') {
    const run = this.active(id)?.run;
    if (!run) return false;
    const screen = this.options.host.liveScreen(run.terminal);
    if (source === 'owner') {
      if (run.pasteTarget) return true;
      if (run.heldInput?.pasting || run.heldInput?.controls) return false;
      if (this.consumed(run, screen)) return false;
      if (screen === 'redrawing') return !!run.ownerQuestion || !!run.nextPosition;
      const menu = this.displayedFocus(run, screen);
      return !!menu && (menu === 'prompt' || !run.navigating || !!run.ownerQuestion);
    }
    const focus = screen === 'redrawing' ? 'unknown' : this.focus(run, screen);
    const releasingPaste = source === 'release' && run.pasteTarget === this.options.drafts;
    const pasting = !!run.pasteTarget && !releasingPaste;
    // Codex drops folded questions when a queued message submits at the main prompt.
    const blocked =
      pasting ||
      run.opening ||
      (focus === 'prompt' ? source === 'automation' : !!focus || !!run.questions.length);
    if (blocked) run.waitingForPrompt = source;
    else if (run.heldInput) run.heldInput.controls = '';
    return blocked;
  }

  private moveTo(run: Run, next: PendingQuestion | undefined, index: number, count: number) {
    if (next) {
      delete run.nextPosition;
      run.ownerQuestion = next.id;
      run.navigating = true;
    } else {
      delete run.ownerQuestion;
      delete run.navigating;
      run.nextPosition = { index, count, output: this.options.host.outputEnd(run.terminal) };
    }
  }

  private advance(run: Run, index: number, count = run.queue.length) {
    run.choiceAfterOutput = this.options.host.outputEnd(run.terminal);
    if (count === 1) {
      delete run.nextPosition;
      run.closedAtOutput = run.choiceAfterOutput;
    } else if (index + 1 < count) this.moveTo(run, run.queue[index + 1], index, count - 1);
    else this.moveTo(run, run.queue[index - 1], index - 1, count - 1);
  }

  /** Only main prompt input belongs in the draft. Hold it while a queued message awaits Enter. */
  ownerInput(id: string, data: string, held?: HeldKeys) {
    const active = this.active(id);
    if (!active) return { write: data, draft: data };
    const { run, session } = active;
    run.input++;
    const live = this.options.host.liveScreen(run.terminal);
    const screen = live === 'redrawing' ? null : live;
    const displayed = this.displayedFocus(run, screen);
    const dialog =
      !takesInput(session, 'now') &&
      (!displayed || typeof displayed !== 'object' || this.consumed(run, screen));
    if (
      !dialog &&
      !displayed &&
      !run.questions.length &&
      !run.nextPosition &&
      !run.pasteTarget &&
      !held &&
      !data.includes(INTERRUPT) &&
      !data.includes(SKIP) &&
      !data.includes('\x1b')
    )
      return { write: data, draft: data };
    let draft = '';
    let offset = 0;
    if (held?.pasting) {
      const [part] = terminalKeys(data, true);
      if (!part) return { write: '', draft };
      held.keys.push(part.key);
      held.pasting = part.pasting;
      data = data.slice(part.key.length);
    }
    for (const { key, paste, pasting } of terminalKeys(data, !!run.pasteTarget)) {
      if (run.pasteTarget) {
        if (run.pasteTarget !== 'dialog') run.pasteTarget.typed(run.terminal, key);
        if (!pasting) delete run.pasteTarget;
        offset += key.length;
        continue;
      }
      const interrupt = !paste && key === INTERRUPT;
      if (interrupt) run.choiceAfterOutput = this.options.host.outputEnd(run.terminal);
      if (pasting) run.pasteTarget = 'dialog';
      if (held && interrupt) {
        held.cancelled = true;
        held.controls = '';
      } else if (!dialog && !this.ownerKey(run, session, screen, displayed, key, paste)) {
        if (held) {
          delete run.pasteTarget;
          const immediate = this.holdInput(id, held, data.slice(offset));
          return { write: data.slice(0, offset) + immediate, draft };
        }
        if (pasting) run.pasteTarget = this.options.drafts;
        draft += key;
      }
      offset += key.length;
    }
    return { write: data, draft };
  }

  private ownerKey(
    run: Run,
    session: Session,
    screen: LiveScreen | null,
    displayed: ReturnType<typeof codexFocus>,
    data: string,
    paste: boolean,
  ): boolean {
    const skip = !paste && data === SKIP;
    const next = !paste && data === NEXT;
    const previous = !paste && data === PREVIOUS;
    const output = this.options.host.outputEnd(run.terminal);
    if (this.consumed(run, screen)) return skip;
    if (
      skip ||
      next ||
      run.nextPosition ||
      (displayed && typeof displayed === 'object' && displayed.count !== run.queue.length)
    ) {
      this.read(run);
      this.update(session, run);
      if (this.consumed(run, screen)) return skip;
    }
    const position =
      run.nextPosition &&
      (displayed === 'unknown' || !menuDrawnAfter(screen, run.nextPosition.output, run.queue))
        ? run.nextPosition
        : displayed;
    let focus: ReturnType<typeof codexFocus> = this.focus(run, screen);
    if (!run.navigating && position && typeof position === 'object') {
      if (position.index < 0 || position.index >= position.count) return true;
      if ((position.index >= run.queue.length || run.deferred.length) && !next && !previous) {
        const { index, count } = position;
        if (!skip) {
          const choices = visibleChoices(screen);
          if (paste && choices?.count && !run.editing.has(index)) return true;
          if (
            choices?.selected !== undefined &&
            (run.selection?.movedAtOutput === undefined ||
              menuDrawnAfter(screen, run.selection.movedAtOutput))
          )
            run.selection = { id: index, index: choices.selected };
          if (!this.submitted(run, index, choices?.count ?? 0, data, output)) return true;
        }
        run.editing.delete(index);
        if (run.selection?.id === index) delete run.selection;
        run.deferred.push({ index, count, at: Date.now(), skip });
        run.choiceAfterOutput = output;
        if (count === 1) {
          delete run.nextPosition;
          run.closedAtOutput = output;
        } else this.moveTo(run, undefined, Math.min(index, count - 2), count - 1);
        return true;
      }
      focus = { index: position.index, count: Math.max(position.count, run.queue.length) };
    }
    // The terminal takes keys in order, even when it has not drawn the new selection yet.
    if (run.navigating && !run.ownerQuestion) focus = 'prompt';
    if (((!screen && !focus) || focus === 'unknown') && run.ownerQuestion) {
      const index = run.queue.findIndex((q) => q.id === run.ownerQuestion);
      if (index >= 0) focus = { index, count: run.queue.length };
    }
    if (skip && focus !== 'prompt' && (focus || !screen)) {
      const position = typeof focus === 'object' && focus ? focus : { index: 0, count: 1 };
      const question = run.queue[position.index];
      // Skip removes a question locally. Codex writes no reply to the transcript.
      if (question && run.queue.length <= position.count) {
        run.reader.resolve(question.id.slice(run.prefix.length));
        this.advance(run, position.index, position.count);
        this.update(session, run);
      }
      return true;
    }
    if (!focus && !screen && run.queue.length && next) focus = 'prompt';
    if (!focus) return !screen && !!run.questions.length && run.opening;
    if (focus === 'unknown') return true;
    if (next || previous) {
      if (previous && (focus === 'prompt' || focus.index === 0)) {
        delete run.nextPosition;
        delete run.ownerQuestion;
        run.navigating = true;
      } else if (focus === 'prompt') {
        const count = (screen && foldedQuestionCount(screen.lines)) || run.queue.length;
        if (count) this.moveTo(run, count > run.queue.length ? undefined : run.queue[0], 0, count);
      } else {
        const index = focus.index + (previous ? -1 : 1);
        if (index < focus.count) this.moveTo(run, run.queue[index], index, focus.count);
      }
      return true;
    }
    if (focus === 'prompt') return false;
    if (run.deferred.length) return true;
    const q = run.queue[focus.index];
    if (!q) return true;
    if (paste && q.options.length && !run.editing.has(q.id)) return true;
    if (this.submitted(run, q.id, q.options.length, data, output)) {
      run.sent.add(q.id);
      this.advance(run, focus.index, focus.count);
    }
    this.update(session, run);
    return true;
  }

  private submitted(run: Run, id: string | number, options: number, data: string, output: number) {
    if (!options || run.editing.has(id)) {
      const draft = run.editing.get(id) ?? new DraftTracker();
      run.editing.set(id, draft);
      if (run.pasteTarget) run.pasteTarget = draft;
      return draft.typed(run.terminal, data);
    }
    if (data === '\x1b[A' || data === '\x1b[B') {
      const current = run.selection?.id === id ? run.selection.index : 0;
      const count = options + 1;
      const index = (current + (data === '\x1b[A' ? -1 : 1) + count) % count;
      run.selection = { id, index, movedAtOutput: output };
    } else if (/^[1-9]$/.test(data)) {
      if (Number(data) === options + 1) run.editing.set(id, new DraftTracker());
      return Number(data) <= options;
    } else if (data === '\r' || data === KITTY_ENTER) {
      if (run.selection?.id !== id || run.selection.index !== options) return true;
      run.editing.set(id, new DraftTracker());
    }
    return false;
  }

  /** True means a digit went to the menu. Only the matching transcript reply confirms it. */
  async choose(id: string, displayedQuestionId: string, option: number) {
    const run = this.runs.get(id);
    const question = run?.questions.find((q) => displayedId(q) === displayedQuestionId);
    if (
      !run ||
      run.opening ||
      !question ||
      question.status !== 'ready' ||
      !Number.isInteger(option) ||
      !question.options[option]
    )
      return false;
    const questionId = question.id;
    const { terminal, input } = run;
    const { host } = this.options;
    const group = host.foregroundGroup(terminal, true);
    run.opening = true;
    try {
      let opened = false;
      for (let attempt = 0; attempt < 24; attempt++) {
        if (attempt) await pause(25);
        await host.refreshForeground();
        const session = this.options.session(id);
        if (
          !session ||
          this.runs.get(id) !== run ||
          run.input !== input ||
          !this.current(session, run) ||
          !this.options.available(id, terminal)
        )
          return false;
        this.read(run);
        const pending = run.reader.pending;
        const latest = pending.find((q) => run.prefix + q.id === questionId);
        if (
          !run.reader.caughtUp ||
          run.sent.has(questionId) ||
          latest?.title !== question.title ||
          !isDeepStrictEqual(latest.options, question.options) ||
          pending.length !== run.questions.length ||
          pending.some((q, i) => run.prefix + q.id !== run.questions[i]?.id) ||
          host.foregroundGroup(terminal, true) !== group
        )
          return false;
        const menu = this.menu(run);
        if (!menu) {
          if (opened) continue;
          return false;
        }
        if (run.queue[menu.index]?.id !== questionId) return false;
        if (menu.selected === null) {
          if (!opened) {
            run.ownerQuestion = questionId;
            run.navigating = true;
            host.write(terminal, NEXT);
          }
          opened = true;
          continue;
        }
        // Codex submits on the number itself. An Enter would reach the next prompt.
        run.sent.add(questionId);
        this.advance(run, menu.index);
        host.write(terminal, String(option + 1));
        return true;
      }
      return false;
    } finally {
      run.opening = false;
      const session = this.options.session(id);
      if (session && this.runs.get(id) === run && this.current(session, run))
        this.update(session, run);
    }
  }
}
