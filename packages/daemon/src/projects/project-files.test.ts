import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';
import { emptyProjectDesign, type ProjectDecision, type ProjectView } from '@sessionhub/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { windowsLacks } from '../../../../test/platform.ts';
import { waitTimeout } from '../../../../test/timeouts.ts';
import { memoryStore } from '../../test/helpers.ts';
import { pinDirectory } from './project-directory.ts';
import { ProjectMirror } from './project-mirror.ts';
import { ProjectFiles } from './project-files.ts';

vi.mock(import('node:os'), async (original) => ({ ...(await original()) }));
vi.mock(import('node:fs'), async (original) => ({ ...(await original()) }));
vi.mock(import('node:fs/promises'), async (original) => ({ ...(await original()) }));

const author = { memberId: 'owner', sessionId: 'session', at: 1 };
const metadata = { ...author, id: 'sketch', version: 1 };
const view: ProjectView = {
  project: {
    id: 'p',
    name: 'Cache',
    summary: 'Ship the API',
    ownerId: 'owner',
    createdAt: 1,
    updatedAt: 2,
  },
  steps: [{ id: '12', title: 'Update the guide', state: 'doing', sessionId: 'session', links: [] }],
  sessionIds: ['session'],
  repositories: [],
  pending: [],
};

describe('ProjectFiles', () => {
  let state: string;
  let workspace: string;
  let source: string;
  let files: ProjectFiles;
  let current: string;

  beforeEach(() => {
    state = realpathSync(mkdtempSync(join(os.tmpdir(), 'sessionhub-snapshot-')));
    workspace = join(state, 'session');
    mkdirSync(workspace);
    source = join(workspace, 'draft.md');
    writeFileSync(source, 'abc');
    files = new ProjectFiles(state);
    current = files.directory('p');
  });

  afterEach(async () => {
    await files.remove('p');
    rmSync(state, { recursive: true, force: true });
  });

  const share = () => files.snapshot('p', source, [workspace], metadata);

  it.each(['state', 'parent'])(
    'refuses a redirected %s directory before creating or deleting project files',
    async (part) => {
      const parent = join(state, 'home');
      const dir = join(parent, 'data');
      mkdirSync(dir, { recursive: true });
      const local = new ProjectFiles(dir);
      const target = join(state, 'outside');
      const redirected = part === 'state' ? dir : parent;
      const other = part === 'state' ? target : join(target, 'data');
      mkdirSync(other, { recursive: true });
      renameSync(redirected, redirected + '-saved');
      symlinkSync(target, redirected, 'junction');

      await expect.soft(local.snapshot('p', source, [workspace], metadata)).rejects.toThrow();
      expect.soft(readdirSync(other)).toEqual([]);
      const project = join(other, 'project-files', 'p');
      mkdirSync(project, { recursive: true });
      const original = join(project, 'original');
      writeFileSync(original, 'private');
      await expect.soft(local.sync('p', view, emptyProjectDesign())).rejects.toThrow();
      expect.soft(readdirSync(project)).toEqual(['original']);
      await expect.soft(local.remove('p')).rejects.toThrow();
      await expect.soft(new ProjectFiles(dir).remove('p')).rejects.toThrow();
      expect(readFileSync(original, 'utf8')).toBe('private');
    },
  );

  it('withholds verified exports while the state directory is a link', async () => {
    const dir = join(state, 'data');
    mkdirSync(dir);
    const local = new ProjectFiles(dir);
    await local.sync('p', view, emptyProjectDesign());
    expect(local.searchDirectory('p')).toBe(local.directory('p'));
    const saved = join(state, 'saved');
    renameSync(dir, saved);
    try {
      symlinkSync(saved, dir, 'junction');
      expect(local.searchDirectory('p')).toBeUndefined();
    } finally {
      rmSync(dir, { force: true, recursive: true });
      renameSync(saved, dir);
      await local.remove('p');
    }
  });

  it('shares an empty file and releases the source for deletion', async () => {
    truncateSync(source, 0);
    const file = await share();
    unlinkSync(source);
    expect(await files.read('p', file)).toEqual(Buffer.alloc(0));
  });

  it('rejects a hard link to a file outside the workspace', async () => {
    const outside = join(state, 'outside');
    writeFileSync(outside, 'private');
    unlinkSync(source);
    linkSync(outside, source);
    await expect(share()).rejects.toMatchObject({ code: 'invalid' });
    expect(existsSync(join(state, 'project-files'))).toBe(false);
  });

  it('keeps verified versions and distinct shares after the session folder disappears', async () => {
    const first = await share();
    expect(first).toEqual({
      ...metadata,
      name: 'draft.md',
      size: 3,
      digest: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    });
    writeFileSync(source, 'later');
    const second = await files.snapshot('p', source, [workspace], { ...metadata, version: 2 });
    writeFileSync(source, Buffer.of(0, 255));
    const other = await files.snapshot('p', source, [workspace], { ...metadata, id: 'other' });
    rmSync(workspace, { recursive: true });
    const reopened = new ProjectFiles(state);
    expect(await reopened.read('p', first)).toEqual(Buffer.from('abc'));
    expect(await reopened.read('p', second)).toEqual(Buffer.from('later'));
    expect(await reopened.read('p', other)).toEqual(Buffer.of(0, 255));
  });

  it('refuses workspace escapes, directories, missing paths, and relative paths', async () => {
    const outside = join(state, 'session-2');
    writeFileSync(outside, 'private');
    for (const path of [outside, workspace, join(workspace, 'gone'), 'draft.md']) {
      await expect(files.snapshot('p', path, [workspace], metadata)).rejects.toMatchObject({
        code: 'invalid',
      });
    }
    await expect(files.snapshot('p', source, [], metadata)).rejects.toThrow();
    await expect(files.snapshot('p', outside, null, metadata)).rejects.toMatchObject({
      code: 'invalid',
    });
    const picked = await files.snapshot('p', outside, null, { ...metadata, sessionId: null });
    expect(await files.read('p', picked)).toEqual(Buffer.from('private'));
  });

  it('rejects links at any level, including links inside the workspace', async () => {
    const folder = join(workspace, 'sub');
    mkdirSync(folder);
    writeFileSync(join(folder, 'draft.md'), 'inside');
    symlinkSync(folder, join(workspace, 'link'), 'junction');
    await expect(
      files.snapshot('p', join(workspace, 'link', 'draft.md'), [workspace], metadata),
    ).rejects.toMatchObject({ code: 'invalid' });
    symlinkSync(folder, join(workspace, 'folder'), 'junction');
    await expect(
      files.snapshot('p', join(workspace, 'folder'), null, { ...metadata, sessionId: null }),
    ).rejects.toThrow();
  });

  it('never shares bytes from a temporary replacement of the source directory', async () => {
    const promises = await import('node:fs/promises');
    const { lstat } = promises;
    const saved = join(state, 'original');
    const other = join(state, 'other');
    mkdirSync(other);
    writeFileSync(join(other, 'draft.md'), 'xyz');
    let attempts = 0;
    function restore() {
      if (!existsSync(saved)) return;
      rmSync(workspace, { recursive: true, force: true });
      renameSync(saved, workspace);
    }
    try {
      if (process.platform === 'linux') vi.spyOn(os, 'platform').mockReturnValue('darwin');
      vi.spyOn(promises, 'lstat').mockImplementation((async (path, options) => {
        if (path !== source) return lstat(path, options);
        if (attempts++) restore();
        const info = await lstat(path, options);
        if (attempts === 1) {
          renameSync(workspace, saved);
          symlinkSync(other, workspace, 'junction');
        }
        return info;
      }) as typeof lstat);
      const file = await share().catch((error: unknown) => {
        expect(error).toMatchObject({ code: 'invalid' });
        return null;
      });
      expect(attempts).toBeGreaterThan(0);
      if (file) expect(await files.read('p', file)).toEqual(Buffer.from('abc'));
      else expect(existsSync(join(state, 'project-files'))).toBe(false);
    } finally {
      vi.restoreAllMocks();
      restore();
    }
  });

  it('refuses a same-size file when its open handle differs from the checked source', async () => {
    const promises = await import('node:fs/promises');
    const { lstat } = promises;
    const other = join(workspace, 'other.md');
    writeFileSync(other, 'xyz');
    const spy = vi
      .spyOn(promises, 'lstat')
      .mockImplementation(((path, options) =>
        lstat(String(path).endsWith('draft.md') ? other : path, options)) as typeof lstat);
    try {
      await expect(share()).rejects.toMatchObject({ code: 'invalid' });
      expect(existsSync(join(state, 'project-files'))).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it.skipIf(windowsLacks('file modes'))('rejects file links and special files', async () => {
    const alias = join(workspace, 'alias');
    symlinkSync(source, alias);
    for (const path of [alias, '/dev/null']) {
      await expect(
        files.snapshot('p', path, null, { ...metadata, sessionId: null }),
      ).rejects.toMatchObject({ code: 'invalid' });
    }
  });

  it('rejects traversal in project and snapshot identities', async () => {
    await expect(files.remove('../session')).rejects.toThrow();
    await expect(
      files.snapshot('p', source, [workspace], { ...metadata, id: '../sketch' }),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(readFileSync(source, 'utf8')).toBe('abc');
  });

  it('limits each snapshot to 16 MiB', async () => {
    truncateSync(source, 16 * 1024 * 1024 + 1);
    await expect(share()).rejects.toThrow(/16 MiB/);
    truncateSync(source, 16 * 1024 * 1024);
    expect((await share()).size).toBe(16 * 1024 * 1024);
  });

  it('keeps the original and the other project when deleting all project copies', async () => {
    const one = await share();
    const other = await files.snapshot('q', source, [workspace], metadata);
    await files.sync('p', view, { ...emptyProjectDesign(), files: [one] });
    await files.remove('p');
    expect(existsSync(current)).toBe(false);
    await expect(files.read('p', one)).rejects.toMatchObject({ code: 'unavailable' });
    expect(await files.read('q', other)).toEqual(Buffer.from('abc'));
    expect(readFileSync(source, 'utf8')).toBe('abc');
  });

  it('prunes abandoned writes while retaining earlier published versions', async () => {
    const published = await share();
    const abandoned = await files.snapshot('p', source, [workspace], { ...metadata, version: 2 });
    await files.prune('p', [published]);
    expect(await files.read('p', published)).toEqual(Buffer.from('abc'));
    await expect(files.read('p', abandoned)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('rejects a snapshot if the opened file differs from the one inspected, even with identical bytes', async () => {
    const file = await share();
    writeFileSync(source, 'two');
    const healthy = await files.snapshot('p', source, [workspace], { ...metadata, version: 2 });
    const design = { ...emptyProjectDesign(), files: [file, healthy] };
    await files.sync('p', view, design);
    writeFileSync(source, 'abc');
    const promises = await import('node:fs/promises');
    const { lstat } = promises;
    const spy = vi
      .spyOn(promises, 'lstat')
      .mockImplementation(((path, options) =>
        lstat(String(path).endsWith(file.digest) ? source : path, options)) as typeof lstat);
    try {
      await expect(files.read('p', file)).rejects.toMatchObject({ code: 'unavailable' });
      await expect(files.sync('p', view, design)).rejects.toMatchObject({ code: 'unavailable' });
      expect(files.searchDirectory('p')).toBe(current);
      expect(readdirSync(join(current, 'references'))).toEqual(['sketch-v2']);
      expect((await files.read('p', healthy)).toString()).toBe('two');
    } finally {
      spy.mockRestore();
    }
    expect(await files.sync('p', view, design)).toBe(true);
    expect(readFileSync(join(current, 'references', 'sketch-v1'), 'utf8')).toBe('abc');
  });

  it('does not trust an altered snapshot even when its size still matches', async () => {
    const file = await share();
    unlinkSync(source);
    const copies = readdirSync(state, { recursive: true, withFileTypes: true }).filter((entry) =>
      entry.isFile(),
    );
    expect(copies).toHaveLength(1);
    const saved = join(copies[0]!.parentPath, copies[0]!.name);
    chmodSync(saved, 0o600);
    writeFileSync(saved, 'xyz');
    await expect(files.read('p', file)).rejects.toMatchObject({ code: 'unavailable' });
    await expect(
      files.sync('p', view, { ...emptyProjectDesign(), files: [file] }),
    ).rejects.toMatchObject({ code: 'unavailable' });
    expect(existsSync(join(current, 'references', 'sketch-v1'))).toBe(false);
  });

  it('exports searchable revisions and accepted choices without drafts or source paths', async () => {
    const design = emptyProjectDesign();
    design.files = [await share()];
    design.links = [
      {
        stepId: '12',
        reason: 'Generate the reference',
        links: {
          sectionIds: ['api'],
          decisionIds: ['017'],
          files: [{ fileId: 'sketch', version: 1 }],
        },
      },
    ];
    design.sections = [
      {
        ...author,
        id: 'api',
        title: 'Cache API',
        body: 'Default to Manual',
        notes: 'Example',
        global: false,
        revision: 5,
        reason: 'Safety',
        decisionId: '017',
        history: [],
      },
    ];
    const snapshot = { sections: [], steps: [], summary: '', phases: [], links: [] };
    const accepted: ProjectDecision = {
      ...author,
      id: '017',
      kind: 'decision',
      status: 'accepted',
      revision: 2,
      before: snapshot,
      after: { ...snapshot, sections: design.sections },
      affected: [],
      history: [],
      comments: [],
      proposal: {
        title: 'Change default',
        global: true,
        reason: 'Prevent restarts',
        alternatives: '',
        consequences: '',
        sections: [],
        plan: [],
        links: [],
      },
    };
    design.phases = [
      { id: 'future', title: 'Future work', stepIds: [], links: design.links[0]!.links },
    ];
    design.decisions = [accepted, { ...accepted, id: '018', status: 'pending' }];
    await files.sync('p', view, design);
    const read = (file: string) => readFileSync(join(current, file), 'utf8');
    expect(read('plan.md')).toMatch(/12.*Update the guide/);
    expect(read('plan.md')).toMatch(/## Future work \(future\)\s+- Design api/);
    expect(read('plan.md')).toContain('api');
    expect(read('plan.md')).toContain('017');
    expect(read('plan.md')).toContain('sketch-v1');
    expect(read('design.md')).toMatch(/api.*5[\s\S]*Default to Manual/);
    expect(read('design.md')).toContain('Cache API (project-wide)');
    expect(read('decisions.md')).toMatch(/017.*2[\s\S]*Prevent restarts/);
    expect(read('decisions.md')).not.toContain('018');
    expect(read('index.json')).not.toContain(workspace);
    expect(JSON.parse(read('index.json')).files).toMatchObject([
      { id: 'sketch', version: 1, name: 'draft.md', path: 'references/sketch-v1' },
    ]);
    expect(read('references/sketch-v1')).toBe('abc');
  });

  it('distinguishes confirmed independence from missing dependencies in the plan', async () => {
    const step = { state: 'next' as const, sessionId: null, links: [] };
    const plan: ProjectView = {
      ...view,
      steps: [
        { ...step, id: 'a', title: 'Parser', dependenciesDeclared: true, repository: '/src/api' },
        { ...step, id: 'b', title: 'Docs' },
      ],
    };
    await files.sync('p', plan, emptyProjectDesign());
    const text = readFileSync(join(current, 'plan.md'), 'utf8');
    expect(text).toMatch(/Parser[^]*No prerequisites[^]*\/src\/api/);
    expect(text).toMatch(/Docs[^]*Dependencies not declared/);
  });

  it('exports what a step waits for and the steps that go together', async () => {
    const step = { state: 'next' as const, sessionId: null, links: [] };
    const plan: ProjectView = {
      ...view,
      steps: [
        { ...step, id: 'parser', title: 'Parser', state: 'done' },
        { ...step, id: 'command', title: 'Command' },
        {
          ...step,
          id: 'docs',
          title: 'Docs',
          dependenciesDeclared: true,
          waits: [
            { on: 'parser', reason: 'Names the formats', by: null },
            { on: 'command', reason: 'Shows the flags', by: null },
          ],
        },
      ],
      recommended: [{ stepIds: ['command', 'docs'], reason: 'One change', by: null }],
    };
    await files.sync('p', plan, emptyProjectDesign());
    const text = readFileSync(join(current, 'plan.md'), 'utf8');
    expect(text).toContain('Dependencies declared');
    expect(text).toContain('Waits for parser Parser (done): Names the formats');
    expect(text).toContain('Waits for command Command (open): Shows the flags');
    expect(text).toContain('- command, docs: One change');
  });

  it('repairs missing and altered exports without importing them into trusted reads', async () => {
    const file = await share();
    const design = { ...emptyProjectDesign(), files: [file] };
    await files.sync('p', view, design);
    const copy = join(current, 'references', 'sketch-v1');
    chmodSync(copy, 0o600);
    writeFileSync(copy, 'bad');
    chmodSync(current, 0o700);
    unlinkSync(join(current, 'design.md'));
    expect(await files.read('p', file)).toEqual(Buffer.from('abc'));
    await new ProjectFiles(state).sync('p', view, design);
    expect(readFileSync(copy, 'utf8')).toBe('abc');
    expect(existsSync(join(current, 'design.md'))).toBe(true);
    if (!windowsLacks('file modes')) {
      expect(statSync(copy).mode & 0o222).toBe(0);
      expect(statSync(current).mode & 0o277).toBe(0);
      expect(statSync(join(current, 'references')).mode & 0o277).toBe(0);
    }
    await files.prune('p', []);
    await expect(files.sync('p', view, design)).rejects.toMatchObject({ code: 'unavailable' });
    await expect(files.read('p', file)).rejects.toMatchObject({ code: 'unavailable' });
    expect(existsSync(copy)).toBe(false);
    const project = join(state, 'project-files', 'p');
    const saved = readdirSync(project)
      .filter((name) => name.startsWith('recovered-'))
      .map((name) => join(project, name, 'sketch-v1'));
    expect(saved).toHaveLength(1);
    expect(readFileSync(saved[0]!, 'utf8')).toBe('abc');
    expect(JSON.parse(readFileSync(join(current, 'index.json'), 'utf8')).files).toEqual([]);
  });

  it('sets unexpected entries aside without following links and resumes local search', async () => {
    const design = { ...emptyProjectDesign(), files: [await share()] };
    await files.sync('p', view, design);
    const refs = join(current, 'references');
    chmodSync(current, 0o700);
    chmodSync(refs, 0o700);
    writeFileSync(join(refs, 'unlisted.md'), 'An unsaved draft');
    writeFileSync(join(current, 'other.md'), 'Scratch');
    expect(files.searchDirectory('p')).toBeUndefined();
    symlinkSync(workspace, join(refs, 'alias'), 'junction');
    const reopened = new ProjectFiles(state);
    await reopened.sync('p', view, design);
    expect(readdirSync(refs)).toEqual(['sketch-v1']);
    expect(existsSync(join(current, 'other.md'))).toBe(false);
    expect(reopened.searchDirectory('p')).toBe(current);
    expect(readFileSync(source, 'utf8')).toBe('abc');
    const project = join(state, 'project-files', 'p');
    const saved = readdirSync(project)
      .filter((name) => name.startsWith('recovered-'))
      .map((name) => join(project, name, 'unlisted.md'))
      .find(existsSync);
    expect(readFileSync(saved!, 'utf8')).toBe('An unsaved draft');
  });

  it('reports a partial directory until every repair batch has run', async () => {
    const store = memoryStore();
    const design = emptyProjectDesign();
    const project = { ...view, sessionIds: [], steps: [], design };
    const mirror = new ProjectMirror(state, store, () => project);
    try {
      for (let version = 1; version <= 40; version++)
        design.files.push(await files.snapshot('p', source, [workspace], { ...metadata, version }));
      store.saveProjectState(project, () => 1);
      const repairBatch = () => {
        mirror.schedule('p');
        return vi.waitUntil(
          () => {
            const location = mirror.searchLocation('p');
            return location.directory_status === 'syncing' ? undefined : location;
          },
          { timeout: waitTimeout },
        );
      };
      expect(await repairBatch()).toEqual({ directory: current, directory_status: 'partial' });
      expect(await repairBatch()).toEqual({ directory: current });
    } finally {
      await mirror.stop();
      store.db.close();
    }
  });

  it('makes the latest share searchable while rotating through old files', async () => {
    const design = emptyProjectDesign();
    for (let version = 1; version <= 40; version++) {
      design.files.push(await files.snapshot('p', source, [workspace], { ...metadata, version }));
    }
    await files.sync('p', view, design);
    const refs = join(current, 'references');
    expect(readFileSync(join(refs, 'sketch-v40'), 'utf8')).toBe('abc');
    expect(readdirSync(refs).length).toBeLessThan(40);
    const indexed = () =>
      JSON.parse(readFileSync(join(current, 'index.json'), 'utf8'))
        .files.map((item: { path: string }) => item.path)
        .sort();
    expect(indexed()).toEqual(
      readdirSync(refs)
        .map((name) => 'references/' + name)
        .sort(),
    );
    await files.sync('p', view, design);
    expect(readdirSync(refs)).toHaveLength(40);
    expect(indexed()).toHaveLength(40);
    chmodSync(current, 0o700);
    chmodSync(refs, 0o700);
    rmSync(refs, { recursive: true, force: true });
    await files.sync('p', view, design);
    expect(indexed()).toEqual(
      readdirSync(refs)
        .map((name) => 'references/' + name)
        .sort(),
    );
    await files.sync('p', view, design);
    expect(indexed()).toHaveLength(40);
  });

  it('drops an edited copy from search and the index until its batch is verified again', async () => {
    const design = emptyProjectDesign();
    for (let version = 1; version <= 63; version++)
      design.files.push(await files.snapshot('p', source, [workspace], { ...metadata, version }));
    await files.sync('p', view, design);
    await files.sync('p', view, design);
    const copy = join(current, 'references', 'sketch-v44');
    chmodSync(copy, 0o600);
    writeFileSync(copy, 'bad');
    chmodSync(copy, 0o400);
    expect(files.searchDirectory('p')).toBeUndefined();
    expect(await files.sync('p', view, design)).toBe(false);
    expect(readFileSync(join(current, 'index.json'), 'utf8')).not.toContain('sketch-v44');
    expect(await files.sync('p', view, design)).toBe(true);
    expect(readFileSync(copy, 'utf8')).toBe('abc');
    expect(files.searchDirectory('p')).toBe(current);
  });

  it.each(['design.md', 'plan.md', 'decisions.md', 'index.json'])(
    'withholds search after editing %s until repair',
    async (name) => {
      const design = emptyProjectDesign();
      await files.sync('p', view, design);
      const path = join(current, name);
      const original = readFileSync(path);
      expect(files.searchDirectory('p')).toBe(current);
      chmodSync(path, 0o600);
      writeFileSync(path, Buffer.alloc(original.length, 65));
      chmodSync(path, 0o400);
      expect(files.searchDirectory('p')).toBeUndefined();
      await files.sync('p', view, design);
      expect(files.searchDirectory('p')).toBe(current);
      expect(readFileSync(path)).toEqual(original);
    },
  );

  it.skipIf(windowsLacks('file modes'))(
    'regenerates a read-only export when an ACL denies reads',
    async () => {
      const design = emptyProjectDesign();
      await files.sync('p', view, design);
      const path = join(current, 'plan.md');
      const original = statSync(path, { bigint: true }).ino;
      const dir = pinDirectory(current, statSync(current, { bigint: true }));
      try {
        if (dir.kind !== 'posix') throw new Error('Expected a POSIX directory');
        if (process.platform === 'linux') vi.spyOn(os, 'platform').mockReturnValue('darwin');
        const { source } = dir.api;
        vi.spyOn(dir.api, 'source').mockImplementation((fd, name) => {
          if (name === 'plan.md' && statSync(path, { bigint: true }).ino === original)
            throw Object.assign(new Error('Read denied'), { code: 'EACCES' });
          return source(fd, name);
        });
        expect(await files.sync('p', view, design)).toBe(true);
        expect(statSync(path, { bigint: true }).ino).not.toBe(original);
        expect(statSync(path).mode & 0o222).toBe(0);
        expect(readFileSync(path, 'utf8')).toContain('Ship the API');
        expect(files.searchDirectory('p')).toBe(current);
      } finally {
        vi.restoreAllMocks();
        dir.close();
      }
    },
  );

  it('withholds search when the opened export has a different identity despite identical bytes', async () => {
    const design = emptyProjectDesign();
    await files.sync('p', view, design);
    const other = join(state, 'other.md');
    writeFileSync(other, readFileSync(join(current, 'plan.md')), { mode: 0o400 });
    const promises = await import('node:fs/promises');
    const { lstat } = promises;
    const spy = vi
      .spyOn(promises, 'lstat')
      .mockImplementation(((path, options) =>
        lstat(String(path).endsWith('plan.md') ? other : path, options)) as typeof lstat);
    try {
      await expect(files.sync('p', view, design)).rejects.toThrow(/changed/);
      expect(files.searchDirectory('p')).toBeUndefined();
    } finally {
      spy.mockRestore();
      chmodSync(other, 0o600);
    }
    expect(await files.sync('p', view, design)).toBe(true);
    expect(files.searchDirectory('p')).toBe(current);
  });

  it.each(['design.md', 'sketch-v1'])(
    'does not trust %s swapped during verification',
    async (name) => {
      const design = emptyProjectDesign();
      design.files.push(await share());
      await files.sync('p', view, design);
      files = new ProjectFiles(state);
      const promises = await import('node:fs/promises');
      const { lstat } = promises;
      let inspections = 0;
      const spy = vi.spyOn(promises, 'lstat').mockImplementation(((path, options) => {
        if (
          typeof path === 'string' &&
          path.endsWith(name) &&
          options?.bigint &&
          ++inspections === 2
        ) {
          chmodSync(path, 0o600);
          writeFileSync(path, Buffer.alloc(statSync(path).size, 65));
          chmodSync(path, 0o400);
        }
        return lstat(path, options);
      }) as typeof lstat);
      try {
        await expect(files.sync('p', view, design)).rejects.toThrow(/changed/);
        expect(inspections).toBe(2);
        expect(files.searchDirectory('p')).toBeUndefined();
        expect(await files.sync('p', view, design)).toBe(true);
        expect(files.searchDirectory('p')).toBe(current);
      } finally {
        spy.mockRestore();
      }
    },
  );

  it('keeps a failed repair outstanding when the next batch skips that file', async () => {
    const design = emptyProjectDesign();
    for (let version = 1; version <= 63; version++) {
      design.files.push(await files.snapshot('p', source, [workspace], { ...metadata, version }));
    }
    await files.prune('p', design.files.slice(1));
    await expect(files.sync('p', view, design)).rejects.toMatchObject({ code: 'unavailable' });
    expect(await files.sync('p', view, design)).toBe(false);
    await share();
    expect(await files.sync('p', view, design)).toBe(true);
  });

  it.each(['plan.md', 'index.json', 'sketch-v1'])(
    'preserves a directory blocking %s and restores search from trusted content',
    async (name) => {
      const design = { ...emptyProjectDesign(), files: [await share()] };
      await files.sync('p', view, design);
      const parent = name === 'sketch-v1' ? join(current, 'references') : current;
      const path = join(parent, name);
      const original = readFileSync(path);
      chmodSync(parent, 0o700);
      chmodSync(path, 0o600);
      unlinkSync(path);
      mkdirSync(path);
      writeFileSync(join(path, 'draft.md'), 'Keep this draft');
      expect(files.searchDirectory('p')).toBeUndefined();

      expect(await files.sync('p', view, design)).toBe(true);
      expect(files.searchDirectory('p')).toBe(current);
      expect(readFileSync(path)).toEqual(original);
      expect(statSync(path).mode & 0o222).toBe(0);
      const project = join(state, 'project-files', 'p');
      const saved = readdirSync(project).filter((entry) => entry.startsWith('recovered-'));
      expect(saved).toHaveLength(1);
      expect(readFileSync(join(project, saved[0]!, name, 'draft.md'), 'utf8')).toBe(
        'Keep this draft',
      );
    },
  );

  it('restores a requested reference blocked by a directory before the next repair pass', async () => {
    const file = await share();
    const path = join(current, 'references', 'sketch-v1');
    mkdirSync(path, { recursive: true });
    expect(await files.restoreReference('p', file, await files.read('p', file))).toBe(path);
    expect(readFileSync(path, 'utf8')).toBe('abc');
  });

  it('leaves no staging files after a failed export and recovers on retry', async () => {
    const design = emptyProjectDesign();
    await files.sync('p', view, design);
    const plan = join(current, 'plan.md');
    chmodSync(current, 0o700);
    unlinkSync(plan);
    const promises = await import('node:fs/promises');
    const { lstat } = promises;
    const spy = vi
      .spyOn(promises, 'lstat')
      .mockImplementation(((path, options) =>
        lstat(String(path).endsWith('.tmp') ? source : path, options)) as typeof lstat);
    try {
      await expect(files.sync('p', view, design)).rejects.toThrow('Could not verify');
    } finally {
      spy.mockRestore();
    }
    expect(
      readdirSync(state, { recursive: true }).some((name) => String(name).endsWith('.tmp')),
    ).toBe(false);
    await files.sync('p', view, design);
    expect(readFileSync(plan, 'utf8')).toContain('Ship the API');
  });

  it.skipIf(windowsLacks('file modes'))(
    'repairs a link in place without touching its target',
    async () => {
      const design = { ...emptyProjectDesign(), files: [await share()] };
      await files.sync('p', view, design);
      const copy = join(current, 'references', 'sketch-v1');
      writeFileSync(source, 'private');
      chmodSync(join(current, 'references'), 0o700);
      unlinkSync(copy);
      symlinkSync(source, copy);
      expect(files.searchDirectory('p')).toBeUndefined();
      await files.sync('p', view, design);
      expect(files.searchDirectory('p')).toBe(current);
      expect(readFileSync(source, 'utf8')).toBe('private');
      expect(readFileSync(copy, 'utf8')).toBe('abc');
    },
  );

  it('replaces read-only exports on Windows and leaves the replacement read-only', async () => {
    const fs = await import('node:fs');
    const { renameSync: rename, fchmodSync, closeSync } = fs;
    const handles = new Set<number>();
    try {
      if (process.platform !== 'win32') {
        vi.spyOn(os, 'platform').mockReturnValue('win32');
        vi.spyOn(fs, 'fchmodSync').mockImplementation((fd, mode) => {
          fchmodSync(fd, mode);
          handles.add(fd);
        });
        vi.spyOn(fs, 'closeSync').mockImplementation((fd) => {
          closeSync(fd);
          handles.delete(fd);
        });
        vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
          if (existsSync(to) && (handles.size || !(statSync(to).mode & 0o222)))
            throw Object.assign(new Error('Open or read-only target'), { code: 'EPERM' });
          rename(from, to);
        });
      }
      const design = emptyProjectDesign();
      await files.sync('p', view, design);
      const updated = { ...view, project: { ...view.project, summary: 'Updated' } };
      await files.sync('p', updated, design);
      const path = join(current, 'plan.md');
      expect(readFileSync(path, 'utf8')).toContain('Updated');
      expect(statSync(path).mode & 0o222).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('restores read-only mode if the Windows check before rename fails', async () => {
    const fs = await import('node:fs');
    const { lstatSync } = fs;
    const design = emptyProjectDesign();
    const path = join(current, 'plan.md');
    try {
      vi.spyOn(os, 'platform').mockReturnValue('win32');
      await files.sync('p', view, design);
      const previous = readFileSync(path, 'utf8');
      vi.spyOn(fs, 'lstatSync').mockImplementation(((name, options) => {
        if (name === path && statSync(path).mode & 0o222) throw new Error('Inspection unavailable');
        return lstatSync(name, options);
      }) as typeof lstatSync);
      const updated = { ...view, project: { ...view.project, summary: 'Updated' } };
      await expect(files.sync('p', updated, design)).rejects.toThrow('Inspection unavailable');
      expect(readFileSync(path, 'utf8')).toBe(previous);
      expect(statSync(path).mode & 0o222).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('keeps the previous export read-only when Windows refuses a replacement', async () => {
    const fs = await import('node:fs');
    const design = emptyProjectDesign();
    const path = join(current, 'plan.md');
    let writer: number | undefined;
    try {
      vi.spyOn(os, 'platform').mockReturnValue('win32');
      await files.sync('p', view, design);
      const previous = readFileSync(path, 'utf8');
      vi.spyOn(fs, 'renameSync').mockImplementation(() => {
        writer = fs.openSync(path, 'r+');
        throw Object.assign(new Error('Target busy'), { code: 'EPERM' });
      });
      const updated = { ...view, project: { ...view.project, summary: 'Updated' } };
      await expect(files.sync('p', updated, design)).rejects.toThrow('Target busy');
      expect(readFileSync(path, 'utf8')).toBe(previous);
      expect(statSync(path).mode & 0o222).toBe(0);
    } finally {
      if (writer !== undefined) fs.closeSync(writer);
      vi.restoreAllMocks();
    }
  });

  it('leaves a different file untouched if Windows blocks replacement after the destination changes', async () => {
    const fs = await import('node:fs');
    const design = emptyProjectDesign();
    const path = join(current, 'plan.md');
    const moved = join(state, 'moved.md');
    try {
      vi.spyOn(os, 'platform').mockReturnValue('win32');
      await files.sync('p', view, design);
      const { renameSync } = fs;
      vi.spyOn(fs, 'renameSync').mockImplementation(() => {
        renameSync(path, moved);
        writeFileSync(path, 'different file');
        throw new Error('Target busy');
      });
      const updated = { ...view, project: { ...view.project, summary: 'Updated' } };
      await expect(files.sync('p', updated, design)).rejects.toThrow(AggregateError);
      expect(readFileSync(path, 'utf8')).toBe('different file');
      expect(statSync(path).mode & 0o222).not.toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it.each(['blobs', 'project'])(
    'keeps snapshot bytes and temporary files out of a redirected %s directory',
    async (folder) => {
      const fs = await import('node:fs');
      const { lstatSync } = fs;
      const project = join(state, 'project-files', 'p');
      const staging = join(project, 'blobs');
      const redirected = folder === 'blobs' ? staging : project;
      const original = redirected + '-original';
      const outside = join(state, 'outside');
      const store = (dir: string) => (folder === 'blobs' ? dir : join(dir, 'blobs'));
      mkdirSync(store(outside), { recursive: true });
      const promises = await import('node:fs/promises');
      const { lstat } = promises;
      let writing = false;
      let attempted = false;
      try {
        if (process.platform === 'linux') vi.spyOn(os, 'platform').mockReturnValue('darwin');
        vi.spyOn(promises, 'lstat').mockImplementation(((path, options) => {
          if (String(path).startsWith(join(staging, 'sketch-v1-'))) writing = true;
          return lstat(path, options);
        }) as typeof lstat);
        vi.spyOn(fs, 'lstatSync').mockImplementation(((path, options) => {
          const info = lstatSync(path, options);
          if (path === staging && writing && !attempted) {
            attempted = true;
            renameSync(redirected, original);
            symlinkSync(outside, redirected, 'junction');
          }
          return info;
        }) as typeof lstatSync);
        await expect(share()).rejects.toThrow();
        expect(attempted).toBe(true);
        expect(existsSync(original)).toBe(process.platform !== 'win32');
        if (process.platform !== 'win32') expect(realpathSync(redirected)).toBe(outside);
        expect(readdirSync(store(outside))).toEqual([]);
        expect(readdirSync(existsSync(original) ? store(original) : staging)).toEqual([]);
      } finally {
        vi.restoreAllMocks();
      }
    },
  );

  it('refuses a directory swapped while the export is being prepared without Linux descriptors', async () => {
    const outside = join(workspace, 'plan.md');
    writeFileSync(outside, 'private');
    const swapped = {
      ...view,
      project: {
        ...view.project,
        get name() {
          renameSync(current, current + '-old');
          symlinkSync(workspace, current, 'junction');
          return 'Changed';
        },
      },
    };
    try {
      if (process.platform === 'linux') vi.spyOn(os, 'platform').mockReturnValue('darwin');
      await expect(files.sync('p', swapped, emptyProjectDesign())).rejects.toThrow();
      expect(readFileSync(outside, 'utf8')).toBe('private');
    } finally {
      vi.restoreAllMocks();
      chmodSync(workspace, 0o700);
    }
  });

  it('never writes or deletes through a substituted directory', async () => {
    const file = await share();
    await files.sync('p', view, emptyProjectDesign());
    const references = join(current, 'references');
    chmodSync(current, 0o700);
    rmSync(references, { recursive: true, force: true });
    symlinkSync(workspace, references, 'junction');
    const outside = join(workspace, 'sketch-v1');
    writeFileSync(outside, 'private');
    await expect(
      files.sync('p', view, { ...emptyProjectDesign(), files: [file] }),
    ).rejects.toThrow();
    await files.remove('p');
    expect(readFileSync(outside, 'utf8')).toBe('private');
  });
});
