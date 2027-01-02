import { RpcError, type FocusedChange } from '@sessionhub/protocol';
import type { Store } from '../store/store.ts';

function affectedSections(change: FocusedChange) {
  return [...change.sections.map((s) => s.after.id), ...(change.withdrawnSectionIds ?? [])];
}

function readChange(body: unknown): FocusedChange {
  const { answerFor: _answerFor, ...change } = JSON.parse(String(body));
  return change;
}

export class ProjectUpdates {
  private readonly store: Store;
  constructor(store: Store) {
    this.store = store;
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
  /** Keep an undelivered answer with its change, even if another turn starts first. */
  markAnswer(sessionId: string, projectId: string, changeId: string) {
    const conversation = this.store.getSession(sessionId)?.agentSessionId;
    const terminalId = conversation ? undefined : this.store.agentTerminal(sessionId)?.id;
    if (!conversation && !terminalId) return;
    this.store.db
      .prepare(
        `UPDATE project_updates SET body=json_set(body, '$.answerFor', json(?))
         WHERE session_id=? AND project_id=? AND seq=?`,
      )
      .run(JSON.stringify(conversation ?? { terminalId }), sessionId, projectId, changeId);
  }
  bindAnswers(sessionId: string, terminalId: string, conversationId: string) {
    this.store.db
      .prepare(
        `UPDATE project_updates SET body=json_set(body, '$.answerFor', ?)
         WHERE session_id=? AND delivered=0 AND json_extract(body, '$.answerFor.terminalId')=?`,
      )
      .run(conversationId, sessionId, terminalId);
  }
  /** Answers for this conversation take precedence over older notices. */
  next(sessionId: string): FocusedChange | undefined {
    const row = this.store.db
      .prepare(
        `SELECT body FROM project_updates WHERE session_id=? AND delivered=0
         ORDER BY coalesce(json_extract(body, '$.answerFor')=?, 0) DESC, seq LIMIT 1`,
      )
      .get(sessionId, this.store.getSession(sessionId)?.agentSessionId ?? null);
    return row && readChange(row.body);
  }
  /** Without a claimed change ID, checks the next notice due for the session. */
  isAnswer(sessionId: string, projectId: string, changeId?: string): boolean {
    const id = changeId ?? this.next(sessionId)?.changeId;
    if (!id) return false;
    return !!this.store.db
      .prepare(
        `SELECT 1 FROM project_updates WHERE session_id=? AND project_id=? AND seq=?
         AND acknowledged=0 AND json_extract(body, '$.answerFor')=?`,
      )
      .get(sessionId, projectId, id, this.store.getSession(sessionId)?.agentSessionId ?? null);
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
    const change = readChange(row.body);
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
