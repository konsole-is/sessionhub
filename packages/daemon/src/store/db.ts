import { chmodSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isFromOwner } from '@sessionhub/protocol';
import { makePrivateDir } from '../private-dir.ts';

const addReviewFollowing = 'ALTER TABLE reviews ADD COLUMN following TEXT;';

/**
 * Each entry moves the schema one version forward. Never edit an entry that has
 * shipped: add a new one.
 */
const migrations: string[] = [
  `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    cwd TEXT NOT NULL,
    agent TEXT NOT NULL,
    state TEXT NOT NULL,
    outside INTEGER NOT NULL DEFAULT 0,
    parent_id TEXT,
    agent_session_id TEXT,
    config_dir TEXT,
    transcript_path TEXT,
    attention TEXT,
    needs_reopen INTEGER NOT NULL DEFAULT 0,
    hooks_seen INTEGER NOT NULL DEFAULT 0,
    workspaces TEXT NOT NULL DEFAULT '[]',
    ancestors TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    ended_at INTEGER
  );
  CREATE UNIQUE INDEX sessions_agent_session ON sessions (agent, agent_session_id);

  CREATE TABLE terminals (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    cwd TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE status_reports (
    session_id TEXT PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
    summary TEXT NOT NULL,
    phases TEXT NOT NULL,
    diagram TEXT,
    at INTEGER NOT NULL
  );

  CREATE TABLE activity (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    text TEXT NOT NULL,
    tone TEXT NOT NULL
  );
  CREATE INDEX activity_session ON activity (session_id, at);

  CREATE TABLE artifacts (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT,
    path TEXT,
    saved_copy INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    pr TEXT,
    UNIQUE (session_id, url),
    UNIQUE (session_id, path)
  );

  CREATE TABLE explanations (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    root TEXT NOT NULL,
    position INTEGER NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    files TEXT NOT NULL,
    at INTEGER NOT NULL
  );

  CREATE TABLE test_links (
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    root TEXT NOT NULL,
    code_path TEXT NOT NULL,
    test_path TEXT NOT NULL,
    notes TEXT NOT NULL,
    coverage_path TEXT,
    "check" TEXT NOT NULL DEFAULT 'unchecked',
    checked_at INTEGER,
    PRIMARY KEY (session_id, root, code_path, test_path)
  );

  CREATE TABLE coverage_reports (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    root TEXT NOT NULL,
    path TEXT NOT NULL,
    format TEXT NOT NULL,
    file_times TEXT NOT NULL,
    lines TEXT NOT NULL,
    at INTEGER NOT NULL
  );

  CREATE TABLE threads (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    root TEXT NOT NULL,
    path TEXT NOT NULL,
    from_line INTEGER,
    to_line INTEGER,
    resolved INTEGER NOT NULL DEFAULT 0,
    github TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX threads_github ON threads (session_id, json_extract(github, '$.threadId'));

  CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    thread_id INTEGER NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    author TEXT NOT NULL,
    author_name TEXT NOT NULL,
    body TEXT NOT NULL,
    at INTEGER NOT NULL,
    posted INTEGER NOT NULL DEFAULT 0,
    from_transcript INTEGER NOT NULL DEFAULT 0,
    github_id TEXT,
    UNIQUE (thread_id, github_id)
  );

  CREATE TABLE reviewed (
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    root TEXT NOT NULL,
    path TEXT NOT NULL,
    PRIMARY KEY (session_id, root, path)
  );
  `,
  `ALTER TABLE sessions ADD COLUMN attention_kind TEXT;`,
  // A title that is the last part of the folder came from the folder; any other title the
  // owner typed or an agent gave at the start, and both stay.
  `ALTER TABLE sessions ADD COLUMN title_by TEXT NOT NULL DEFAULT 'owner';
  UPDATE sessions SET title_by = 'folder'
    WHERE title = replace(cwd, rtrim(cwd, replace(cwd, '/', '')), '');`,
  // Review threads and comments of any code host, not of GitHub alone. Every mirrored
  // thread so far came from GitHub.
  `ALTER TABLE threads RENAME COLUMN github TO host_ref;
  DROP INDEX threads_github;
  CREATE UNIQUE INDEX threads_host_ref ON threads (session_id, json_extract(host_ref, '$.threadId'));
  UPDATE threads SET host_ref = json_set(host_ref, '$.host', 'github', '$.hostName', 'GitHub')
    WHERE host_ref IS NOT NULL;
  ALTER TABLE messages RENAME COLUMN github_id TO host_id;
  UPDATE messages SET author = 'host' WHERE author = 'github';`,
  // The last read of each pull request and issue that a session works on, by item key.
  // An item belongs to no session here: the artifacts of the sessions name it.
  `CREATE TABLE host_items (
    key TEXT PRIMARY KEY,
    kind TEXT,
    title TEXT NOT NULL DEFAULT '',
    detail TEXT,
    fetched_at INTEGER,
    error TEXT,
    missing_at INTEGER,
    seen_open INTEGER NOT NULL DEFAULT 0,
    final_reads INTEGER NOT NULL DEFAULT 0
  );`,
  // The owner's read marks on the comments and reviews of each item. The first read of an
  // item marks everything on it as read, and sets baselined.
  `ALTER TABLE host_items ADD COLUMN baselined INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE host_item_marks (
    key TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    read_at INTEGER NOT NULL,
    PRIMARY KEY (key, entry_id)
  );`,
  // The entries that the session fixed on its own after auto-fix or Send to fix. One stays
  // Auto-fixed until the owner reviews it (reviewed_at) or reopens it (reopened_at).
  `CREATE TABLE host_fixes (
    key TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    thread_id TEXT,
    fixed_at INTEGER NOT NULL,
    reviewed_at INTEGER,
    reopened_at INTEGER,
    PRIMARY KEY (key, entry_id)
  );`,
  // Threads that the owner sent to fix from the Git tab.
  `ALTER TABLE threads ADD COLUMN fix INTEGER NOT NULL DEFAULT 0;`,
  // What auto-fix sent to a session, so that a restart sends nothing twice; the questions that
  // sessions handed back with ask_owner, by HostThreadRef id; and values of the daemon itself.
  `CREATE TABLE host_sends (
    key TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    -- 1 for an entry that waited when auto-fix was turned on, which auto-fix never sends.
    skipped INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (key, entry_id)
  );
  CREATE TABLE host_questions (
    key TEXT NOT NULL,
    ref TEXT NOT NULL,
    question TEXT NOT NULL,
    asked_at INTEGER NOT NULL,
    PRIMARY KEY (key, ref)
  );
  CREATE TABLE daemon_values (name TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  // The desktop notifications that the daemon sent, so that none repeats.
  `CREATE TABLE host_alerts (
    key TEXT NOT NULL,
    alert_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (key, alert_id)
  );`,
  // When the wait of a session on outside work started.
  `ALTER TABLE sessions ADD COLUMN waiting_since INTEGER;`,
  // The worktree that sessionhub created for the session when it started, as JSON.
  `ALTER TABLE sessions ADD COLUMN created_worktree TEXT;`,
  // The short answers to a question of the agent, as JSON.
  `ALTER TABLE sessions ADD COLUMN attention_options TEXT;`,
  // The last CI result of each pull request, by item key, so that a restart sends none twice.
  // status is 'due' until the owning session gets it, then 'sent', or 'dropped' when it is no
  // longer worth sending.
  `CREATE TABLE ci_results (
    key TEXT PRIMARY KEY,
    commit_oid TEXT NOT NULL,
    outcome TEXT NOT NULL,
    status TEXT NOT NULL,
    found_at INTEGER NOT NULL,
    -- 0 while the last read did not find this result again, such as during a rerun.
    confirmed INTEGER NOT NULL DEFAULT 1
  );`,
  // The report of an agent that ended its turn with end_turn "done", as JSON.
  `ALTER TABLE sessions ADD COLUMN done TEXT;`,
  // The review sessions: one row per session that reviews a pull request, with its pinned
  // commits, and the drafts and proposals of its comments.
  `CREATE TABLE reviews (
    session_id TEXT PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    number INTEGER NOT NULL,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    author TEXT NOT NULL,
    base_ref_name TEXT NOT NULL,
    head_ref_name TEXT NOT NULL,
    main_checkout TEXT NOT NULL,
    head TEXT NOT NULL,
    base TEXT NOT NULL,
    reviewed_head TEXT,
    state TEXT NOT NULL,
    is_own INTEGER NOT NULL DEFAULT 0,
    proposed_once INTEGER NOT NULL DEFAULT 0,
    pending_review INTEGER NOT NULL DEFAULT 0,
    host_threads TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE review_comments (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    from_line INTEGER,
    to_line INTEGER,
    reply_to TEXT,
    body TEXT NOT NULL,
    origin TEXT NOT NULL,
    state TEXT NOT NULL,
    outdated INTEGER NOT NULL DEFAULT 0,
    -- The pinned head at which the lines were picked.
    written_at TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX review_comments_session ON review_comments (session_id, id);`,
  // The pinned head that the lines of a private thread of a review session belong to, so that
  // a new head can move them. Null for every other thread, and for a thread whose code changed.
  `ALTER TABLE threads ADD COLUMN written_at TEXT;
  UPDATE threads SET written_at = (SELECT head FROM reviews WHERE reviews.session_id = threads.session_id)
    WHERE host_ref IS NULL;`,
  // The head that each review session last heard of, so that a message about a new head that
  // its agent did not take goes out at a later poll.
  `ALTER TABLE reviews ADD COLUMN notified_head TEXT;
  UPDATE reviews SET notified_head = head;`,
  // The model that the session started with, or null for the default of its agent.
  `ALTER TABLE sessions ADD COLUMN model TEXT;`,
  // The projects. project_events is the log of each project. projects, project_steps,
  // project_sessions and project_repositories are built from that log. They have no foreign
  // keys, so that a delete in another table cannot change them past the log.
  `CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    summary TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE project_events (
    project_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    at INTEGER NOT NULL,
    member_id TEXT NOT NULL,
    session_id TEXT,
    kind TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (project_id, seq)
  );
  CREATE TABLE project_steps (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    title TEXT NOT NULL,
    state TEXT NOT NULL,
    session_id TEXT,
    links TEXT NOT NULL
  );
  CREATE INDEX project_steps_project ON project_steps (project_id, position);
  CREATE TABLE project_sessions (
    session_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    joined_at INTEGER NOT NULL
  );
  CREATE INDEX project_sessions_project ON project_sessions (project_id, joined_at);
  CREATE TABLE project_repositories (
    project_id TEXT NOT NULL,
    path TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (project_id, path)
  );
  -- The plan changes that wait for the owner. They are not in the log until confirmed.
  CREATE TABLE project_pending_changes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    body TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX project_pending_changes_project ON project_pending_changes (project_id, at);`,
  // The messages of the owner were entries that start with "You asked: ". So were the messages
  // that sessionhub types and the notices that an agent sends itself, which stay events.
  `ALTER TABLE activity ADD COLUMN kind TEXT NOT NULL DEFAULT 'event';
  UPDATE activity SET kind = 'message', text = substr(text, length('You asked: ') + 1)
    WHERE substr(text, 1, length('You asked: ')) = 'You asked: '
    AND is_from_owner(substr(text, length('You asked: ') + 1));`,
  // AUTOINCREMENT gives a request that replaces another one an id that was never used.
  `CREATE TABLE artifact_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL UNIQUE REFERENCES sessions (id) ON DELETE CASCADE,
    artifact_ids TEXT NOT NULL,
    note TEXT,
    at INTEGER NOT NULL
  );`,
  `ALTER TABLE sessions ADD COLUMN uses_codex INTEGER;`,
  `ALTER TABLE messages ADD COLUMN quote_id INTEGER;
  ALTER TABLE messages ADD COLUMN private_reply_pending INTEGER;
  CREATE TABLE host_discussions (
    key TEXT NOT NULL,
    ref TEXT NOT NULL,
    opened_at INTEGER NOT NULL,
    PRIMARY KEY (key, ref)
  );
  -- An older client closed a question by marking the entry read. On a review
  -- thread the mark belongs to the last comment.
  INSERT INTO host_discussions (key, ref, opened_at)
    SELECT q.key, q.ref, q.asked_at FROM host_questions q
    LEFT JOIN host_items i ON i.key = q.key
    WHERE NOT EXISTS (
      SELECT 1 FROM host_item_marks m
      WHERE m.key = q.key AND m.read_at >= q.asked_at
        AND m.entry_id = COALESCE((
          SELECT json_extract(t.value, '$.comments[#-1].id')
          FROM json_each(i.detail, '$.threads') t
          WHERE json_extract(t.value, '$.id') = q.ref
        ), q.ref)
    );
  DELETE FROM host_questions WHERE (key, ref) NOT IN (SELECT key, ref FROM host_discussions);`,
  `CREATE TABLE turn_results (
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (session_id, request_key)
  ) WITHOUT ROWID;`,
  // Who asked, the comment that the question is about (negative for a private message), from
  // when a reply on the code host answers the question, and when the owner closed it in the app.
  `ALTER TABLE host_questions ADD COLUMN session_id TEXT;
  ALTER TABLE host_questions ADD COLUMN comment_id INTEGER;
  ALTER TABLE host_questions ADD COLUMN answers_from INTEGER;
  ALTER TABLE host_questions ADD COLUMN closed_at INTEGER;`,
  `ALTER TABLE status_reports ADD COLUMN briefing TEXT;
  ALTER TABLE reviews ADD COLUMN proposed_review TEXT;`,
  `CREATE TABLE project_designs (project_id TEXT PRIMARY KEY, body TEXT NOT NULL);
  CREATE TABLE project_updates (
    project_id TEXT NOT NULL, session_id TEXT NOT NULL, seq INTEGER NOT NULL,
    body TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0, acknowledged INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (project_id, session_id, seq)
  );
  CREATE INDEX project_updates_due ON project_updates(delivered,session_id);
  CREATE TABLE project_discussions (
    project_id TEXT NOT NULL, decision_id TEXT NOT NULL, session_id TEXT UNIQUE,
    PRIMARY KEY (project_id, decision_id)
  );`,
  `ALTER TABLE sessions ADD COLUMN independent_origin TEXT;`,
  `ALTER TABLE host_questions ADD COLUMN reply_id TEXT;`,
  // overall and suggestions are JSON. rejected_from is the state before a rejection that the
  // owner can still take back.
  `ALTER TABLE reviews ADD COLUMN overall TEXT;
  ALTER TABLE reviews ADD COLUMN suggestions TEXT;
  ALTER TABLE review_comments ADD COLUMN rejected_from TEXT;`,
  // about is the JSON of a ThreadAbout. thread_ids holds the last id that a thread got: an agent
  // can still reply with the id of a deleted thread, so no other thread may get that id.
  `ALTER TABLE threads ADD COLUMN about TEXT;
  ALTER TABLE threads ADD COLUMN applied_at INTEGER;
  ALTER TABLE review_comments ADD COLUMN previous TEXT;
  CREATE TABLE thread_ids (last INTEGER NOT NULL);
  INSERT INTO thread_ids SELECT coalesce(max(id), 0) FROM threads;`,
  // host_data is the JSON of a ReviewHostData.
  `ALTER TABLE reviews ADD COLUMN host_data TEXT;
  ALTER TABLE review_comments ADD COLUMN host_review_id TEXT;`,
  // The first two are JSON arrays of comment ids of the code host. Only comments from after
  // new_since are new, so that none from before this version is.
  `ALTER TABLE reviews ADD COLUMN seen_comments TEXT;
  ALTER TABLE reviews ADD COLUMN notified_comments TEXT;
  ALTER TABLE reviews ADD COLUMN new_since INTEGER;
  UPDATE reviews SET new_since = unixepoch() * 1000;`,
  // The first index covers only the posts of agents. With an index on every host_id, SQLite
  // reads all comments to find what was posted in one thread.
  `CREATE INDEX messages_agent_posts ON messages (host_id) WHERE author = 'agent' AND posted = 1;
  CREATE INDEX threads_host_thread ON threads (json_extract(host_ref, '$.threadId'));`,
  `ALTER TABLE host_discussions ADD COLUMN waits_for TEXT;
  ALTER TABLE host_discussions ADD COLUMN stopped INTEGER NOT NULL DEFAULT 0;`,
  // The merge base at the commit reviewed_head. The poller finds it where it is null. A review
  // that held only replies is not in host_data, so it can be missing at reviewed_head.
  `ALTER TABLE reviews ADD COLUMN reviewed_base TEXT;
  UPDATE reviews SET reviewed_base = base WHERE reviewed_head = head;
  ALTER TABLE reviews ADD COLUMN covered_review TEXT;
  UPDATE reviews SET covered_review = COALESCE((
    SELECT json_extract(sent.value, '$.id') FROM json_each(host_data, '$.sentReviews') AS sent
    WHERE json_extract(sent.value, '$.commitOid') = reviewed_head ORDER BY sent.key DESC LIMIT 1
  ), json_extract(host_data, '$.sentReviews[#-1].id')) WHERE reviewed_head IS NOT NULL;`,
  `ALTER TABLE reviews ADD COLUMN ended_at INTEGER;
  UPDATE reviews SET ended_at = unixepoch() * 1000 WHERE state IN ('merged', 'closed');`,
  // A wait once ran out after an hour and then needed the owner. Such a session waits again.
  `UPDATE sessions SET
    state = 'waiting',
    attention = CASE WHEN attention LIKE 'Waited an hour on % without news'
      THEN substr(attention, 19, length(attention) - 31) ELSE attention END,
    attention_kind = NULL,
    waiting_since = updated_at - 3600000
  WHERE state = 'needs_you' AND attention_kind = 'overdue';`,
  // What the owning session knows of the approvals of each open pull request. The row goes
  // when the session heard that the pull request merged or closed.
  `CREATE TABLE told_reviews (
    key TEXT PRIMARY KEY,
    -- The ids of the approving reviews, as JSON.
    approval_ids TEXT NOT NULL,
    approved INTEGER NOT NULL
  );`,
  `ALTER TABLE reviews ADD COLUMN concern_marks TEXT;`,
  addReviewFollowing,
  `ALTER TABLE threads ADD COLUMN pending_fix TEXT;`,
  `ALTER TABLE threads RENAME COLUMN pending_fix TO pending_comment;
  ALTER TABLE messages ADD COLUMN pending_answer TEXT;`,
  `ALTER TABLE messages ADD COLUMN request_id INTEGER;`,
  // A changed main checkout once needed the owner. Now only the agent hears of it.
  `UPDATE sessions SET state = 'idle', attention = NULL, attention_kind = NULL
  WHERE state = 'needs_you' AND attention_kind = 'checkout';`,
  // What each step waits for, and the steps that go together, as JSON. Built from project_events.
  `ALTER TABLE project_steps ADD COLUMN waits TEXT;
  ALTER TABLE projects ADD COLUMN recommended TEXT;`,
  `ALTER TABLE sessions ADD COLUMN title_settled INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE project_steps ADD COLUMN dependencies_declared INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE project_steps ADD COLUMN repository TEXT;`,
  // The session whose agent got the CI result, and the failed checks that it named, as JSON.
  `ALTER TABLE ci_results ADD COLUMN told TEXT;`,
  // due is 'proposed' or 'rejected' while a note waits. told is 1 once the session got one.
  `CREATE TABLE project_proposal_notes (
    project_id TEXT NOT NULL, session_id TEXT NOT NULL, decision_id TEXT NOT NULL,
    due TEXT, told INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (project_id, session_id, decision_id)
  );`,
  // The ids of the sessions that were archived while in the project, as JSON. Built from project_events.
  `ALTER TABLE projects ADD COLUMN archived_sessions TEXT;`,
  `ALTER TABLE projects ADD COLUMN autopilot TEXT;`,
  // Older requests could pick a child's newer copy of a URL or path the parent already registered.
  `ALTER TABLE artifacts ADD COLUMN shown INTEGER NOT NULL DEFAULT 0;
  UPDATE artifact_requests SET artifact_ids = (
    SELECT json_group_array(id ORDER BY position) FROM (
      SELECT local.id, min(ids.key) AS position
      FROM json_each(artifact_requests.artifact_ids) ids
      JOIN artifacts original ON original.id = ids.value
      JOIN artifacts local ON local.session_id = artifact_requests.session_id
        AND (local.id = original.id OR (local.created_at <= artifact_requests.at
          AND (original.url IS NOT NULL OR original.path IS NOT NULL)
          AND (original.url IS NULL OR local.url = original.url)
          AND (original.path IS NULL OR local.path = original.path)))
      GROUP BY local.id
    )
  );
  DELETE FROM artifact_requests WHERE artifact_ids = '[]';
  UPDATE artifacts SET shown = 1 WHERE id IN (
    SELECT ids.value FROM artifact_requests r, json_each(r.artifact_ids) ids
  );`,
];

export type Database = DatabaseSync;

/**
 * Opens the database and brings its schema up to date. Throws when a newer version
 * of sessionhub wrote the database. A power cut or a crash of the system can lose the last
 * saves, but it leaves the database intact. A crash of the daemon alone loses no save.
 */
export function openDatabase(file: string): Database {
  if (file !== ':memory:') makePrivateDir(dirname(file));
  const db = new DatabaseSync(file);
  // SQLite gives new -wal and -shm files the mode of the database file. The loop below
  // covers such files that an older version left with a wider mode.
  if (file !== ':memory:') chmodSync(file, 0o600);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000;');
  // The default flushes the disk at each save. On a slow disk, one flush can block the only
  // thread of the daemon for seconds, and a hook then gives up before it gets its answer.
  db.exec('PRAGMA synchronous = NORMAL;');
  db.function('is_from_owner', { deterministic: true }, (text) =>
    Number(isFromOwner(String(text))),
  );
  migrate(db);
  for (const extra of [`${file}-wal`, `${file}-shm`])
    if (existsSync(extra)) chmodSync(extra, 0o600);
  return db;
}

function missingReviewFollowing(db: Database, version: number): boolean {
  // Gemini preview builds used versions 42–44 for comment recovery before main added review tracking at 42.
  if (version < 42 || version > 44) return false;
  return !!db
    .prepare(
      `SELECT 1 FROM pragma_table_info('reviews') WHERE name = 'concern_marks'
       AND NOT EXISTS (SELECT 1 FROM pragma_table_info('reviews') WHERE name = 'following')
       AND EXISTS (SELECT 1 FROM pragma_table_info('threads') WHERE name IN ('pending_fix', 'pending_comment'))`,
    )
    .get();
}

function autopilotPreview(db: Database, version: number): boolean {
  // Previews counted autopilot in versions 50–52, so they lack one migration from main.
  if (version < 50 || version > 52) return false;
  return !!db.prepare("SELECT 1 FROM pragma_table_info('projects') WHERE name = 'autopilot'").get();
}

function migrate(db: Database): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (row.user_version > migrations.length) {
    db.close();
    throw new Error(
      `the database has schema version ${row.user_version}, but this sessionhub knows only up to ${migrations.length}. A newer sessionhub wrote it: update sessionhub.`,
    );
  }
  for (let version = row.user_version; version < migrations.length; version++) {
    db.exec('BEGIN');
    try {
      if (missingReviewFollowing(db, version)) db.exec(addReviewFollowing);
      else if (autopilotPreview(db, version)) db.exec(migrations[version - 1]!);
      else db.exec(migrations[version]!);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}

export function json<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string') return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
