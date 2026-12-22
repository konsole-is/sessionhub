import { isUtf8 } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  RpcError,
  emptyProjectDesign,
  type ProjectFile,
  type ProjectView,
  type ParamsOf,
  type ResultOf,
} from '@sessionhub/protocol';
import type { Store } from '../store/store.ts';
import { ProjectFiles } from './project-files.ts';

const cleanupPrefix = 'project-cleanup:';

export class ProjectMirror {
  private readonly files: ProjectFiles;
  private readonly store: Store;
  private readonly view: (id: string) => ProjectView;
  private readonly jobs = new Map<string, Promise<unknown>>();
  private readonly scheduled = new Set<string>();
  private readonly failures = new Map<
    string,
    { delay: number; next: number; missingFile: boolean }
  >();
  private readonly partialSeq = new Map<string, number>();
  private readonly initialized = new Set<string>();
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(stateDir: string, store: Store, view: (id: string) => ProjectView) {
    this.files = new ProjectFiles(stateDir);
    this.store = store;
    this.view = view;
  }

  searchLocation(projectId: string) {
    if (this.jobs.has(projectId)) return { directory_status: 'syncing' };
    const partial = this.partialSeq.has(projectId) || this.failures.has(projectId);
    if (partial && this.partialSeq.get(projectId) !== this.store.lastProjectSeq(projectId))
      return { directory_status: 'unavailable' };
    const directory = this.files.searchDirectory(projectId);
    if (partial && directory) return { directory, directory_status: 'partial' };
    return directory ? { directory } : { directory_status: 'unavailable' };
  }
  private queue<T>(id: string, work: () => Promise<T>): Promise<T> {
    const last = this.jobs.get(id) ?? Promise.resolve();
    const job = last.then(work, work);
    this.jobs.set(id, job);
    const release = () => {
      if (this.jobs.get(id) === job) this.jobs.delete(id);
    };
    void job.then(release, release);
    return job;
  }
  start() {
    const refresh = () => {
      for (const p of this.store.projects()) this.schedule(p.id);
      const pending = this.store.db
        .prepare('SELECT name FROM daemon_values WHERE name GLOB ?')
        .all(cleanupPrefix + '*');
      for (const row of pending) {
        const id = String(row.name).slice(cleanupPrefix.length);
        if (!this.jobs.has(id) && (this.failures.get(id)?.next ?? 0) <= Date.now())
          void this.remove(id);
      }
    };
    refresh();
    this.timer = setInterval(refresh, 30_000);
    this.timer.unref();
  }
  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    await Promise.allSettled(this.jobs.values());
  }

  schedule(id: string) {
    if (this.stopped || this.scheduled.has(id)) return;
    const failure = this.failures.get(id);
    if (
      failure &&
      failure.next > Date.now() &&
      (!failure.missingFile || this.partialSeq.get(id) === this.store.lastProjectSeq(id))
    )
      return;
    this.scheduled.add(id);
    void this.queue(id, async () => {
      this.scheduled.delete(id);
      if (this.stopped || !this.store.project(id)) return;
      const view = this.view(id);
      this.partialSeq.delete(id);
      const seq = this.store.lastProjectSeq(id);
      const design = view.design ?? emptyProjectDesign();
      if (!this.initialized.has(id)) {
        await this.files.prune(id, design.files);
        this.initialized.add(id);
      }
      this.partialSeq.set(id, seq);
      if (!view.design || (await this.files.sync(id, view, design))) {
        this.partialSeq.delete(id);
        this.failures.delete(id);
      }
    }).catch((err: unknown) => this.backoff(id, 'sync', err));
  }

  private backoff(id: string, action: string, error: unknown) {
    const previous = this.failures.get(id);
    if (!previous)
      process.stderr.write(`Project file ${action} failed for ${id}: ${String(error)}\n`);
    const delay = Math.min(300_000, (previous?.delay ?? 15000) * 2);
    const missingFile = error instanceof RpcError && error.code === 'unavailable';
    this.failures.set(id, { delay, next: Date.now() + delay, missingFile });
  }

  share(
    params: ParamsOf<'projects.share'>,
    sessionId: string | null,
    publish: (file: ProjectFile) => void,
  ) {
    const { projectId: id, path, fileId, expectedVersion } = params;
    return this.queue(id, async () => {
      const view = this.view(id);
      const session = sessionId === null ? null : this.store.getSession(sessionId);
      if (sessionId !== null && (!session || !view.sessionIds.includes(sessionId)))
        throw new RpcError('Session outside project', 'invalid');
      const current = view.design?.files.findLast((f) => f.id === fileId);
      if ((fileId !== undefined && !current) || current?.version !== expectedVersion)
        throw new RpcError('Check the latest file version before sharing.', 'stale');
      const roots = session ? [session.cwd, ...session.workspaces] : null;
      if (path.split(/[\\/]/).includes('..'))
        throw new RpcError('Choose a file without parent directory segments.', 'invalid');
      try {
        const file = await this.files.snapshot(
          id,
          session ? resolve(session.cwd, path) : path,
          roots,
          {
            id: current?.id ?? randomUUID(),
            version: (current?.version ?? 0) + 1,
            at: Date.now(),
            sessionId,
            memberId: view.project.ownerId,
          },
        );
        if (this.stopped || (sessionId !== null && !this.view(id).sessionIds.includes(sessionId)))
          throw new RpcError('Project membership changed', 'invalid');
        publish(file);
        return file;
      } catch (error) {
        this.initialized.delete(id);
        this.schedule(id);
        throw error;
      }
    });
  }

  async read({
    projectId,
    fileId,
    version,
  }: ParamsOf<'projects.file'>): Promise<ResultOf<'projects.file'>> {
    const file = this.view(projectId).design?.files.find(
      (f) => f.id === fileId && f.version === version,
    );
    if (!file) throw new RpcError('Unknown file version', 'not_found');
    const bytes = await this.files.read(projectId, file);
    if (!this.store.project(projectId)) throw new RpcError('Project was deleted', 'not_found');
    const binary = bytes.includes(0) || !isUtf8(bytes);
    const limit = 512_000;
    if (!binary && bytes.length <= limit * 3) {
      const content = bytes.toString('utf8');
      if (content.length <= limit) return { content };
    }
    return this.queue(projectId, async () => {
      if (!this.store.project(projectId)) throw new RpcError('Project was deleted', 'not_found');
      const path = await this.files.restoreReference(projectId, file, bytes);
      if (!this.store.project(projectId)) throw new RpcError('Project was deleted', 'not_found');
      return { path, reason: binary ? ('binary' as const) : ('large' as const) };
    });
  }

  markRemoved(id: string) {
    this.store.setValue(cleanupPrefix + id, randomUUID());
  }

  remove(id: string) {
    return this.queue(id, async () => {
      this.initialized.delete(id);
      this.partialSeq.delete(id);
      const token = this.store.value(cleanupPrefix + id);
      if (!token || this.store.project(id)) return;
      try {
        await this.files.remove(id, token);
        this.store.setValue(cleanupPrefix + id, null);
        this.failures.delete(id);
      } catch (error) {
        this.backoff(id, 'cleanup', error);
      }
    });
  }
}
