import type { SessionService } from '../sessions/session-service.ts';
import type { SessionRecord } from '../store/store.ts';

export function expectsTurnHooks(sessions: SessionService, session: SessionRecord): boolean {
  return sessions.isCodexSession(session) || sessions.tracksTurns(session.id);
}

/**
 * Whether a message to `session` must wait for the first hook of its agent. Before that hook, a
 * login or trust dialog can take typed text as its answer, but a message queue is safe.
 */
export function awaitsFirstHook(sessions: SessionService, session: SessionRecord): boolean {
  return expectsTurnHooks(sessions, session) && !sessions.queueOpen(session.id);
}

/** A reopened conversation can appear idle before the replacement agent checks in. */
export function awaitingAgent(session: SessionRecord, expectsHooks = true): boolean {
  return (
    session.needsReopen || session.state === 'starting' || (expectsHooks && !session.hooksSeen)
  );
}

/**
 * Whether typed text reaches the agent of `session` as a message now. It does when the turn
 * of the agent ended, whatever the session then shows to the owner, also a question that
 * the agent asked with end_turn. It does while the agent works only when `sendWhen` is
 * 'now'. A prompt for a permission, or a dialog of the agent, takes the text as its answer,
 * so it never does then.
 */
export function takesInput(session: SessionRecord, sendWhen: 'idle' | 'now'): boolean {
  switch (session.state) {
    case 'idle':
    case 'waiting':
      return true;
    case 'working':
      return sendWhen === 'now';
    case 'needs_you':
      return (
        session.attentionKind === 'question' ||
        session.attentionKind === 'review' ||
        session.attentionKind === 'overdue' ||
        session.attentionKind === 'checkout'
      );
    default:
      return false;
  }
}

/**
 * The text `instructions` for a message to `session`, with a reminder of the question that
 * the agent asked the owner, if one waits. The message starts a new turn, which takes the
 * question off the screen of the owner, so the agent must ask it again. `answers` is true when
 * the message holds an answer of the owner, which can settle that question too.
 */
export function withOpenQuestion(
  instructions: string,
  session: SessionRecord,
  answers = false,
): string {
  if (session.state !== 'needs_you' || session.attentionKind !== 'question') return instructions;
  const relation = answers
    ? 'The answer of the owner above can settle it, in whole or in part.'
    : 'This message is not the answer.';
  return [
    instructions.trim(),
    `Note from sessionhub: your question to the owner still waits for an answer: "${session.attention ?? ''}" ${relation} If you still need one after this work, ask again with end_turn, waiting_for "answer", and the same options.`,
  ].join('\n\n');
}
