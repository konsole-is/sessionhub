# Local project design and files implementation plan

**Goal** Implement the approved [design](../specs/2026-12-20-project-design-and-files-design.md) in this isolated Sessionhub checkout. Keep GitHub publishing separate from local implementation.

**Architecture** Keep the daemon as the only writer. Record versioned project data in the SQLite project log. Use pure transitions defining the exact diff, ownership and affected session IDs. Keep snapshot bytes out of the log. Add the typed protocol before integrating daemon and renderer. Preserve the existing plan service and regular-session behavior.

**Contracts** The shared types live in packages/protocol/src/project-design.ts. The daemon owns RPC methods, MCP tools, private discussion sessions, notifications and the integration tests. File management, pure transitions and UI work have separate owners. Review the data flow together before handoff.

### Task 1: Versioned project files and local exports

- [x] In packages/daemon/src/projects/project-files.test.ts test snapshot persistence when the source or session disappears, same-name isolation, pinned versions, size/workspace validation, symlinks, repair and project deletion. Run red then green.
- [x] Implement only packages/daemon/src/projects/project-files.ts and tests. Export class ProjectFiles constructed with stateDir: string. Use import type { ProjectFile, ProjectDesign } from '@sessionhub/protocol' (shared protocol). Snapshot metadata ProjectFile = {id:string, version:number, name:string, size:number, digest:string, memberId:string, sessionId:string|null, at:number}. ProjectDesign = {sections: DesignSection[], decisions: ProjectDecision[], phases: DesignPhase[], files: ProjectFile[], ...}.
- [x] Provide async snapshot(projectId:string, path:string, roots:string[] | null, metadata:Omit<ProjectFile,'name'|'size'|'digest'>):Promise<ProjectFile> (null roots only for explicit owner picker), async read(projectId:string,file:ProjectFile):Promise<Buffer>, directory(projectId:string):string, sync(projectId:string,view:ProjectView,design:ProjectDesign):Promise<void>, remove(projectId:string):Promise<void>. The daemon handles membership, publication metadata version validation, timer/backoff and cleanup scheduling. Provide a safe way to reclaim failed snapshot blobs.
- [x] Write atomic, verified, safe and repairable files, index and readable current plan/design/accepted decisions. Keep canonical content and mirror separate. Reject substituted links and special files. No third-party deps.

### Task 2: Project review transition rules

- [x] In packages/daemon/src/projects/design-rules.test.ts test initial publish preserving old plans, retries, corrections, clarification, proposed/revised/rejected/accepted decisions, history, stale prevention, link validation, focused notifications including inheritance. Run failing tests before implementation.
- [x] Implement pure domain logic in packages/daemon/src/projects/design-rules.ts plus new helpers named design-*.ts as needed. Use packages/protocol/src/project-design.ts. Export function applyDesignCommand(view: ProjectView, design: ProjectDesign, command: DesignCommand, actor: {memberId:string,sessionId:string|null,at:number,changeId:string}): {design:ProjectDesign,changes:AppliedPlanChange[],alerts:Record<string,FocusedChange>}. AppliedPlanChange from ./project-events.ts. Throw RpcError on invalid requests. The daemon persists design and applies plan changes atomically via existing project event log, and handles read queries, session membership checks, file sharing, and comment agent dispatch.
- [x] Use IDs and revision checks per approved spec, protect published contracts and decisions, comments remain bound to revision, store diff and automatic links, derive exact affected step changes per session. Implement preview impact for affected session IDs. Ensure untouched step progress reports do not cause false conflicts. Validate referenced projects, files, sessions and sections within view. Provide helper for reconciling removed plan steps and phase memberships on ordinary plan edits.

### Task 3: Live desktop project review

- [x] Add renderer tests in apps/desktop/src/renderer/features/projects for project overview, live decision interaction, discussion and stale revisions. Run red then green. Implement actual UI in that folder (ProjectView.tsx and new files, do not overwrite existing untracked prototypes). Use shared types in packages/protocol/src/project-design.ts plus methods.ts, backend, and handles native file picker if needed.
- [x] Use existing projects.get ProjectView.design?:ProjectDesign, new projects.review RPC {projectId:string, command: DesignCommand} returns null, projects.file RPC {projectId:string,fileId:string,version:number} returns {content:string} or error, projects.share RPC {projectId:string,path:string,fileId?:string,expectedVersion?:number} returns ProjectFile. Use requestProjectFile():Promise<string|null> from ./pickProjectFile.ts. Reuse shared components as available. Regular-session changes are separate branches, keep self-contained.
- [x] Implement Overview, Design, Decisions and project file reading, contextual links, unified diffs, outcome and comment actions, @agent questions and affected sessions. Real data only. Keep existing session navigation and plan editing, preserve return context. No fake project story fixtures in production. Use small components and existing styles.

### Task 4: Connect daemon, agent tools and session lifecycle

- [x] Add protocol definitions and tests. Add a design event to project-events.ts, keep receipts and delivery state local, persist the reviewed changes in one transaction. Rebuild and restart should not repeat side effects. Add integrated tests before implementing.
- [x] Add project MCP reads and commands to agents/tool-schemas.ts and mcp-tools.ts, describe rules in project-skill.ts, skill.ts and project-messages.ts. Test focused reads, changed-session notifications, membership, file sharing and explicit discussion replies. Provide native file selection and typed RPCs in daemon.ts and desktop.
- [x] Verify with bounded vitest, tsc, lint, formatting and end-to-end checks for changed surfaces. Review against the spec and resolve integration issues.
