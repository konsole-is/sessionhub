import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { windowsLacks } from '../../../../test/platform.ts';
import { changedDocuments, documentsChangedInGit } from './shared-documents.ts';

const document = (id: string, name: string, content: string) => ({
  id,
  name,
  version: 1,
  size: Buffer.byteLength(content),
  digest: createHash('sha256').update(content).digest('hex'),
});

describe('changedDocuments', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'shared-documents-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string, content: string) => {
    writeFileSync(join(dir, name), content);
    return join(dir, name);
  };

  it('gives a changed file with every document of its name', async () => {
    const path = file('design.md', 'New');
    const documents = [
      document('1', 'design.md', 'Old'),
      document('2', 'notes.md', 'Notes'),
      document('3', 'design.md', 'Other'),
    ];
    expect(await changedDocuments([path], documents)).toEqual([
      { path, documents: [documents[0], documents[2]] },
    ]);
  });

  it('gives a file that only adds text to the shared content', async () => {
    const path = file('design.md', 'Old and more');
    const documents = [document('1', 'design.md', 'Old')];
    expect(await changedDocuments([path], documents)).toEqual([{ path, documents }]);
  });

  it('leaves out content that one document of that name holds', async () => {
    const path = file('design.md', 'Old');
    const documents = [document('1', 'design.md', 'Old'), document('2', 'design.md', 'Other')];
    expect(await changedDocuments([path], documents)).toEqual([]);
  });

  it('leaves out other names and files that are gone', async () => {
    const paths = [file('notes.md', 'New'), join(dir, 'design.md')];
    expect(await changedDocuments(paths, [document('1', 'design.md', 'Old')])).toEqual([]);
  });

  it.skipIf(windowsLacks('FIFOs'))(
    'does not wait for a FIFO, and does not follow a symlink',
    async () => {
      const fifo = join(dir, 'design.md');
      execFileSync('mkfifo', [fifo]);
      const link = join(dir, 'plan.md');
      symlinkSync(file('elsewhere', 'New'), link);
      const documents = [document('1', 'design.md', 'Old'), document('2', 'plan.md', 'Old')];
      expect(await changedDocuments([fifo, link], documents)).toEqual([]);
    },
  );
});

describe('documentsChangedInGit', () => {
  const documents = [
    document('1', 'design.md', 'Old\r\nText\r\n'),
    document('2', 'notes.md', 'Notes'),
    document('3', 'design.md', 'Other'),
  ];
  const changed = (content: string | null, ...names: string[]) =>
    documentsChangedInGit(
      [{ names }],
      async () => (content === null ? null : Buffer.from(content)),
      documents,
    );

  it('gives every document that has a name of a changed file', async () => {
    expect(await changed('New', 'docs/design.md', 'docs/architecture.md')).toEqual([
      documents[0],
      documents[2],
    ]);
    expect(await changed('New', 'docs/other.md')).toEqual([]);
  });

  it('leaves out content that one document of that name holds', async () => {
    expect(await changed('Other', 'design.md')).toEqual([]);
    expect(await changed('Other', 'design.md', 'notes.md')).toEqual([documents[1]]);
  });

  it('takes the line endings of git and of a Windows checkout as the same', async () => {
    expect(await changed('Old\nText\n', 'design.md')).toEqual([]);
  });

  it('compares the bytes of a binary file', async () => {
    const image = document('4', 'image.png', '\0Old\r\n');
    const read = async () => Buffer.from('\0Old\n');
    expect(await documentsChangedInGit([{ names: ['image.png'] }], read, [image])).toEqual([image]);
  });

  it('counts a file that git cannot give as changed', async () => {
    expect(await changed(null, 'notes.md')).toEqual([documents[1]]);
  });
});
