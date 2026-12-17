# CI results to the session: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** sessionhub tells the owning session when every check on the head commit of a pull request is done. It saves the logs of failed GitHub Actions jobs as files. Agents then stop watching CI themselves.

**Architecture:** The GitHub read gets the SHA of the commit whose checks it read and a log id per check. A pure function finds a CI result from two reads in a row. The review service records each result in a new `ci_results` table, due or sent. A new `CiSender` next to `AutoFix` types due results into sessions by the delivery rules. Before it sends a failure, it saves the logs of the failed jobs under `.sessionhub/ci-logs/` in the session folder. PR 2 lets the Claude hook hand a due result to a working Claude session.

**Tech Stack:** TypeScript, Node `node:sqlite`, zod, vitest, React (desktop Settings), `gh` CLI.

**Spec:** `docs/superpowers/specs/2026-12-17-ci-results-to-session-design.md`

## Global Constraints

- Feature PR 1 tracks #163, PR 2 tracks #164, epic #162. Commits end with `(#163)` or `(#164)`.
- Both PRs target `main` (`sub_pr_target: main`): PR 2 branches from `main` after PR 1 merges.
- No Claude names or `.claude` paths outside the Claude adapter (`packages/daemon/src/agents/claude-*.ts`). Other code asks an adapter capability.
- Nothing is posted to GitHub by this feature.
- Message reference prefix, exact: `[sessionhub checks · <owner/repo> #<number> · <short sha>]`, short sha = first 7 characters.
- Log path, exact: `<session cwd>/.sessionhub/ci-logs/<owner>/<repo>/<number>-<short sha>/<check file name>.log`.
- Configuration keys, exact: `reviews.ciResults` (boolean, default `true`), `reviews.ciRule` (string, default `DEFAULT_CI_RULE`), `reviews.ciInstructions` (string, default `DEFAULT_CI_INSTRUCTIONS`).
- Log size limit: 5 MiB; a longer log keeps its last 5 MiB after the line `[sessionhub cut the start of this log: it was <N> MB]`.
- No real agent (claude, codex, gemini) runs in tests.
- Heavy commands run through the bounded wrapper (`bounding-heavy-commands`): targeted test files with `--memory 4G --cpus 4`.

## Review Focus

- A check named with a slash or spaces (`build / test (ubuntu)`): the log file name must be safe. Test in Task 6.
- A session folder that is not a git repository: saving logs must not fail on `.git/info/exclude`. Test in Task 6.
- Two pull requests of one session with results in the same poll: one message holds both. Test in Task 7.
- The owning session archived while a result is due: nothing is typed, the row is dropped, the logs are deleted. Test in Task 7.
- A pull request with only commit statuses (no Actions): the message has links and "log not available", no download is tried. Test in Task 6.

---

## PR 1: CI results as prompts (#163)

### Task 1: Configuration and agent instructions

**Files:**

- Modify: `packages/protocol/src/agent-instructions.ts`
- Modify: `packages/protocol/src/config.ts` (the `reviewsSchema` and its default)
- Modify: `packages/daemon/src/agents/launch-instructions.ts`, `packages/daemon/src/agents/claude-instructions.ts`
- Modify: `packages/daemon/src/sessions/session-service.ts:1229` (call site)
- Test: `packages/protocol/src/agent-instructions.test.ts`, `packages/protocol/src/config.test.ts`

**Interfaces:**

- Produces: `DEFAULT_CI_RULE: string`, `DEFAULT_CI_INSTRUCTIONS: string` in `agent-instructions.ts`.
- Produces: `AgentInstructionSettings.reviews` gains `ciResults: boolean; ciRule: string`.
- Produces: `agentInstructionsText(settings, agent: { tracksTurns: boolean }): string`.
- Produces: `AgentInstructions.tracksTurns: boolean` (true for `ClaudeInstructions`).

- [ ] **Step 1: Write the failing tests**

`agentInstructionsText` with `ciResults: true` and `{ tracksTurns: true }` ends with `ciRule.trim()` after the auto-fix rule, joined by a blank line; with `{ tracksTurns: false }` or `ciResults: false` the CI rule is absent. `ConfigSchema.parse({})` gives `reviews.ciResults === true`, `reviews.ciRule === DEFAULT_CI_RULE`, `reviews.ciInstructions === DEFAULT_CI_INSTRUCTIONS`.

`DEFAULT_CI_RULE` text, exact:

> sessionhub watches the checks of this session's pull requests, and tells this session when all checks on the latest commit finish, in messages that start with [sessionhub checks ...]. Do not watch CI yourself: after a push, end the turn with end_turn, waiting_for "external", and wait for that message.

`DEFAULT_CI_INSTRUCTIONS` text, exact:

> For a failed check, search its log file with grep or a similar tool. Do not read the whole file. Fix the cause and push. If the failure needs the owner, such as a broken runner or a check that your change does not touch, end the turn with end_turn, waiting_for "answer", and a question. A pass needs no answer: go on with the work.

- [ ] **Step 2: Run them and see them fail**

Run: `python3 "$W" --memory 4G --cpus 4 -- pnpm exec vitest run packages/protocol/src/agent-instructions.test.ts packages/protocol/src/config.test.ts`
Expected: FAIL on the missing exports and keys.

- [ ] **Step 3: Implement** the constants, the three schema keys with their defaults (also in the `.default(() => …)` object), the `agent` parameter, `tracksTurns` on the interface and `ClaudeInstructions`, and pass `{ tracksTurns: instructions.tracksTurns }` at the call site.

- [ ] **Step 4: Run the tests and the type check of protocol and daemon.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(protocol): add the CI results setting and agent rule (#163)`

### Task 2: Checks commit and log ids from GitHub

**Files:**

- Modify: `packages/protocol/src/model.ts` (`PullRequestDetail`, `HostCheck`)
- Modify: `packages/daemon/src/hosts/code-host.ts` (`CodeHost`)
- Modify: `packages/daemon/src/hosts/github/pull-requests.ts` (query fields, `toCheck`, detail)
- Modify: `packages/daemon/src/hosts/github/github-host.ts` (`checkLog`)
- Modify: every test fake of `CodeHost` (find them with `grep -rn "implements CodeHost\|: CodeHost = " packages`)
- Test: `packages/daemon/src/hosts/github/pull-requests.test.ts`, `packages/daemon/src/hosts/github/github-host.test.ts`

**Interfaces:**

- Produces: `PullRequestDetail.checksCommit?: string | null` (the oid of the commit whose checks were read; missing in older stored data).
- Produces: `HostCheck.logId?: string | null` (an opaque id that `checkLog` takes; null when the host has no log).
- Produces: `CodeHost.checkLog(slug: string, logId: string): Promise<string>` (rejects when the download fails).

- [ ] **Step 1: Write the failing tests**

A fixture `commits(last: 1)` node with `commit.oid: 'c9'` maps to `detail.checksCommit === 'c9'`. A `CheckRun` with `databaseId: 4711` and `checkSuite.app.slug: 'github-actions'` maps to `logId: '4711'`; a `CheckRun` of another app and a `StatusContext` map to `logId: null`. `checkLog('o/r', '4711')` runs `gh api repos/o/r/actions/jobs/4711/logs` (assert the args through the existing `run` mock) and resolves with its stdout.

- [ ] **Step 2: Run them and see them fail.**

- [ ] **Step 3: Implement.** Add `oid` to `commits(last: 1) { nodes { commit { oid statusCheckRollup …`, and `databaseId checkSuite { app { slug } }` to `... on CheckRun`. `checkLog` uses `run('gh', ['api', \`repos/${slug}/actions/jobs/${logId}/logs\`], { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 })`.

- [ ] **Step 4: Run the tests and the type check.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(daemon): read the checks commit and job log ids from GitHub (#163)`

### Task 3: Finding a CI result

**Files:**

- Create: `packages/daemon/src/review/ci-results.ts`
- Test: `packages/daemon/src/review/ci-results.test.ts`

**Interfaces:**

- Produces:

```ts
export interface CiResult {
  commit: string; // full oid
  outcome: 'passed' | 'failed';
  total: number;
  failed: HostCheck[]; // in the order of the read
}
export function ciResultOf(
  previous: PullRequestDetail | null,
  current: PullRequestDetail,
): CiResult | null;
export function checksRun(detail: PullRequestDetail): boolean; // a check runs on the head commit
```

- [ ] **Step 1: Write the failing tests** (one `it` each):
  - null when `checksCommit !== headRefOid`, when `checksCommit` is missing, when there are no checks, when a check runs;
  - null when `previous` is null, has another `checksCommit`, another set of check names (compare sorted names), or a running check;
  - `{ outcome: 'failed', failed: [lint] }` when both reads agree and `lint` failed;
  - `{ outcome: 'passed', total: 7 }` when both reads agree and none failed;
  - a state change of one check between the reads (failed then passed on a rerun) still gives the current outcome.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement** the two functions.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(daemon): find a CI result from two agreeing reads (#163)`

### Task 4: The `ci_results` table

**Files:**

- Modify: `packages/daemon/src/store/db.ts` (append one migration)
- Modify: `packages/daemon/src/store/store.ts`
- Test: `packages/daemon/src/store/store.test.ts`

**Interfaces:**

- Produces:

```ts
export interface CiResultRecord {
  key: string; commit: string; outcome: 'passed' | 'failed';
  status: 'due' | 'sent' | 'dropped'; foundAt: number;
}
recordCiResult(key: string, commit: string, outcome: 'passed' | 'failed', status: 'due' | 'sent', at: number): boolean; // false when the same commit and outcome is already recorded
ciResult(key: string): CiResultRecord | null;
dueCiResults(): CiResultRecord[];
setCiResultStatus(key: string, status: 'sent' | 'dropped'): void;
```

Table: `ci_results (key TEXT PRIMARY KEY, commit_oid TEXT NOT NULL, outcome TEXT NOT NULL, status TEXT NOT NULL, found_at INTEGER NOT NULL)`, with a comment above the migration in the style of the others.

- [ ] **Step 1: Failing tests:** a first record is due; the same commit and outcome again returns false and keeps the status; a new outcome on the same commit replaces it as due; a new commit replaces it; `dueCiResults` lists only due rows; `setCiResultStatus` changes it.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(daemon): store the CI result of each pull request (#163)`

### Task 5: Record results in the review service

**Files:**

- Modify: `packages/daemon/src/review/review-service.ts` (`keepRead`, `apply`, new methods)
- Modify: `packages/daemon/src/sessions/session-service.ts` (`expireWaits`)
- Modify: `packages/daemon/src/daemon.ts` (pass the predicate to `expireWaits`)
- Test: `packages/daemon/src/review/review-service.test.ts`, `packages/daemon/src/sessions/session-service.test.ts`

**Interfaces:**

- Consumes: `ciResultOf`, `checksRun` (Task 3); store methods (Task 4).
- Produces: `ReviewService.ciDue(): Array<{ sessionId: string; key: string; ref: PullRequestRef; record: CiResultRecord; result: CiResult }>` (owning session of each due row; the `result` is recomputed from the stored detail).
- Produces: `ReviewService.baselineCi(): void` (records the result of every tracked pull request as sent).
- Produces: `ReviewService.ciRunning(sessionId: string): boolean`.
- Produces: `SessionService.expireWaits(now: number, keep?: (sessionId: string) => boolean): number`.

- [ ] **Step 1: Failing tests:**
  - two reads that agree on a failure create a due row for the member's key; one read does not;
  - with `ciResults: false`, nothing is recorded;
  - a pull request with `linkedOnly` gets no row;
  - a merged or closed read marks a due row `dropped`; a new head commit replaces the row;
  - with `ciResults: true`, a newly failing check adds the activity line but does not set the owning session to `needs_you` while `agentRunning` returns true; it still does for a session that tracks but does not own the pull request, and for an owning session whose agent does not run;
  - `expireWaits` keeps a `waiting` session over one hour while `keep` returns true, and expires it once `keep` returns false;
  - when the checks of the head commit of a session's pull request stop running, a `waiting` owning session gets `waitingSince` set to the time of the read.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** In `keepRead`, for `read.kind === 'pr'` and not `linkedOnly` and `config().reviews.ciResults`, call `ciResultOf(previous?.detail as PullRequestDetail ?? null, read.detail)` and `store.recordCiResult(key, …, 'due', now)`. `apply` needs the "agent runs" answer: give `ReviewServiceOptions` an `agentRunning?: (sessionId: string) => boolean` and use it only to skip `askOwner` for failed-check events of the owning session.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(daemon): record CI results and keep a CI wait open (#163)`

### Task 6: Log files of failed checks

**Files:**

- Create: `packages/daemon/src/review/ci-logs.ts`
- Modify: `packages/daemon/src/sessions/session-service.ts` (`archive`: delete the logs of each archived session)
- Test: `packages/daemon/src/review/ci-logs.test.ts`

**Interfaces:**

- Produces:

```ts
export interface SavedLog {
  check: HostCheck;
  path: string | null;
  bytes: number;
} // path relative to the session folder; null: not available
export const CI_LOG_LIMIT = 5 * 1024 * 1024;
export async function saveCiLogs(
  folder: string,
  number: number,
  commit: string,
  failed: HostCheck[],
  fetchLog: (logId: string) => Promise<string>,
): Promise<SavedLog[]>;
export function removeOldCiLogs(folder: string, number: number, keepCommit: string | null): void; // null removes every folder of that number
export function removeAllCiLogs(folder: string): void; // also .sessionhub/ when empty
export function logFileName(checkName: string): string; // safe file name
```

- [ ] **Step 1: Failing tests** (temp dirs, `fetchLog` fakes):
  - a failed check with a `logId` gets `.sessionhub/ci-logs/acme/widgets/120-3f2a9c1/lint.log` with the fetched text;
  - `logFileName('build / test (ubuntu)')` gives `build-test-ubuntu.log`, with no `/`;
  - a check with `logId: null` gives `path: null` and calls no fetch; a rejecting fetch gives `path: null`;
  - a 6 MiB log keeps its last 5 MiB after the cut line of Global Constraints;
  - in a git repository, `.sessionhub/` is in `<git common dir>/info/exclude` once, after two saves, and `git status --porcelain` shows nothing; in a plain folder the save works and writes no exclude;
  - `removeOldCiLogs(folder, 120, 'abc…')` removes `120-<other>` folders only; `removeAllCiLogs` removes `ci-logs` and the then-empty `.sessionhub`, and keeps `.sessionhub` when it holds another file.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** The exclude uses `git rev-parse --path-format=absolute --git-common-dir` through `tryGit` from `packages/daemon/src/git/git.ts`. In `archive`, call `removeAllCiLogs(session.cwd)` for each archived session before `removeCreatedWorktree`; catch and log errors.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(daemon): save failed CI job logs outside git (#163)`

### Task 7: The CI sender

**Files:**

- Create: `packages/protocol/src/ci-messages.ts` (export it from the package index)
- Create: `packages/daemon/src/review/ci-sender.ts`
- Modify: `packages/daemon/src/daemon.ts` (construct and start it next to `AutoFix`; call `reviews.baselineCi()` when the setting turns on)
- Test: `packages/protocol/src/ci-messages.test.ts`, `packages/daemon/src/review/ci-sender.test.ts`

**Interfaces:**

- Consumes: `ReviewService.ciDue`, `baselineCi`; `saveCiLogs`, `removeOldCiLogs`; `SessionService.sendToAgent`, `agentRunning`, `refreshAgents`; `CodeHost.checkLog`.
- Produces: `ciBlock(label: string, commit: string, result: { outcome; total; logs: SavedLog[] }): string` and `ciMessages(blocks: Array<{ label: string; blocks: string[] }>, instructions: string): string[]` (reuses `autoFixMessages` splitting; the first line says how many results and which pull requests).
- Produces: `class CiSender { constructor(options: CiSenderOptions); start(): void; run(): Promise<void> }`, and the exported pure rule `ciDelivery(session: SessionRecord, outcome: 'passed' | 'failed', sendWhen: 'idle' | 'now'): 'send' | 'keep' | 'drop'`.

Block format, exact:

```
[sessionhub checks · owner/repo #120 · 3f2a9c1] 2 of 7 checks failed:
  lint  https://…  log: .sessionhub/ci-logs/acme/widgets/120-3f2a9c1/lint.log (84 KB)
  deploy  https://…  log not available
[sessionhub checks · owner/repo #120 · 3f2a9c1] All 7 checks passed.
```

- [ ] **Step 1: Failing tests:**
  - `ciDelivery`: failure → `send` for idle, `waiting`, `needs_you` with kind `review` or `overdue`, `working` with `now`; `keep` for `working` with `idle`, `needs_you` with kind `permission` or `question`; pass → `send` for `waiting` and `overdue`, `keep` for `working`, `drop` for idle, `needs_you` with other kinds; `drop` for `archived` and `ended`.
  - `ciBlock` gives the exact lines above; `ciMessages` puts the instructions once at the end under `The owner's instructions:`.
  - `CiSender.run`: two due results of one session give one `sendToAgent` call; the rows become `sent` before typing; a session whose agent does not run keeps its rows due; a dropped pass becomes `dropped`; an archived session's rows become `dropped`; each sent result adds the activity line `Told the agent: 2 checks failed on #120` or `Told the agent: checks passed on #120`; with `ciResults: false`, nothing is sent; a failure calls `saveCiLogs` and then `removeOldCiLogs` with its commit; a row that Task 5 marked `dropped` because the pull request merged or closed calls `removeOldCiLogs(folder, number, null)` once.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement**, modelled on `AutoFix` (same schedule on `git` and `sessions` changes, same running/again loop). Turn-on: like `AutoFix`, keep the last seen value in `store.value('ciResults')`; on a change to on, call `reviews.baselineCi()`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(daemon): send CI results to the owning session (#163)`

### Task 8: Settings, skill and end_turn text

**Files:**

- Modify: `apps/desktop/src/renderer/features/settings/ReviewAlertsSection.tsx` (+ its test and story)
- Modify: `packages/daemon/src/agents/skill.ts`, `packages/daemon/src/agents/tool-schemas.ts` (`end_turn` description)
- Modify: `docs/` user docs that list the review alert settings, if any (`grep -rln "auto-fix" docs README.md`)
- Test: `apps/desktop/src/renderer/features/settings/ReviewAlertsSection.test.tsx`

- [ ] **Step 1: Failing test:** the section shows a switch "Tell the session about CI results" bound to `reviews.ciResults`, and a text area for `reviews.ciInstructions` with "Reset to the default", next to the auto-fix controls; toggling saves the config.
- [ ] **Step 2: Run and see it fail.**
- [ ] **Step 3: Implement.** Add to the skill text where it describes `waiting_for: "external"`, and to the `end_turn` description, the sentence: "When your instructions say that sessionhub watches CI, do not watch it yourself, and do not renew a wait on CI."
- [ ] **Step 4: Run the test; run the storybook skill for the changed story.**
- [ ] **Step 5: Commit** `feat(desktop): add the CI results setting (#163)`

### Task 9: PR 1 checkpoint

- [ ] Run `make check` through the wrapper (lint, lint-promises at `--memory 16G`, typecheck, test, build). Expected: all pass.
- [ ] Run coverage for the changed daemon files and send `link_tests` with the report.
- [ ] Review the whole diff locally against the spec; fix findings; then open PR 1 (`Fixes #163`), request Copilot review, address it until clean, merge.

## PR 2: Claude hook note (#164)

### Task 10: Hook delivery for a working session

**Files:**

- Modify: `packages/daemon/src/review/ci-sender.ts` (a `take(sessionId, at: 'tool' | 'stop', endedWithWait: boolean): string | null` that returns the due message and marks it sent)
- Modify: `packages/daemon/src/agents/claude-adapter.ts` (declare `hookNotes: true`)
- Modify: `packages/daemon/src/daemon.ts` (`answerHook`: `PostToolUse` answers with `{ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext } }`; `Stop` joins the CI text with the warning and reminder in `reason`)
- Test: `packages/daemon/src/review/ci-sender.test.ts`, `packages/daemon/src/daemon.test.ts` (or the existing hook test file)

**Interfaces:**

- Consumes: `CiSender` (Task 7); the `TurnEnd.waitingFor` of `turn-reports.ts` to know `endedWithWait` at `Stop`.
- Produces: `CiSender.take(...)`. `ciDelivery` returns `send` for a working session whose adapter has `hookNotes` and a failure; the sender's typing loop skips sessions whose adapter has `hookNotes` while they work.

- [ ] **Step 1: Failing tests:**
  - a failure due for a working Claude session is returned once by `take(…, 'tool', false)` and is `sent` afterwards; a second call returns null;
  - a pass is never returned for `'tool'`; for `'stop'` it is returned only when `endedWithWait` is true;
  - `answerHook` for `PostToolUse` with a due failure answers the `hookSpecificOutput` JSON; for `Stop` it blocks with a reason that holds both the report reminder and the CI text;
  - a session of an adapter without `hookNotes` still gets the typed prompt.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(daemon): hand CI results to a working Claude session in a hook (#164)`

### Task 11: PR 2 checkpoint

- [ ] `make check` through the wrapper; coverage and `link_tests`; local review; open PR 2 (`Fixes #164`, and `Closes #162`), Copilot review until clean, merge.

## Contracts

PR 2 starts after PR 1 merges, so the PRs do not run in parallel and need no contract.

## Conventions

- Vocabulary: "CI result" (the outcome of all checks on one commit), "due", "sent", "dropped". Never "build status" or "CI event".
- New daemon files live in `packages/daemon/src/review/` with the `ci-` prefix; pure functions are exported and tested without a store.
- Doc comments follow `feature-dev-workflow:writing-code-comments`: caller facts only.
- Error output goes to `process.stderr.write` with the subject first, as in `auto-fix.ts`.
