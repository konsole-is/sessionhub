import { RpcError, type FocusedChange } from '@sessionhub/protocol';
import type { Store } from '../store/store.ts';

function affectedSections(change: FocusedChange) {
  return [...change.sections.map((s) => s.after.id), ...(change.withdrawnSectionIds ?? [])];
}

export type DecisionAnswer = { projectId: string; changeId: string };

export class ProjectUpdates {
  private readonly store: Store;
  private readonly answer: (sessionId: string) => DecisionAnswer | undefined;
  constructor(
    store: Store,
    answer: (sessionId: string) => DecisionAnswer | undefined = () => undefined,
  ) {
    this.store = store;
    this.answer = answer;
  }

  add(projectId: string, alerts: Record<string, FocusedChange>) {
    const insert = this.store.db.prepare(
      'INSERT INTO project_updates(project_id,session_id,seq,body) VALUES(?,?,?,?)',
    );
    for (const [id, change] of Object.entries(alerts)) {
      if (this.store.projectOfSession(id) === projectId)
        insert.run(projectId, id, Number(change.changeId), JSON.stringify(change));
    }
  }

  leave(sessionId: string) {
    this.store.db.prepare('DELETE FROM project_updates WHERE session_id=?').run(sessionId);
  }
  due() {
    return this.store.db
      .prepare('SELECT DISTINCT session_id FROM project_updates WHERE delivered=0')
      .all()
      .map((row) => String(row.session_id));
  }
  unread(sessionId: string) {
    return this.store.db
      .prepare('SELECT seq FROM project_updates WHERE session_id=? AND acknowledged=0 ORDER BY seq')
      .all(sessionId)
      .map((row) => String(row.seq));
  }
  /** The answer to the current turn's question takes precedence over older notices. */
  next(sessionId: string): FocusedChange | undefined {
    const answer = this.answer(sessionId);
    const row = this.store.db
      .prepare(
        `SELECT body FROM project_updates WHERE session_id=? AND delivered=0
         ORDER BY (project_id=? AND seq=?) DESC, seq LIMIT 1`,
      )
      .get(sessionId, answer?.projectId ?? null, answer?.changeId ?? null);
    return row && (JSON.parse(String(row.body)) as FocusedChange);
  }
  /** Without a claimed change ID, checks the next notice due for the session. */
  isAnswer(sessionId: string, projectId: string, changeId?: string): boolean {
    const answer = this.answer(sessionId);
    return (
      answer?.projectId === projectId &&
      answer.changeId === (changeId ?? this.next(sessionId)?.changeId)
    );
  }
  setDelivered(sessionId: string, changeId: string, delivered: boolean) {
    this.store.db
      .prepare(
        'UPDATE project_updates SET delivered=? WHERE session_id=? AND seq=? AND acknowledged=0',
      )
      .run(Number(delivered), sessionId, changeId);
  }

  read(projectId: string, sessionId: string, changeId: string) {
    const db = this.store.db;
    const row = db
      .prepare('SELECT body FROM project_updates WHERE project_id=? AND session_id=? AND seq=?')
      .get(projectId, sessionId, changeId);
    if (!row) throw new RpcError('No such change for this session', 'not_found');
    const change = JSON.parse(String(row.body)) as FocusedChange;
    const sections = new Set(affectedSections(change));
    const steps = new Set(change.stepIds);
    const later = db
      .prepare(
        'SELECT body FROM project_updates WHERE project_id=? AND session_id=? AND seq>? ORDER BY seq',
      )
      .all(projectId, sessionId, changeId);
    const supersededBy = later.flatMap((r) => {
      const next = JSON.parse(String(r.body)) as FocusedChange;
      const sectionIds = affectedSections(next).filter((id) => sections.has(id));
      const stepIds = next.steps
        .map((s) => s.after?.id ?? s.before?.id)
        .filter((id) => id && steps.has(id));
      const summary = change.summary && next.summary;
      const replaces =
        change.decisionId && next.replaces === change.decisionId ? next.replaces : undefined;
      return sectionIds.length || stepIds.length || summary || replaces
        ? [
            {
              changeId: next.changeId,
              sectionIds,
              stepIds,
              ...(summary && { summary: true }),
              ...(replaces && { replaces }),
            },
          ]
        : [];
    });
    db.prepare(
      'UPDATE project_updates SET delivered=1,acknowledged=1 WHERE project_id=? AND session_id=? AND seq=?',
    ).run(projectId, sessionId, changeId);
    return { ...change, supersededBy };
  }
}
