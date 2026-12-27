import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { leadsToOtherShare } from '@sessionhub/daemon/folders';
import { windowsLacks } from '../../../../test/platform.ts';
import {
  browserAddress,
  openInEditor,
  openInPlace,
  openPath,
  openTarget,
  projectReference,
} from './open-path.ts';

vi.mock('@sessionhub/daemon/folders', { spy: true });

const openAction = (path: string) => openTarget(path)?.action ?? 'missing';

const dir = mkdtempSync(join(tmpdir(), 'sessionhub-open-'));

function file(name: string, mode = 0o644, content: string | Buffer = 'content'): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
}

function folder(name: string): string {
  const path = join(dir, name);
  mkdirSync(path);
  return path;
}

describe('openAction', () => {
  it('opens text, source code and extensionless project documents in the editor', () => {
    for (const name of [
      'report.MD',
      'notes.markdown',
      'README',
      'LICENSE',
      'Makefile',
      'data.json',
      'setup.sh',
      'tool.py',
      'app.tsx',
      'page.html',
      'feed.xml',
    ])
      expect(openAction(file(name))).toBe('edit');
  });

  it('opens documents, images, media and a plain folder with the desktop', () => {
    for (const name of ['Notes.PDF', 'chart.png', 'clip.mp4'])
      expect(openAction(file(name))).toBe('open');
    expect(openAction(folder('results'))).toBe('open');
  });

  it.skipIf(windowsLacks('file modes'))(
    'reveals a file with an execute bit, even with a plain extension',
    () => {
      expect(openAction(file('build', 0o755))).toBe('reveal');
      expect(openAction(file('notes.txt', 0o755))).toBe('reveal');
    },
  );

  it('reveals each file type that it does not know as plain', () => {
    for (const name of [
      'start.desktop',
      'run.command',
      'link.fileloc',
      'page.webloc',
      'site.inetloc',
      'setup.exe',
      'setup.msi',
      'run.bat',
      'app.lnk',
      'app.flatpakref',
      'app.deb',
      'image.svg',
      'book.epub',
    ])
      expect(openAction(file(name))).toBe('reveal');
  });

  it('reveals a viewer file whose content starts with <, after a BOM and white space', () => {
    expect(openAction(file('page.pdf', 0o644, '<!DOCTYPE html><script></script>'))).toBe('reveal');
    expect(openAction(file('bom.pdf', 0o644, '\uFEFF\n  <html></html>'))).toBe('reveal');
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(' <html>', 'utf16le')]);
    expect(openAction(file('wide.pdf', 0o644, utf16))).toBe('reveal');
    const big = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('\0<\0h\0', 'latin1')]);
    expect(openAction(file('big.pdf', 0o644, big))).toBe('reveal');
    expect(openAction(file('empty.pdf', 0o644, ''))).toBe('open');
    expect(openAction(file('math.pdf', 0o644, '1 < 2'))).toBe('open');
  });

  it('reveals a folder with an extension, such as an app bundle', () => {
    expect(openAction(folder('Widgets.app'))).toBe('reveal');
    expect(openAction(folder('Widgets.prefPane'))).toBe('reveal');
  });

  it('reveals only a regular project reference and refuses a substituted link', () => {
    const saved = file('sketch-v1');
    const link = join(dir, 'sketch-v2');
    symlinkSync(file('external.md'), link);
    expect(projectReference({ path: saved, reason: 'binary' })).toBe(saved);
    expect(() => projectReference({ path: link, reason: 'large' })).toThrow(/unavailable/);
    expect(() => projectReference({ content: 'plain text' })).toThrow(/unavailable/);
  });

  it('judges a symlink by the path that it names', () => {
    const link = join(dir, 'calc-link');
    symlinkSync(folder('Calc.app'), link);
    expect(openAction(link)).toBe('reveal');
    const docLink = join(dir, 'doc-link.app');
    const doc = file('plain.md');
    symlinkSync(doc, docLink);
    expect(openTarget(docLink)).toEqual({ action: 'edit', path: realpathSync(doc) });
  });

  it('reports a path that does not exist', () => {
    expect(openAction(join(dir, 'gone.txt'))).toBe('missing');
  });
});

describe('browserAddress', () => {
  it('gives a file URL for an HTML file, with each special character escaped', () => {
    const address = browserAddress(file('my report #1.HTML'))!;
    expect(address).toMatch(/^file:\/\/\/.*my%20report%20%231\.HTML$/);
  });

  it('refuses other files, folders, missing files and an HTML name that links elsewhere', () => {
    const link = join(dir, 'link.html');
    symlinkSync(file('run.sh.txt'), link);
    for (const path of [file('notes-2.md'), folder('site.html'), join(dir, 'gone.html'), link])
      expect(browserAddress(path)).toBeNull();
  });
});

describe('openPath', () => {
  const openers = () => ({ editor: vi.fn(), folder: vi.fn(), viewer: vi.fn(), refused: vi.fn() });

  /** A name of the same file that Windows reads as a path on a share. */
  const onShare = (path: string) =>
    process.platform === 'win32'
      ? path.replace(/^(\w):/, (_, drive: string) => `\\\\localhost\\${drive}$`)
      : `/${path}`;

  it('gives a path on an unrelated share to no opener, and tells the owner why', async () => {
    for (const local of [file('refused.png'), file('refused.md'), file('refused.exe'), dir]) {
      const { refused, ...open } = openers();
      const path = onShare(local);
      await openPath(path, async () => [dir], { ...open, refused }, 'win32');
      for (const opener of Object.values(open)) expect(opener).not.toHaveBeenCalled();
      expect(refused).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(path));
    }
  });

  it('opens a file on a share that holds a trusted folder', async () => {
    const open = openers();
    const path = onShare(file('trusted.png'));
    await openPath(path, async () => [onShare(dir)], open, 'win32');
    expect(open.viewer).toHaveBeenCalledExactlyOnceWith(realpathSync(path));
    expect(open.refused).not.toHaveBeenCalled();
  });

  it('refuses the path when the daemon answers with an error', async () => {
    const { refused, ...open } = openers();
    const fail = () => Promise.reject(new Error('not connected'));
    await openPath(file('unknown.png'), fail, { ...open, refused }, 'win32');
    for (const opener of Object.values(open)) expect(opener).not.toHaveBeenCalled();
    expect(refused).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('not connected'));
  });

  it('gives the editor a check that follows its own waits', async () => {
    const open = openers();
    const notes = file('swapped.md');
    open.editor.mockImplementation(async (_path: string, check: () => void) => {
      expect(check).not.toThrow();
      vi.mocked(leadsToOtherShare).mockReturnValueOnce(true);
      check();
    });
    await expect(openPath(notes, async () => [dir], open, 'win32')).rejects.toThrow(
      'on a network share',
    );
    expect(vi.mocked(leadsToOtherShare).mock.lastCall).toEqual([
      realpathSync(notes),
      [dir],
      'win32',
    ]);
  });

  it('checks the path as it is after the daemon answered', async () => {
    vi.mocked(leadsToOtherShare).mockClear();
    const open = openers();
    const path = join(dir, 'later.png');
    const trusted = async () => {
      expect(leadsToOtherShare).not.toHaveBeenCalled();
      file('later.png');
      return [dir];
    };
    await openPath(path, trusted, open, 'win32');
    expect(leadsToOtherShare).toHaveBeenCalledOnce();
    expect(open.viewer).toHaveBeenCalledExactlyOnceWith(realpathSync(path));
  });

  it.runIf(process.platform === 'win32')(
    'refuses a folder that became a link to another share during the question',
    async () => {
      const { refused, ...open } = openers();
      const swapped = join(dir, 'swapped');
      const trusted = async () => {
        symlinkSync('\\\\other.invalid\\team', swapped, 'dir');
        return [dir];
      };
      await openPath(join(swapped, 'chart.png'), trusted, { ...open, refused });
      for (const opener of Object.values(open)) expect(opener).not.toHaveBeenCalled();
      expect(refused).toHaveBeenCalledOnce();
    },
  );

  it.runIf(process.platform === 'win32')(
    'refuses a file whose folder became a link to another share before the editor started',
    async () => {
      const open = openers();
      const docs = folder('docs');
      writeFileSync(join(docs, 'plan.md'), 'plan');
      open.editor.mockImplementation((_path: string, check: () => void) => {
        renameSync(docs, join(dir, 'docs-moved'));
        symlinkSync('\\\\other.invalid\\team', docs, 'dir');
        check();
      });
      await expect(openPath(join(docs, 'plan.md'), async () => [dir], open)).rejects.toThrow(
        'on a network share',
      );
    },
  );

  it.each(['linux', 'darwin'] as const)('opens without a question on %s', async (platform) => {
    const open = openers();
    const trusted = vi.fn(async () => []);
    const picture = file('plain.png');
    const notes = file('plain.md');
    const program = file('plain.exe');
    for (const path of [picture, notes, program, join(dir, 'gone.png'), 'plain.png'])
      await openPath(path, trusted, open, platform);
    expect(open.viewer.mock.calls).toEqual([[realpathSync(picture)]]);
    expect(open.editor.mock.calls).toEqual([[realpathSync(notes), expect.any(Function)]]);
    expect(open.folder.mock.calls).toEqual([[realpathSync(program)]]);
    expect(open.refused).not.toHaveBeenCalled();
    expect(trusted).not.toHaveBeenCalled();
  });
});

describe('openInPlace', () => {
  const openers = () => ({ folder: vi.fn(), editor: vi.fn(), browser: vi.fn(), viewer: vi.fn() });

  it('opens the file only in the place that the owner chose', async () => {
    const page = file('place.html');
    for (const place of ['folder', 'editor', 'browser'] as const) {
      const open = openers();
      await openInPlace(place, page, open);
      expect(open[place]).toHaveBeenCalledExactlyOnceWith(
        place === 'browser' ? browserAddress(page) : page,
      );
      for (const [other, opener] of Object.entries(open))
        if (other !== place) expect(opener).not.toHaveBeenCalled();
    }
  });

  it('gives the folder and the editor a path in the form of the system', async () => {
    const notes = file('form.md');
    const open = openers();
    await openInPlace('folder', `${dir}/form.md`, open);
    await openInPlace('editor', `${dir}/form.md`, open);
    expect(open.folder).toHaveBeenCalledWith(notes);
    expect(open.editor).toHaveBeenCalledWith(notes);
  });

  it('opens a picture in the desktop viewer, and shows one that can run in its folder', async () => {
    const open = openers();
    const chart = file('chart.png');
    await openInPlace('viewer', chart, open);
    expect(open.viewer).toHaveBeenCalledExactlyOnceWith(realpathSync(chart));
    const page = file('page.png', 0o644, '<script>');
    await openInPlace('viewer', page, open);
    expect(open.folder).toHaveBeenCalledExactlyOnceWith(realpathSync(page));
    expect(open.viewer).toHaveBeenCalledOnce();
  });

  it('rejects when the file does not open', async () => {
    const open = openers();
    open.editor.mockRejectedValue(new Error('the editor command is empty'));
    const notes = file('place.md');
    await expect(openInPlace('editor', notes, open)).rejects.toThrow('the editor command is empty');
    await expect(openInPlace('browser', notes, open)).rejects.toThrow('is not an HTML file');
    await expect(openInPlace('folder', 'place.md', open)).rejects.toThrow('not absolute');
    for (const place of ['folder', 'editor', 'browser', 'viewer'] as const)
      await expect(openInPlace(place, join(dir, 'gone.png'), open)).rejects.toThrow('not exist');
    expect(open.browser).not.toHaveBeenCalled();
    expect(open.folder).not.toHaveBeenCalled();
  });
});

it('does not start the editor when the check after the wait refuses the path', async () => {
  let ready = false;
  const pathReady = Promise.resolve().then(() => void (ready = true));
  const check = () => {
    expect(ready).toBe(true);
    throw new Error('refused');
  };
  // This editor does not exist, so a start fails with another reason.
  await expect(
    openInEditor('no-such-editor {file}', file('checked.md'), pathReady, 1, check),
  ).rejects.toThrow('refused');
});

it.skipIf(process.platform === 'win32')(
  'waits for the login PATH when the daemon already has the editor setting',
  async () => {
    const path = file('early click.md');
    file('test-editor', 0o755, '#!/bin/sh\nprintf "%s" "$1" > opened\n');
    vi.stubEnv('PATH', folder('initial-bin'));
    try {
      const pathReady = Promise.resolve().then(() => {
        vi.stubEnv('PATH', dir);
      });
      await openInEditor('test-editor {file}', path, pathReady);
      await vi.waitFor(() => expect(readFileSync(join(dir, 'opened'), 'utf8')).toBe(path));
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
