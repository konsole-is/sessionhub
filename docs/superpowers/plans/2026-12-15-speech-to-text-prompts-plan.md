# Speech to text prompts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner holds Alt+Space (or clicks a microphone button), speaks, and the words land in the agent terminal without Enter, transcribed on the CPU by sherpa-onnx.

**Architecture:** The renderer records 16 kHz audio and sends it through the preload bridge to an Electron utility process that runs the silero VAD and an offline sherpa-onnx model, decoding the open piece again for live text. The main process owns the speech process, the model download and the microphone permission. The renderer owns the key, the button, the overlay and the typing into the terminal.

**Tech Stack:** Electron 45 (`utilityProcess`, `MessageChannelMain`), `sherpa-onnx-node` 2.0.4, React 19, Web Audio (`AudioWorklet`), zod, vitest.

**Spec:** `docs/superpowers/specs/2026-12-15-speech-to-text-prompts-design.md`

**Issues:** epic #64. PR 1 #66 (shared types), PR 2 #67 (engine), PR 3 #68 (UI).

## Global Constraints

- No network request except the model download, and only to the pinned URLs in `models.ts`.
- Dictated text never carries a newline, a tab or any control character (C0, DEL, C1) into the terminal, and never Enter.
- The permission handlers allow `media` only when every requested media type is `audio` and the requesting URL passes `isAppPage`. Every other permission stays refused.
- No agent-specific code. Text goes through `terminals.write`.
- No test records real audio, loads sherpa-onnx or downloads a model. The engine is tested through fakes of the `Recognizer` and `Segmenter` interfaces.
- `sherpa-onnx-node` goes in `apps/desktop/package.json` `dependencies` (kept outside the bundle, like node-pty), pinned to `2.0.4`.
- Default shortcut `pushToTalk`: `Alt+Space` on every platform.
- VAD cut: 20 seconds. Partial decode: at most one at a time, at least 1000 ms after the last one started, and at least 8000 new samples (0.5 s at 16 kHz).
- Comments, docs and UI copy follow the repository style: plain English, short sentences, no contractions.

## Review Focus

- The window loses focus while Alt+Space is held: listening must stop (keyup never arrives). Test in Task 10.
- The owner switches session during listening: the text goes to the session where listening started. Test in Task 12.
- The first use triggers a 290 MB download and the owner lets go of the key during it: the download goes on, no recording starts, and no text is sent. Test in Task 12.
- The speech process crashes in the middle of a run: the page gets an `engine` error, the run ends, the next start spawns a fresh process. Test in Task 6.
- A download is interrupted or a file has a wrong checksum: no model folder that looks complete is left behind. Test in Task 4.

## Contracts

| Name                    | Producer (issue) | Consumer (issue)         | Shape                                                                                                                                | Realization             |
| ----------------------- | ---------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- |
| `speech-bridge`         | #67              | #68                      | `Bridge['speech']` and `SpeechEvent` in `apps/desktop/src/shared/bridge.ts`, below                                                   | pre-merge stub PR (#66) |
| `speech-config`         | #66              | #67, #68                 | `config.speech.model: SpeechModelId`, `SpeechModelId = 'moonshine-base' \| 'parakeet-tdt-0.6b'` exported from `@sessionhub/protocol` | pre-merge stub PR (#66) |
| `push-to-talk-shortcut` | #66              | #68                      | `ShortcutId` includes `'pushToTalk'`, default `'Alt+Space'`                                                                          | pre-merge stub PR (#66) |
| `speech-models-dir`     | #67              | #68 (Settings text only) | `<app.getPath('userData')>/speech-models/<SpeechModelId>/`                                                                           | data-only               |

The `speech-bridge` shape, exactly:

```ts
export type SpeechErrorReason = 'download' | 'engine';

/** What the speech engine tells the page that started a run. */
export type SpeechEvent =
  | { type: 'downloading'; model: SpeechModelId; received: number; total: number }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'error'; reason: SpeechErrorReason; message: string };

export interface SpeechModelInfo {
  id: SpeechModelId;
  /** Bytes on disk. */
  bytes: number;
}

// member of Bridge
speech: {
  /**
   * Opens a run with the model, downloading and loading it first when needed. Resolves when the
   * engine takes audio. Rejects when the run was cancelled before that, or with the reason of an
   * error event.
   */
  start(model: SpeechModelId): Promise<void>;
  /** 16 kHz mono samples of the open run. Ignored when no run is open. */
  pushAudio(samples: Float32Array): void;
  /** Ends the open run. The engine decodes the rest and sends one `final` event. */
  stop(): Promise<void>;
  /** Drops the open run, or the start that waits, without a `final` event. */
  cancel(): Promise<void>;
  onEvent(listener: (event: SpeechEvent) => void): () => void;
  listModels(): Promise<SpeechModelInfo[]>;
  deleteModel(model: SpeechModelId): Promise<void>;
  /** On macOS, asks the system for microphone access. Resolves true on other platforms. */
  requestMicrophone(): Promise<boolean>;
};
```

## Conventions

- Layout: main-process speech code in `apps/desktop/src/main/speech/`. The utility process entry and its pure logic in `apps/desktop/src/speech/`. Renderer code in `apps/desktop/src/renderer/features/speech/`. Tests sit next to the file as `*.test.ts(x)`, as elsewhere in the app.
- Vocabulary: a "run" is one listening, from start to final text. A "piece" is a VAD segment. "Partial" and "final" name the two kinds of text. Never "utterance", "chunk" for a piece, or "session" for a run (a session is a sessionhub session).
- IPC channel names: `sessionhub:speech-<verb>`, added to `channels` in `bridge.ts`.
- Pure logic gets injected dependencies (`Recognizer`, `Segmenter`, `clock`, `fetch`) so tests need no Electron and no sherpa-onnx.
- Errors to the page carry a reason and an owner-facing message. Messages are written in the renderer's `errors.ts`, except a download error's detail, which comes from main.
- Commit subjects use the repository's form, for example `feat(desktop): ... (#67)`.

## PR breakdown

- PR 1 (#66, branch `feat/speech-to-text-prompts--shared-types`, into `feat/speech-to-text-prompts`): Tasks 1 and 2. Merges first.
- PR 2 (#67, branch `feat/speech-to-text-prompts--engine`, into `feat/speech-to-text-prompts`): Tasks 3 to 8. Parallel with PR 3.
- PR 3 (#68, branch `feat/speech-to-text-prompts--ui`, into `feat/speech-to-text-prompts`): Tasks 9 to 14. Parallel with PR 2. It tests against a fake `Bridge['speech']`.
- Integration PR: `feat/speech-to-text-prompts` into `main`, with `Closes #64`, after PR 2 and PR 3 merge.
- Manual check before the integration PR merges: the Verification list of the spec, on the packaged `.deb`.

---

### Task 1: Speech setting and push-to-talk shortcut (PR 1)

**Files:**

- Modify: `packages/protocol/src/config.ts`, `packages/protocol/src/index.ts` (export `SpeechModelId`, `speechModelIds`)
- Modify: `apps/desktop/src/renderer/keys/shortcuts-map.ts`, `apps/desktop/src/renderer/features/settings/ShortcutsSection.tsx`
- Test: `packages/protocol/src/config.test.ts`, `apps/desktop/src/renderer/shortcuts.test.ts`

**Interfaces:**

- Produces: `export const speechModelIds = ['moonshine-base', 'parakeet-tdt-0.6b'] as const; export type SpeechModelId = (typeof speechModelIds)[number];` and `configSchema` key `speech: z.object({ model: z.enum(speechModelIds).default('moonshine-base') }).default({ model: 'moonshine-base' })`. `ActionId` gains `'pushToTalk'`, default `'Alt+Space'`, label `'Push to talk (hold)'`.

- [ ] **Step 1: Write the failing tests**

```ts
it('gives a configuration without speech the Moonshine model', () => {
  expect(configSchema.parse({}).speech).toEqual({ model: 'moonshine-base' });
});
it('refuses a speech model that it does not know', () => {
  expect(configSchema.safeParse({ speech: { model: 'whisper' } }).success).toBe(false);
});
// shortcuts.test.ts
it('holds Alt+Space for push to talk on every platform', () => {
  expect(defaultShortcuts('linux').pushToTalk).toBe('Alt+Space');
  expect(defaultShortcuts('mac').pushToTalk).toBe('Alt+Space');
});
```

- [ ] **Step 2: Run `pnpm exec vitest run packages/protocol/src/config.test.ts apps/desktop/src/renderer/shortcuts.test.ts`.** Expected: the three new tests fail.
- [ ] **Step 3: Add the schema key, the exports, the action, its default and its label.**
- [ ] **Step 4: Run the same command, then `make typecheck`.** Expected: pass. Fix any `Record<ShortcutId, …>` that now lacks `pushToTalk`.
- [ ] **Step 5: Commit** `feat(protocol): add the speech model setting and the push-to-talk shortcut (#66)`.

### Task 2: The speech bridge contract with a preload stub (PR 1)

**Files:**

- Modify: `apps/desktop/src/shared/bridge.ts`, `apps/desktop/src/preload/index.ts`
- Test: none beyond the type check. The stub has no behavior worth a test.

**Interfaces:**

- Produces: the `speech-bridge` contract above, verbatim, and `channels` entries `speechStart: 'sessionhub:speech-start'`, `speechStop`, `speechCancel`, `speechEvent`, `speechListModels`, `speechDeleteModel`, `speechRequestMicrophone`, `speechPort: 'sessionhub:speech-port'`.

- [ ] **Step 1: Add the types and channels to `bridge.ts`.**
- [ ] **Step 2: In the preload, add `speech` whose async functions reject with `new Error('Speech to text is not available yet.')`, `pushAudio` does nothing, and `onEvent` returns a no-op.**
- [ ] **Step 3: Run `make typecheck` and `make test`.** Expected: pass.
- [ ] **Step 4: Commit** `feat(desktop): add the speech bridge contract (#66)`. Open PR 1, review, merge.

### Task 3: Model catalog (PR 2)

**Files:**

- Create: `apps/desktop/src/main/speech/models.ts`
- Test: `apps/desktop/src/main/speech/models.test.ts`

**Interfaces:**

- Produces:
  - `interface ModelFile { name: string; url: string; sha256: string; bytes: number }`
  - `const VAD_FILE: ModelFile`
  - `function modelFiles(model: SpeechModelId): ModelFile[]` (includes `VAD_FILE`)
  - `function modelDir(userData: string, model: SpeechModelId): string` = `join(userData, 'speech-models', model)`
  - `function recognizerConfig(dir: string, model: SpeechModelId): object` (the sherpa-onnx `OfflineRecognizerConfig`, `numThreads: 2`, `featConfig: { sampleRate: 16000, featureDim: 80 }`)

Pinned files. Hugging Face URLs use `https://huggingface.co/csukuangfj/<repo>/resolve/<revision>/<name>`.

| Model             | Repo and revision                                                                         | File                        | Bytes     | SHA-256                                                            |
| ----------------- | ----------------------------------------------------------------------------------------- | --------------------------- | --------- | ------------------------------------------------------------------ |
| moonshine-base    | `sherpa-onnx-moonshine-base-en-int8` @ `052b0798ad1bf046a140fdd4efcd9426530fa3f5`         | `preprocess.onnx`           | 14077290  | `ffa630d395c5ccf76f5d4954be5b882df76aaf6491519ec01fd82ea7a3819fb2` |
|                   |                                                                                           | `encode.int8.onnx`          | 50311494  | `7e38770f776f2e5583a53b052936005df2ba5c833d7e09c2a5fd796b94bf73e2` |
|                   |                                                                                           | `uncached_decode.int8.onnx` | 122120451 | `c01f4b35093bcac20d352d23a75a539e772964579f9d024a90e5e6f09cae9987` |
|                   |                                                                                           | `cached_decode.int8.onnx`   | 99983837  | `2db74e51cedf64a8b1be3c8192e0bb5e4923af0e90bd9e87f8e8771873f8ea03` |
|                   |                                                                                           | `tokens.txt`                | 436688    | `1165c2aeb9f72f457a83be2d459a09054f27490acd9b41bd43794dfd25e296ea` |
| parakeet-tdt-0.6b | `sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8` @ `84b478d541cdbf0c296a7ab5f1e20a6f8f998114` | `encoder.int8.onnx`         | 652282309 | `92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b` |
|                   |                                                                                           | `decoder.int8.onnx`         | 7257753   | `4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41` |
|                   |                                                                                           | `joiner.int8.onnx`          | 1739080   | `77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428` |
|                   |                                                                                           | `tokens.txt`                | 9384      | `ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d` |
| VAD               | `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx`      | `silero_vad.onnx`           | 643854    | `9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6` |

Recognizer config: Moonshine uses `modelConfig.moonshine = { preprocessor, encoder, uncachedDecoder, cachedDecoder }`. Parakeet uses `modelConfig.transducer = { encoder, decoder, joiner }` with `modelConfig.modelType = 'nemo_transducer'`. Both set `modelConfig.tokens`.

- [ ] **Step 1: Write the tests:** every URL starts with `https://huggingface.co/csukuangfj/` or is the VAD URL; every `sha256` is 64 hex characters; `modelFiles` of each model ends with `VAD_FILE`; `recognizerConfig(dir, 'moonshine-base').modelConfig.moonshine.encoder === join(dir, 'encode.int8.onnx')`; `recognizerConfig(dir, 'parakeet-tdt-0.6b').modelConfig.modelType === 'nemo_transducer'`.
- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Write `models.ts` from the table.**
- [ ] **Step 4: Run them.** Expected: pass.
- [ ] **Step 5: Commit** `feat(desktop): pin the speech model files (#67)`.

### Task 4: Model download, listing and deletion (PR 2)

**Files:**

- Create: `apps/desktop/src/main/speech/download.ts`
- Test: `apps/desktop/src/main/speech/download.test.ts`

**Interfaces:**

- Consumes: Task 3.
- Produces:
  - `async function ensureModel(options: { userData: string; model: SpeechModelId; fetch?: typeof fetch; onProgress?: (received: number, total: number) => void; signal?: AbortSignal }): Promise<string>` returns the model folder.
  - `function isModelComplete(dir: string, model: SpeechModelId): boolean` (every file present with its exact byte size).
  - `async function listModels(userData: string): Promise<SpeechModelInfo[]>` (complete models only).
  - `async function deleteModel(userData: string, model: SpeechModelId): Promise<void>`.

Behavior: when complete, return at once with no request. Otherwise download every file into `<userData>/speech-models/.partial-<model>-<random>/`, hashing while streaming. `total` is the sum of `bytes` of the model's files. On a checksum or size mismatch, throw `Error('The file <name> of the model did not match its checksum.')`. On any failure or abort, remove the partial folder. On success, remove any old `<model>` folder and rename the partial folder into place. Two concurrent calls for the same model share one promise.

- [ ] **Step 1: Write the tests** with a fake `fetch` that serves `Response` bodies from a map, and a catalog of tiny files (inject the file list through an optional `files` option used only by tests):
  - downloads every file and returns the folder, `isModelComplete` true after;
  - a second call makes no request;
  - a body with a wrong hash rejects, and `readdir(speech-models)` holds no `.partial-*` and no model folder;
  - an aborted signal mid-body rejects and leaves no partial folder;
  - `onProgress` ends with `received === total`;
  - two calls at once make one request per file;
  - `listModels` lists only complete models with their byte sum; `deleteModel` removes the folder.
- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Implement** with `node:crypto` `createHash('sha256')`, `node:fs/promises`, and a `TransformStream` or reader loop over `response.body`.
- [ ] **Step 4: Run them.** Expected: pass.
- [ ] **Step 5: Commit** `feat(desktop): download speech models with checksums (#67)`.

### Task 5: Transcriber with the decode schedule (PR 2)

**Files:**

- Create: `apps/desktop/src/speech/transcriber.ts`
- Test: `apps/desktop/src/speech/transcriber.test.ts`

**Interfaces:**

- Produces:

```ts
export interface Recognizer {
  /** The text of 16 kHz mono samples. */
  decode(samples: Float32Array): Promise<string>;
}
export interface Segmenter {
  /** Takes new samples and returns the pieces that closed. */
  accept(samples: Float32Array): Float32Array[];
  /** The samples since the end of the last closed piece. */
  open(): Float32Array;
  /** Closes what is left and returns it as pieces. */
  flush(): Float32Array[];
  reset(): void;
}
export class Transcriber {
  constructor(deps: {
    recognizer: Recognizer;
    segmenter: Segmenter;
    now: () => number;
    onPartial: (text: string) => void;
  });
  push(samples: Float32Array): void;
  /** Decodes the rest and resolves with the final text. */
  stop(): Promise<string>;
}
```

Schedule: closed pieces go into a queue and are decoded in order, each once. A partial decode of `segmenter.open()` starts only when no decode runs, at least 1000 ms passed since the last partial decode started, and the open piece grew by at least 8000 samples since then. After each decode, `onPartial(join(closedTexts, partialText))`. Only one `decode` call is in flight at any time. `stop()` waits for the running decode, decodes `flush()` pieces, and resolves with the closed texts joined by single spaces, trimmed, with empty texts skipped.

- [ ] **Step 1: Write the tests** with a fake recognizer whose `decode` returns a deferred promise and records `inFlight`, a fake segmenter, and a fake clock:
  - never more than one decode in flight, under a burst of `push` calls;
  - no partial decode before 1000 ms, none with fewer than 8000 new samples;
  - a closed piece is decoded once and its text stays in later partials;
  - `stop()` while a decode runs waits for it, then decodes the flushed piece, and resolves `'hello world'` from pieces `'hello'`, `''`, `'world'`;
  - `onPartial` is not called after `stop()` resolves.
- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them.** Expected: pass.
- [ ] **Step 5: Commit** `feat(desktop): decode speech in pieces with live partial text (#67)`.

### Task 6: The speech process and its service in main (PR 2)

**Files:**

- Create: `apps/desktop/src/speech/sherpa.ts` (the sherpa-onnx `Recognizer` and `Segmenter`), `apps/desktop/src/speech/worker.ts` (utility process entry), `apps/desktop/src/main/speech/speech-service.ts`
- Modify: `apps/desktop/electron.vite.config.ts` (main input `speech: src/speech/worker.ts`), `apps/desktop/package.json` (`sherpa-onnx-node: 2.0.4` in `dependencies`), `apps/desktop/src/main/index.ts` (register the handlers), `apps/desktop/src/preload/index.ts` (replace the stub)
- Test: `apps/desktop/src/main/speech/speech-service.test.ts`

**Interfaces:**

- Consumes: Tasks 3 to 5, the `speech-bridge` contract.
- Produces: `class SpeechService { constructor(deps: { userData: string; fork: () => SpeechChild; ensureModel: typeof ensureModel }); start(sender: WebContents-like, model): Promise<void>; stop(): Promise<void>; cancel(): Promise<void> }` with `SpeechChild` the subset of `UtilityProcess` it uses (`postMessage`, `on('message' | 'exit')`, `kill`).

Messages between main and the worker (plain objects): `{ type: 'load', dir, model }` → `{ type: 'loaded' }` or `{ type: 'error', message }`; `{ type: 'run' }` with a `MessagePortMain` that receives `Float32Array` audio from the page and sends `{ type: 'partial' | 'final', text }` back to the page. `{ type: 'stop' }` and `{ type: 'cancel' }`.

Rules: one run at a time per app. A `start` from a second window while a run is open rejects with `Error('Speech to text is busy in another window.')`. The worker keeps the loaded recognizer between runs and loads again only when the model changes. On a worker `exit` during a run, send `{ type: 'error', reason: 'engine', message: 'The speech process stopped.' }` to the page, and fork a fresh worker on the next `start`. The preload receives the port on `channels.speechPort` (`ipcRenderer.on(..., (event) => event.ports[0])`), keeps it, posts `pushAudio` samples to it, and forwards port messages and `channels.speechEvent` messages to `onEvent` listeners.

`sherpa.ts`: `Segmenter` over `Vad` with `sileroVad: { model, threshold: 0.5, minSilenceDuration: 0.5, minSpeechDuration: 0.25, windowSize: 512, maxSpeechDuration: 20 }`, `sampleRate: 16000`. It keeps its own buffer of the samples after the end of the last closed piece (piece end = `segment.start + segment.samples.length`) for `open()`. `Recognizer.decode` creates a stream, `acceptWaveform({ sampleRate: 16000, samples })`, and returns `(await recognizer.decodeAsync(stream)).text`.

- [ ] **Step 1: Write the service tests** with a fake child (an `EventEmitter` with `postMessage` spy) and a fake `ensureModel`:
  - `start` downloads, forwards `downloading` events, sends `load`, and resolves on `loaded`;
  - `cancel` before `loaded` rejects the pending `start`;
  - a second `start` from another sender rejects with the busy message;
  - a child `exit` mid-run sends the `engine` error event and the next `start` forks again;
  - `start` with the same model twice sends `load` once.
- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Implement the service, the worker, `sherpa.ts`, the handlers and the preload.** The worker is not unit tested. It only wires Task 5 to `sherpa.ts` and the port.
- [ ] **Step 4: Run the tests, `make typecheck`, and `pnpm --filter @sessionhub/desktop build`.** Expected: pass, and `out/main/speech.js` exists.
- [ ] **Step 5: Commit** `feat(desktop): run speech to text in a utility process (#67)`.

### Task 7: Microphone permission (PR 2)

**Files:**

- Create: `apps/desktop/src/main/speech/permissions.ts`
- Modify: `apps/desktop/src/main/index.ts:296-300`, `apps/desktop/electron-builder.yml` (`mac.extendInfo.NSMicrophoneUsageDescription: 'sessionhub turns your speech into text for a prompt, on this computer.'`)
- Test: `apps/desktop/src/main/speech/permissions.test.ts`

**Interfaces:**

- Produces: `function allowRequest(permission: string, details: { mediaTypes?: string[]; requestingUrl?: string }, isAppPage: (url: string) => boolean): boolean` and `function allowCheck(permission: string, details: { mediaType?: string; requestingUrl?: string }, isAppPage): boolean`.
- `requestMicrophone` handler: on macOS `systemPreferences.askForMediaAccess('microphone')`, else `true`.

- [ ] **Step 1: Write the tests:** `media` with `['audio']` from the app page is allowed; `['audio', 'video']`, `['video']`, `[]` and missing `mediaTypes` are refused; `media` from another URL is refused; `notifications`, `geolocation` and `clipboard-read` are refused. `allowCheck` allows only `media` with `mediaType: 'audio'` from the app page.
- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Implement and wire them into the handlers.** `setDevicePermissionHandler` stays `() => false`.
- [ ] **Step 4: Run them.** Expected: pass.
- [ ] **Step 5: Commit** `feat(desktop): allow the microphone for the app's own page (#67)`.

### Task 8: Packaging and benchmark (PR 2)

**Files:**

- Modify: `apps/desktop/electron-builder.yml` and `pnpm-workspace.yaml` as needed so the packaged app holds `sherpa-onnx-node` and the platform package of its target (`sherpa-onnx-linux-x64`, `sherpa-onnx-darwin-arm64`, `sherpa-onnx-darwin-x64`).
- Create: `scripts/speech-benchmark.ts`
- Modify: `docs/architecture.md` (a "Speech to text" section), `README.md` (the `speech.model` setting and the shortcut)

- [ ] **Step 1: Write `scripts/speech-benchmark.ts`:** arguments `--model <id> <wav>...`; it calls `ensureModel` with the real `fetch`, loads the recognizer, and for each WAV prints the file, its duration and the decode time in ms. It reads WAV with sherpa-onnx `readWave`.
- [ ] **Step 2: Run it** on recorded WAV files of about 5, 10 and 20 seconds with `moonshine-base`. Expected: the 10-second file decodes in under 2000 ms. Record the times and the CPU in the PR description.
- [ ] **Step 3: Run `make dist`** and check that the `.deb` holds `sherpa-onnx.node` under `resources/app/node_modules`. Install it and dictate one sentence.
- [ ] **Step 4: Write the docs sections.**
- [ ] **Step 5: Commit** `feat(desktop): package sherpa-onnx and add a speech benchmark (#67)`. Open PR 2, review, merge.

### Task 9: Text cleaning (PR 3)

**Files:**

- Create: `apps/desktop/src/renderer/features/speech/clean-text.ts`
- Test: `apps/desktop/src/renderer/features/speech/clean-text.test.ts`

**Interfaces:**

- Produces: `function cleanDictation(text: string): string` and `function dictationInput(text: string): string | null` (cleaned text plus one trailing space, or null when the cleaned text is empty).

- [ ] **Step 1: Write the tests:** `'a\nb\r\nc\td'` → `'a b c d'`; `'x\x1b[31my\x07'` → `'x[31my'`; `'\x7f\x85a'` → `'a'`; `'  a   b  '` → `'a b'`; `dictationInput('hi')` → `'hi '`; `dictationInput(' \n ')` → `null`; no result ever contains `\r` or `\n`.
- [ ] **Step 2 to 4: Fail, implement, pass.**
- [ ] **Step 5: Commit** `feat(desktop): clean dictated text before it reaches a terminal (#68)`.

### Task 10: Push-to-talk state (PR 3)

**Files:**

- Create: `apps/desktop/src/renderer/features/speech/push-to-talk.ts`
- Modify: `apps/desktop/src/renderer/App.tsx` (keydown and keyup capture listeners, `blur` on window)
- Test: `apps/desktop/src/renderer/features/speech/push-to-talk.test.ts`, `apps/desktop/src/renderer/App.test.tsx`

**Interfaces:**

- Produces: `type TalkInput = { kind: 'keydown'; repeat: boolean } | { kind: 'keyup' } | { kind: 'blur' } | { kind: 'click' }` and `function nextTalk(holding: 'key' | 'click' | null, input: TalkInput): { holding: 'key' | 'click' | null; command: 'start' | 'stop' | null }`.
- Consumes: `pushToTalk` from the shortcut map. A keyup matches when its `code` is the shortcut's code, or it is the release of one of its modifiers.

- [ ] **Step 1: Write the tests:** keydown starts; a repeated keydown does nothing; keyup stops; blur while held by key stops; blur while started by click does nothing; click starts, second click stops; keyup while started by click does nothing. In `App.test.tsx`: Alt+Space keydown is prevented and does not reach a terminal, and keyup of Alt stops listening.
- [ ] **Step 2 to 4: Fail, implement, pass.**
- [ ] **Step 5: Commit** `feat(desktop): hold Alt+Space to talk (#68)`.

### Task 11: Recorder (PR 3)

**Files:**

- Create: `apps/desktop/src/renderer/features/speech/recorder.ts`, `apps/desktop/src/renderer/features/speech/recorder-worklet.ts` (loaded with `audioContext.audioWorklet.addModule(new URL('./recorder-worklet.ts', import.meta.url))`)
- Test: `apps/desktop/src/renderer/features/speech/recorder.test.ts`

**Interfaces:**

- Produces: `async function openRecorder(onSamples: (samples: Float32Array) => void, onLevel: (level: number) => void, media?: Pick<MediaDevices, 'getUserMedia'>): Promise<{ close(): void }>`. It uses `new AudioContext({ sampleRate: 16000 })`, posts ~1600-sample mono buffers from the worklet, and `close()` stops every track and closes the context. Errors from `getUserMedia` pass through unchanged.

- [ ] **Step 1: Write the tests** with a fake `getUserMedia` and a stubbed `AudioContext`: `close()` stops every track; a `NotFoundError` from `getUserMedia` rejects with the same `name`.
- [ ] **Step 2 to 4: Fail, implement, pass.** Check by hand in `pnpm dev` that the CSP allows the worklet module.
- [ ] **Step 5: Commit** `feat(desktop): record the microphone at 16 kHz (#68)`.

### Task 12: Speech controller (PR 3)

**Files:**

- Create: `apps/desktop/src/renderer/features/speech/useSpeech.tsx` (a `SpeechProvider` and `useSpeech()` hook), `apps/desktop/src/renderer/features/speech/errors.ts`
- Modify: `apps/desktop/src/renderer/App.tsx` (wrap in `SpeechProvider`, pass the shown session)
- Test: `apps/desktop/src/renderer/features/speech/useSpeech.test.tsx`, `apps/desktop/src/renderer/features/speech/errors.test.ts`

**Interfaces:**

- Consumes: Tasks 9 to 11, `Bridge['speech']`, `config.speech.model`.
- Produces: `type SpeechView = { phase: 'idle' } | { phase: 'downloading'; received: number; total: number } | { phase: 'listening'; text: string; level: number } | { phase: 'transcribing'; text: string } | { phase: 'error'; message: string }` and `useSpeech(): { view: SpeechView; sessionId: string | null; toggle(): void; hold(): void; release(): void; dismiss(): void }`.
- `errors.ts`: `function speechErrorMessage(error: unknown, platform: Platform): string` with the exact copy from the spec, section "The microphone permission".

Flow: `hold`/`toggle` records the shown session id and agent terminal id, calls `requestMicrophone`, then `speech.start(model)`, then `openRecorder`. If the owner released before `start` resolved, it calls `cancel` and records nothing. On `release`, it closes the recorder, calls `stop`, and waits for `final`. On `final`, `dictationInput(text)` is written with `request('terminals.write', { terminalId, data })` to the terminal recorded at start, if that session is still live (`isLive`) and the terminal exists; otherwise the view shows `'The agent of this session does not run, so the text was not sent.'`. An error view clears after 5000 ms or on `dismiss`.

- [ ] **Step 1: Write the tests** with a fake `Bridge['speech']` and a fake recorder:
  - hold, partial `'hel'`, release, final `'hello\n'` writes `'hello '` to the start session's agent terminal, once, with no `\r`;
  - switching the shown session before the final still writes to the first session;
  - release during `downloading` calls `cancel`, opens no recorder, writes nothing;
  - an `engine` error event during listening closes the recorder and shows the error;
  - a `NotAllowedError` on macOS shows the System Settings message; `NotFoundError` shows the no-microphone message;
  - an ended session gets no write and shows the not-sent message.
- [ ] **Step 2 to 4: Fail, implement, pass.**
- [ ] **Step 5: Commit** `feat(desktop): turn speech into input for the agent terminal (#68)`.

### Task 13: Microphone button and overlay (PR 3)

**Files:**

- Create: `apps/desktop/src/renderer/features/speech/MicButton.tsx`, `apps/desktop/src/renderer/features/speech/SpeechOverlay.tsx`, `apps/desktop/src/renderer/features/speech/Speech.module.css`
- Modify: `apps/desktop/src/renderer/features/terminal/TerminalView.tsx` (render both over the agent pane only), `apps/desktop/src/renderer/components/Icon.tsx` (a `mic` icon)
- Test: `apps/desktop/src/renderer/features/speech/SpeechOverlay.test.tsx`

**Interfaces:**

- Consumes: `useSpeech()`.
- Button: `aria-label` "Start listening" / "Stop listening", `aria-pressed` while listening, title with the shortcut label. Overlay text: "Downloading the speech model" with a percentage, "Listening", "Transcribing", or the error with a Dismiss button. Use design tokens from `styles/tokens.css`. The overlay shows only for the session in `useSpeech().sessionId`.

- [ ] **Step 1: Write the tests:** each `SpeechView` phase renders its text; the button toggles; the overlay is absent for another session.
- [ ] **Step 2 to 4: Fail, implement, pass.**
- [ ] **Step 5: Commit** `feat(desktop): show a microphone button and a speech overlay on the agent terminal (#68)`.

### Task 14: Speech section in Settings (PR 3)

**Files:**

- Create: `apps/desktop/src/renderer/features/settings/SpeechSection.tsx`
- Modify: `apps/desktop/src/renderer/features/settings/SettingsView.tsx`
- Test: `apps/desktop/src/renderer/features/settings/SpeechSection.test.tsx`

**Interfaces:**

- Consumes: `config.speech.model`, `speech.listModels`, `speech.deleteModel`.
- Shows a model choice ("Moonshine base: small and fast, about 290 MB" and "Parakeet TDT 0.6B: more accurate, more CPU, about 660 MB"), and each downloaded model with its size in MB and a Delete button. The download itself happens on first use, in the overlay.

- [ ] **Step 1: Write the tests:** picking Parakeet saves `speech.model: 'parakeet-tdt-0.6b'` through `saveConfig`; a listed model shows its size; Delete calls `deleteModel` and the list reloads.
- [ ] **Step 2 to 4: Fail, implement, pass.**
- [ ] **Step 5: Update `README.md`** with the Speech settings and the shortcut, if PR 2 has not yet, and commit `feat(desktop): choose and delete speech models in Settings (#68)`. Open PR 3, review, merge.
