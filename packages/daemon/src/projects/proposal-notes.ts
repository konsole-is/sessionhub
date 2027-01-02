import { proposalNote } from '@sessionhub/protocol';
import type { Store } from '../store/store.ts';

/**
 * A row stays after delivery so a session that heard about a proposal also hears the
 * verdict, even if a later revision no longer affects its work.
 */
export class ProposalNotes {
  private readonly store: Store;
  constructor(store: Store) {
    this.store = store;
  }

  /** A new revision tells `sessionIds`, and also each session that got a note about an earlier one. */
  proposed(projectId: string, decisionId: string, sessionIds: string[]): void {
    const { db } = this.store;
    db.prepare(
      'DELETE FROM project_proposal_notes WHERE project_id=? AND decision_id=? AND told=0',
    ).run(projectId, decisionId);
    db.prepare(
      "UPDATE project_proposal_notes SET due='proposed' WHERE project_id=? AND decision_id=?",
    ).run(projectId, decisionId);
    const insert = db.prepare(
      "INSERT OR IGNORE INTO project_proposal_notes(project_id,session_id,decision_id,due) VALUES(?,?,?,'proposed')",
    );
    for (const sessionId of sessionIds) insert.run(projectId, sessionId, decisionId);
  }

  /** Only sessions warned earlier need a verdict. A change note already carries the acceptance. */
  settled(
    projectId: string,
    decisionId: string,
    outcome: 'accepted' | 'rejected',
    changeRecipients: string[],
  ): void {
    const { db } = this.store;
    db.prepare(
      `DELETE FROM project_proposal_notes WHERE project_id=? AND decision_id=?
         AND (told=0 OR session_id IN (SELECT value FROM json_each(?)))`,
    ).run(projectId, decisionId, JSON.stringify(changeRecipients));
    db.prepare('UPDATE project_proposal_notes SET due=? WHERE project_id=? AND decision_id=?').run(
      outcome,
      projectId,
      decisionId,
    );
  }

  leave(sessionId: string): void {
    this.store.db.prepare('DELETE FROM project_proposal_notes WHERE session_id=?').run(sessionId);
  }

  /** The text of the oldest note that waits for the session, which counts as delivered from now on. */
  take(sessionId: string): string | null {
    const { db } = this.store;
    const row = db
      .prepare(
        'SELECT decision_id, due FROM project_proposal_notes WHERE session_id=? AND due IS NOT NULL ORDER BY decision_id LIMIT 1',
      )
      .get(sessionId);
    if (!row) return null;
    const decisionId = String(row.decision_id);
    db.prepare(
      'UPDATE project_proposal_notes SET told=1, due=NULL WHERE session_id=? AND decision_id=?',
    ).run(sessionId, decisionId);
    return proposalNote(
      decisionId,
      row.due === 'rejected' || row.due === 'accepted' ? row.due : 'proposed',
    );
  }
}
