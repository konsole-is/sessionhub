import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { speechModelIds, type SpeechModelId } from '@sessionhub/protocol';
import type { SpeechModelInfo } from '../../shared/bridge.ts';
import { modelDir, modelFiles, type ModelFile } from './models.ts';

/** The files of each model. Tests give a small catalog. */
export type Catalog = (model: SpeechModelId) => ModelFile[];

export interface EnsureModelOptions {
  userData: string;
  model: SpeechModelId;
  fetch?: typeof fetch;
  /** Bytes received so far, of the total of all files of the model. */
  onProgress?: (received: number, total: number) => void;
  /** Stops the download. It does nothing when this call joined a download that runs. */
  signal?: AbortSignal;
  files?: Catalog;
}

interface Download {
  promise: Promise<string>;
  listeners: Set<(received: number, total: number) => void>;
}

const downloads = new Map<string, Download>();

const sum = (files: ModelFile[]) => files.reduce((total, file) => total + file.bytes, 0);

/** Whether the folder dir holds every file of the model, each with its exact size. */
export function isModelComplete(
  dir: string,
  model: SpeechModelId,
  files: Catalog = modelFiles,
): boolean {
  return files(model).every((file) => {
    try {
      return statSync(join(dir, file.name)).size === file.bytes;
    } catch {
      return false;
    }
  });
}

/**
 * Makes sure that the model is on disk and returns its folder. When it is not, the call downloads
 * every file and checks its size and SHA-256 sum. A failed download leaves no new folder behind,
 * and the folder of the model appears only when every file is right. Calls for the same model at
 * the same time share one download, and each gets its progress.
 */
export function ensureModel(options: EnsureModelOptions): Promise<string> {
  const { userData, model, onProgress, files = modelFiles } = options;
  const dir = modelDir(userData, model);
  if (isModelComplete(dir, model, files)) return Promise.resolve(dir);
  const key = `${userData}\0${model}`;
  let download = downloads.get(key);
  if (!download) {
    const listeners = new Set<(received: number, total: number) => void>();
    const report = (received: number, total: number) => {
      for (const listener of listeners) listener(received, total);
    };
    const promise = downloadModel(options, dir, files(model), report).finally(() =>
      downloads.delete(key),
    );
    download = { promise, listeners };
    downloads.set(key, download);
  }
  if (onProgress) download.listeners.add(onProgress);
  return download.promise;
}

async function downloadModel(
  options: EnsureModelOptions,
  dir: string,
  files: ModelFile[],
  report: (received: number, total: number) => void,
): Promise<string> {
  const { userData, model, signal, fetch: get = fetch } = options;
  const parent = join(userData, 'speech-models');
  await mkdir(parent, { recursive: true });
  // The leading dot keeps a partial folder apart from the folders of the models.
  const partial = await mkdtemp(join(parent, `.partial-${model}-`));
  try {
    const total = sum(files);
    let received = 0;
    report(received, total);
    for (const file of files) {
      signal?.throwIfAborted();
      const response = await get(file.url, { signal });
      if (!response.ok || !response.body)
        throw new Error(`The download of ${file.name} failed with HTTP status ${response.status}.`);
      const hash = createHash('sha256');
      let size = 0;
      const handle = await open(join(partial, file.name), 'w');
      try {
        for await (const piece of response.body) {
          size += piece.byteLength;
          if (size > file.bytes) break;
          hash.update(piece);
          await handle.write(piece);
          received += piece.byteLength;
          report(received, total);
        }
      } finally {
        await handle.close();
      }
      signal?.throwIfAborted();
      if (size !== file.bytes || hash.digest('hex') !== file.sha256)
        throw new Error(`The file ${file.name} of the model did not match its checksum.`);
    }
    await rm(dir, { recursive: true, force: true });
    await rename(partial, dir);
    return dir;
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    throw error;
  }
}

/** The models whose folder is complete, with their bytes on disk. */
export async function listModels(
  userData: string,
  files: Catalog = modelFiles,
): Promise<SpeechModelInfo[]> {
  return speechModelIds
    .filter((id) => isModelComplete(modelDir(userData, id), id, files))
    .map((id) => ({ id, bytes: sum(files(id)) }));
}

/** Removes the folder of the model. A model that is not on disk is no error. */
export async function deleteModel(userData: string, model: SpeechModelId): Promise<void> {
  await rm(modelDir(userData, model), { recursive: true, force: true });
}
