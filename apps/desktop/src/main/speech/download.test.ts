// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { SpeechModelId } from '@sessionhub/protocol';
import { deleteModel, ensureModel, isModelComplete, listModels } from './download.ts';
import { modelDir, type ModelFile } from './models.ts';

const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');

function file(name: string, content: string): ModelFile {
  return {
    name,
    url: `https://example.test/${name}`,
    sha256: sha256(content),
    bytes: Buffer.byteLength(content),
  };
}

const contents: Record<string, string> = {
  'a.onnx': 'the first model file',
  'tokens.txt': 'a b c',
  'vad.onnx': 'voice',
};
const catalog = Object.entries(contents).map(([name, content]) => file(name, content));
const files = (model: SpeechModelId) => (model === 'moonshine-base' ? catalog : catalog.slice(1));

/** A fetch that serves the bodies, by URL, in pieces of four bytes. */
function fakeFetch(bodies: Record<string, string> = contents) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const name = String(input).split('/').at(-1) ?? '';
    const body = bodies[name];
    if (body === undefined) return new Response('missing', { status: 404 });
    const bytes = new TextEncoder().encode(body);
    let at = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (init?.signal?.aborted) {
          controller.error(init.signal.reason);
          return;
        }
        if (at >= bytes.length) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.slice(at, at + 4));
        at += 4;
      },
    });
    return new Response(stream);
  });
}

const userData = () => mkdtemp(join(tmpdir(), 'speech-'));
const speechModels = (root: string) => readdir(join(root, 'speech-models'));

describe('ensureModel', () => {
  it('downloads every file into the model folder and returns that folder', async () => {
    const root = await userData();
    const dir = await ensureModel({
      userData: root,
      model: 'moonshine-base',
      fetch: fakeFetch(),
      files,
    });
    expect(dir).toBe(modelDir(root, 'moonshine-base'));
    for (const [name, content] of Object.entries(contents))
      expect(await readFile(join(dir, name), 'utf8')).toBe(content);
    expect(isModelComplete(dir, 'moonshine-base', files)).toBe(true);
    expect(await speechModels(root)).toEqual(['moonshine-base']);
  });

  it('makes no request when the model is already complete', async () => {
    const root = await userData();
    await ensureModel({ userData: root, model: 'moonshine-base', fetch: fakeFetch(), files });
    const fetch = fakeFetch();
    await ensureModel({ userData: root, model: 'moonshine-base', fetch, files });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects a file with a wrong checksum and leaves no model folder', async () => {
    const root = await userData();
    const fetch = fakeFetch({ ...contents, 'tokens.txt': 'a b d' });
    await expect(
      ensureModel({ userData: root, model: 'moonshine-base', fetch, files }),
    ).rejects.toThrow('The file tokens.txt of the model did not match its checksum.');
    expect(await speechModels(root)).toEqual([]);
  });

  it('rejects a file of the wrong size and leaves no model folder', async () => {
    const root = await userData();
    const fetch = fakeFetch({ ...contents, 'vad.onnx': 'voice and more' });
    await expect(
      ensureModel({ userData: root, model: 'moonshine-base', fetch, files }),
    ).rejects.toThrow('The file vad.onnx of the model did not match its checksum.');
    expect(await speechModels(root)).toEqual([]);
  });

  it('rejects an HTTP error and leaves no model folder', async () => {
    const root = await userData();
    const { 'a.onnx': _, ...rest } = contents;
    await expect(
      ensureModel({ userData: root, model: 'moonshine-base', fetch: fakeFetch(rest), files }),
    ).rejects.toThrow('The download of a.onnx failed with HTTP status 404.');
    expect(await speechModels(root)).toEqual([]);
  });

  it('stops on an abort in the middle of a file and leaves no partial folder', async () => {
    const root = await userData();
    const controller = new AbortController();
    const onProgress = vi.fn((received: number) => {
      if (received >= 8) controller.abort(new Error('stopped'));
    });
    await expect(
      ensureModel({
        userData: root,
        model: 'moonshine-base',
        fetch: fakeFetch(),
        files,
        onProgress,
        signal: controller.signal,
      }),
    ).rejects.toThrow('stopped');
    expect(await speechModels(root)).toEqual([]);
  });

  it('keeps an older complete model when a new download of it fails', async () => {
    const root = await userData();
    const dir = await ensureModel({
      userData: root,
      model: 'moonshine-base',
      fetch: fakeFetch(),
      files,
    });
    await writeFile(join(dir, 'a.onnx'), 'short');
    await expect(
      ensureModel({ userData: root, model: 'moonshine-base', fetch: fakeFetch({}), files }),
    ).rejects.toThrow();
    expect(await readFile(join(dir, 'a.onnx'), 'utf8')).toBe('short');
  });

  it('replaces an incomplete model folder', async () => {
    const root = await userData();
    const dir = modelDir(root, 'moonshine-base');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'a.onnx'), 'short');
    await ensureModel({ userData: root, model: 'moonshine-base', fetch: fakeFetch(), files });
    expect(isModelComplete(dir, 'moonshine-base', files)).toBe(true);
  });

  it('reports progress that ends with all bytes received', async () => {
    const root = await userData();
    const onProgress = vi.fn();
    await ensureModel({
      userData: root,
      model: 'moonshine-base',
      fetch: fakeFetch(),
      files,
      onProgress,
    });
    const total = catalog.reduce((sum, entry) => sum + entry.bytes, 0);
    expect(onProgress).toHaveBeenLastCalledWith(total, total);
    for (const [received] of onProgress.mock.calls) expect(received).toBeLessThanOrEqual(total);
  });

  it('shares one download between two calls at once', async () => {
    const root = await userData();
    const fetch = fakeFetch();
    const second = vi.fn();
    const [a, b] = await Promise.all([
      ensureModel({ userData: root, model: 'moonshine-base', fetch, files }),
      ensureModel({ userData: root, model: 'moonshine-base', fetch, files, onProgress: second }),
    ]);
    expect(a).toBe(b);
    expect(fetch).toHaveBeenCalledTimes(catalog.length);
    expect(second).toHaveBeenCalled();
  });

  it('downloads again after a failed download', async () => {
    const root = await userData();
    await expect(
      ensureModel({ userData: root, model: 'moonshine-base', fetch: fakeFetch({}), files }),
    ).rejects.toThrow();
    const dir = await ensureModel({
      userData: root,
      model: 'moonshine-base',
      fetch: fakeFetch(),
      files,
    });
    expect(isModelComplete(dir, 'moonshine-base', files)).toBe(true);
  });
});

describe('isModelComplete', () => {
  it('is false for a missing folder', async () => {
    expect(isModelComplete(join(await userData(), 'none'), 'moonshine-base', files)).toBe(false);
  });

  it('is false when a file has another size', async () => {
    const root = await userData();
    const dir = await ensureModel({
      userData: root,
      model: 'moonshine-base',
      fetch: fakeFetch(),
      files,
    });
    await writeFile(join(dir, 'tokens.txt'), 'a b');
    expect(isModelComplete(dir, 'moonshine-base', files)).toBe(false);
  });
});

describe('listModels and deleteModel', () => {
  it('lists only complete models, with their bytes on disk', async () => {
    const root = await userData();
    await ensureModel({ userData: root, model: 'parakeet-tdt-0.6b', fetch: fakeFetch(), files });
    await mkdir(modelDir(root, 'moonshine-base'), { recursive: true });
    const bytes = files('parakeet-tdt-0.6b').reduce((sum, entry) => sum + entry.bytes, 0);
    expect(await listModels(root, files)).toEqual([{ id: 'parakeet-tdt-0.6b', bytes }]);
  });

  it('lists nothing before the first download', async () => {
    expect(await listModels(await userData(), files)).toEqual([]);
  });

  it('removes the folder of a model', async () => {
    const root = await userData();
    await ensureModel({ userData: root, model: 'moonshine-base', fetch: fakeFetch(), files });
    await deleteModel(root, 'moonshine-base');
    expect(await speechModels(root)).toEqual([]);
    expect(await listModels(root, files)).toEqual([]);
  });

  it('accepts the deletion of a model that is not on disk', async () => {
    await expect(deleteModel(await userData(), 'moonshine-base')).resolves.toBeUndefined();
  });
});
