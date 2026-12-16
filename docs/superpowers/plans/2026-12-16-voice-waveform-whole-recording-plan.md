# Voice waveform and whole-recording transcription Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transcribe a voice run in one pass at stop, drop filler words, and show a rolling red waveform beside the mic. Tracking issue: #150.

**Architecture:** The speech process stops using the silero VAD. `Transcriber` keeps all samples and decodes them at `stop`, in pieces of at most 30 s cut at the quietest 100 ms. The renderer removes fillers in `clean-text.ts`. `useSpeech` keeps a rolling list of 48 levels. `SpeechOverlay` becomes a header box left of `MicButton`.

**Tech Stack:** TypeScript, React, Electron utility process, sherpa-onnx-node, Vitest, CSS modules.

**Spec:** `docs/superpowers/specs/2026-12-16-voice-waveform-whole-recording-design.md`

## Global Constraints

- 16 kHz mono audio. Recorder blocks of 50 ms (800 samples).
- Longest decode: 30 s (480000 samples). A cut falls at the quietest 100 ms window in the last 15 s of a piece.
- Fillers, whole words, any case: uh, uhm, um, erm, hmm, mm, with one comma or period right after.
- Waveform: 48 bars. Only bars of sound use the danger color. The box and quiet bars are gray.
- One PR into main, closing #150. Commits end with `(#150)`.

## Review Focus

- A run with no sound at all: stop gives an empty text and types nothing (existing test, keep it).
- A recording of exactly 30 s, and one of 30 s plus one sample: one piece, then two pieces that hold every sample once.
- Filler-like words that are real words ("umbrella", "hummus", "Erma", "mmm"): unchanged. A test in Task 2.
- Stop pressed after the recorder opened but before the first block: the run is cancelled, nothing typed. A test in Task 3.
- An error text longer than the header box: it wraps or shows in full, it is not clipped. Checked by hand in Task 4.

---

### Task 1: Decode the whole recording at stop

**Files:**

- Modify: `apps/desktop/src/speech/transcriber.ts`, `apps/desktop/src/speech/worker.ts`, `apps/desktop/src/speech/sherpa.ts`, `apps/desktop/src/speech/sherpa-onnx-node.d.ts`, `apps/desktop/src/main/speech/models.ts`, `apps/desktop/src/shared/bridge.ts`
- Test: `apps/desktop/src/speech/transcriber.test.ts`, `apps/desktop/src/main/speech/models.test.ts`

**Interfaces:**

- Produces: `export function splitForDecode(samples: Float32Array, max?: number): Float32Array[]` in `transcriber.ts`. `Transcriber` takes `{ recognizer: Recognizer }`, has `push(samples)` and `stop(): Promise<string>`. `Segmenter`, `createSegmenter`, `VAD_FILE` and the `partial` event are removed.

- [ ] **Step 1: Replace the transcriber tests.** `splitForDecode`: an empty array gives `[]`. 480000 samples give one piece. 480001 samples give two pieces whose lengths add up to 480001. a quiet 100 ms at 20 s in 40 s of noise gives a first piece that ends inside that quiet window. `Transcriber`: no decode before `stop`. `stop` decodes the pushed samples once, joined in push order. texts of pieces are trimmed and joined by one space. no sound gives `''`. a decode error rejects `stop`. `push` after `stop` is ignored.
- [ ] **Step 2: Run** `npx vitest run apps/desktop/src/speech/transcriber.test.ts`. Expected: fails.
- [ ] **Step 3: Implement.** Keep the samples as a list of blocks and join them at stop. Remove the VAD code from `sherpa.ts` and its types, `VAD_FILE` from `models.ts`, `onPartial` from `worker.ts`, and `partial` from `SpeechEvent`. Update `models.test.ts` so the last file is no longer the VAD.
- [ ] **Step 4: Run** the two test files. Expected: pass.
- [ ] **Step 5: Commit** `feat(desktop): transcribe the whole voice recording at stop (#150)`.

### Task 2: Remove filler words

**Files:**

- Modify: `apps/desktop/src/renderer/features/speech/clean-text.ts`
- Test: `apps/desktop/src/renderer/features/speech/clean-text.test.ts`

**Interfaces:**

- Produces: `cleanDictation(text)` also removes fillers. `dictationInput` is unchanged in shape.

- [ ] **Step 1: Write tests.** `'Um, so I want, uh, this.'` gives `'so I want, this.'`. `'Hmm. Fine'` gives `'Fine'`. `'UHM erm mm ok'` gives `'ok'`. `'umbrella hummus Erma mmm'` is unchanged. `'um'` alone gives `''`, and `dictationInput('um')` gives `null`.
- [ ] **Step 2: Run** the test file. Expected: fails.
- [ ] **Step 3: Implement** one regex with word boundaries, before the space collapsing.
- [ ] **Step 4: Run.** Expected: pass.
- [ ] **Step 5: Commit** `feat(desktop): remove filler words from dictation (#150)`.

### Task 3: Listen from the first sound, keep 48 levels

**Files:**

- Modify: `apps/desktop/src/renderer/features/speech/recorder-worklet.ts`, `recorder.ts`, `useSpeech.tsx`
- Test: `apps/desktop/src/renderer/features/speech/useSpeech.test.tsx`

**Interfaces:**

- Produces: `SpeechView` listening is `{ phase: 'listening'. levels: number[]. seconds: number }` and transcribing is `{ phase: 'transcribing'. levels: number[] }`. `levels` holds at most `WAVE_BARS = 48` values, oldest first. `seconds` is the samples received divided by 16000, rounded down.

- [ ] **Step 1: Write tests.** The view stays `starting` after the recorder opens and turns `listening` at the first block. 50 blocks give 48 levels, the last two of them the newest. `seconds` after 40 blocks of 800 samples is 2. transcribing keeps the levels of the moment of stop. a stop after the recorder opened and before the first block cancels and types nothing. Replace the `partial` emit in the first test.
- [ ] **Step 2: Run** the test file. Expected: fails.
- [ ] **Step 3: Implement.** Worklet blocks of 50 ms. In `begin`, the stage turns `listening` in the first `onSamples` call once the recorder is set, or at once after `openRecorder` if a block came first.
- [ ] **Step 4: Run.** Expected: pass.
- [ ] **Step 5: Commit** `feat(desktop): show listening from the first sound of the microphone (#150)`.

### Task 4: The waveform box beside the mic

**Files:**

- Modify: `apps/desktop/src/renderer/features/speech/SpeechOverlay.tsx`, `MicButton.tsx`, `Speech.module.css`, `apps/desktop/src/renderer/features/terminal/TerminalView.tsx`
- Test: `apps/desktop/src/renderer/features/speech/SpeechOverlay.test.tsx`

**Interfaces:**

- Consumes: the `SpeechView` of Task 3.

- [ ] **Step 1: Write tests.** Listening renders a `meter` named "Microphone level" with 48 bars, empty places first, and the clock `0:02`. transcribing renders "Transcribing" and no clock. downloading and error render as before. nothing renders for another session.
- [ ] **Step 2: Run** the test file. Expected: fails.
- [ ] **Step 3: Implement** the box as in the VoiceInput board: bars as spans with a height from the level, `data-sound` on bars over 0.07, red only for those. Render `SpeechOverlay` in the header before `MicButton` and remove it from the bottom. The mic is not red while listening.
- [ ] **Step 4: Run** the speech and terminal tests, typecheck and lint. Expected: pass.
- [ ] **Step 5: Run the app** and check the Review Focus items by hand.
- [ ] **Step 6: Commit** `feat(desktop): show a live waveform beside the microphone (#150)`.
