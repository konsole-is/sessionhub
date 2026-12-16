# Speech to text: speak a prompt into a session

## Intent

Today the owner types every prompt. Long prompts are slow to type, for example a review answer or a bug description. Speaking is often faster. The owner wants to speak a prompt and get the words in the agent's input box, ready to check and send.

The speech must stay on the machine: no cloud service hears it. It must work on an ordinary laptop with no dedicated GPU, because sessionhub runs there. Issue #64 holds the request.

## Goals

- Push to talk: the owner holds a key, speaks, and lets go. A microphone button on the agent terminal does the same with the mouse: one click starts, a second click stops.
- The words appear live in a small overlay while the owner speaks.
- At the end, the final text goes into the agent terminal as typed input, without Enter. The owner reads it, fixes it if needed, and presses Enter.
- It works the same for every agent that sessionhub runs: Claude, Codex and Gemini.
- Transcription runs on the CPU, and it works with no network after the model is downloaded.

## Non-goals

- The session speaking back (text to speech).
- Languages other than English.
- A wake word or always-on listening.
- Voice commands that control the app, such as "open the Git tab".
- Speech into shell tabs. The text goes to the agent terminal only.
- Windows support, as in the rest of sessionhub.

## Anti-goals

- No audio and no text leave the machine. The model download is the only network request of the feature.
- Dictated text never submits a prompt by itself. A newline or a control character in the text must not reach the terminal.
- The window must not stall while the model runs.
- The app must not get wider permissions than it needs. Today it refuses every permission. It must allow audio capture only, and only for its own page.
- No agent-specific code. The text goes in through `terminals.write`, the same path as typed keys.

## Constraints

- The renderer has no Node.js access. It talks to the main process through the preload bridge (`apps/desktop/src/shared/bridge.ts`).
- `apps/desktop/src/main/index.ts` refuses every permission request and every permission check.
- The packaged app ships plain files (`asar: false`). Only packages in the `dependencies` of `apps/desktop/package.json` stay outside the bundles, so a native addon must go there.
- Shortcuts match by `KeyboardEvent.code` in one capture-phase key listener in `App.tsx`, from the map in `src/renderer/keys/shortcuts-map.ts`.
- The page cannot write the configuration directly. Settings save the whole configuration through `saveConfig`.

## Approaches

The models that fit the CPU and English goals, Moonshine and Parakeet, are not streaming models. They turn a finished piece of audio into text. They cannot give words while the owner speaks. Three ways to show live words were considered:

1. Decode again during speech. A voice activity detector (VAD, a small model that finds speech and pauses) cuts the audio at pauses. Each finished piece is decoded at once. While the owner speaks, the current piece is decoded again about once a second for the overlay.
2. Two models. A small streaming model fills the overlay, and Moonshine writes the final text. The overlay is truly live, but the download is about twice as large, and two models must be kept up to date.
3. No live words. The overlay shows only "Listening", and the text appears after release. This is the simplest, but the owner sees nothing until the end.

The owner chose approach 1 on 2026-12-15.

## Design

### Parts

```mermaid
sequenceDiagram
    participant Owner
    participant Page as Renderer (window)
    participant Main as Main process
    participant Speech as Speech process (sherpa-onnx)
    participant Daemon
    Owner->>Page: holds the key or clicks the microphone
    Page->>Main: speech.start
    Main->>Speech: start, with a MessagePort to the page
    Page->>Speech: 16 kHz audio chunks (MessagePort)
    Speech-->>Page: partial text
    Owner->>Page: lets go or clicks again
    Page->>Speech: stop
    Speech-->>Page: final text
    Page->>Daemon: terminals.write (text, no Enter)
```

- The renderer records the microphone and shows the overlay and the button.
- The main process starts the speech process, allows the microphone, downloads and deletes models.
- The speech process is an Electron utility process (`utilityProcess.fork`). It loads sherpa-onnx through its Node.js addon (`sherpa-onnx-node`) and runs the VAD and the model. A crash of the speech process does not stop the window or the main process. The main process starts it again on the next use.
- Audio goes from the page to the speech process over a `MessagePort`, without a hop through the main process. The preload script holds the port and gives the page only narrow functions (`speech.start`, `speech.stop`, `speech.onText`, and so on).

### Recording

The page calls `getUserMedia({ audio: true })` and runs an `AudioContext` at 16 kHz, so Chromium resamples the audio. An `AudioWorklet` sends mono `Float32Array` chunks of about 100 ms to the port. When listening stops, the page stops every track, so the system shows no microphone in use.

### Transcription

The speech process feeds the audio to the silero VAD of sherpa-onnx. The VAD closes a piece at a pause, or after 20 seconds of speech without one.

- Each closed piece is decoded once. Its text is final.
- The open piece is decoded again for the overlay. A new decode starts only when the last one has finished, at least 1 second has passed, and at least 0.5 seconds of new audio arrived. One decode runs at a time, so decodes never pile up on a slow CPU. On a slow machine the overlay updates less often. It does not fall behind.
- At stop, the open piece is decoded once more, and the speech process sends the final text: the texts of all pieces, joined with spaces.

Moonshine's work grows with the length of the audio, and pieces are at most 20 seconds long. So the cost of one decode has a fixed upper bound. Most of the audio is already decoded at the release of the key, and only the last piece is left. This is how the 2-second target is met.

### Models

| Setting value       | Model                               | Use                                     |
| ------------------- | ----------------------------------- | --------------------------------------- |
| `moonshine-base`    | Moonshine base, English, int8       | Default. Small and fast.                |
| `parakeet-tdt-0.6b` | Parakeet TDT 0.6B v2, English, int8 | Higher accuracy, more CPU and download. |

The silero VAD model is downloaded with either one.

- The app downloads a model on first use, from the model releases of the sherpa-onnx project. It shows the progress in the overlay. Listening starts when the download is complete.
- Each file has a fixed URL and a SHA-256 checksum in the code. A file with another checksum is deleted, and the app shows an error.
- A download goes to a temporary folder and is moved into place only when it is complete. An interrupted download leaves no model that looks complete.
- Models are kept in `<userData>/speech-models/<model>/`. Settings show the size of each model on disk, with a Delete button.
- No other part of the feature uses the network.

### Push to talk and the button

- A new shortcut, `pushToTalk`, is listed in Settings with the other shortcuts. Its default is `Alt+V`, and `Ctrl+Alt+V` on macOS, where Option and a letter types a character. The first default, `Alt+Space`, never reached the app on Ubuntu, because GNOME opens its window menu on it. The owner chose `Alt+V` on 2026-12-16 because it is easy to hold with one hand, and GNOME, bash and the agents do not use it on Linux.
- Keydown of the shortcut starts listening. Repeated keydown events of a held key are ignored. A keyup of any key of the shortcut stops listening. If the window loses focus during listening, listening stops as if the key were released, because the keyup never comes.
- Only the shortcut's own keydown and keyup are kept from the terminal. Other keys reach the terminal as usual.
- The agent terminal pane shows a microphone button in a corner. A click starts listening. A second click stops it. The button shows the state: idle, downloading, listening, and transcribing.
- Listening is for the session that is shown when it starts. If the owner moves to another session, the text still goes to the session where listening started.

### Where the text goes

- The final text is cleaned before it is sent: newlines and tabs become spaces, other control characters (C0, DEL and C1) are removed, runs of spaces become one space, and the ends are trimmed.
- An empty text sends nothing.
- The text is sent with `terminals.write` to the agent terminal of the session, followed by one space, so a second dictation does not join the last word. (My call.) It is not sent as a bracketed paste, because some agents fold a paste into a "[Pasted text]" label.
- If the session has no agent terminal, or its agent does not run, nothing is sent, and the overlay says so.

### The overlay

A small box at the bottom of the agent terminal pane. It shows:

- "Downloading model" with a progress bar.
- "Listening", a level meter, and the words so far.
- "Transcribing" after release, until the final text arrives.
- An error, with what to do, for 5 seconds or until the owner dismisses it.

### The microphone permission

- The permission request handler allows `media` only when every requested media type is `audio`, and the request comes from the app's own page. Every other request stays refused, as today. The permission check handler does the same for `media` checks.
- On macOS the app adds `NSMicrophoneUsageDescription` to its `Info.plist`, and the main process calls `systemPreferences.askForMediaAccess('microphone')` before the first recording.
- Error messages:
  - No microphone (`NotFoundError`): "No microphone found. Connect a microphone and try again."
  - Access refused (`NotAllowedError`): on macOS, "sessionhub has no access to the microphone. Allow it in System Settings, Privacy & Security, Microphone." On Linux, "The system refused access to the microphone. Check the input device in your sound settings."
  - Model download failed: the reason, and that the owner can try again.
  - Speech process failed: "Speech to text stopped. Try again." The process starts again on the next use.

### Configuration

A new `speech` object in the configuration schema (`packages/protocol/src/config.ts`):

- `speech.model`: `moonshine-base` or `parakeet-tdt-0.6b`. Default `moonshine-base`.

The shortcut lives in `shortcuts.pushToTalk` like the other shortcuts. Settings get a Speech section with the model choice and the downloaded models.

## Verification

- Hold the push-to-talk key, say a sentence, and let go. The sentence is in the input box of the session. The agent does not get it until you press Enter.
- The microphone button starts and stops listening, and shows its state.
- Transcription works with the network off once the model is downloaded.
- On a laptop without a dedicated GPU, a 10-second sentence is text within 2 seconds of the key release, and the window stays responsive. A benchmark script decodes recorded WAV files of 5, 10 and 20 seconds with each model and prints the times. It is run by hand and is not part of the test suite.
- With no microphone, or with access refused, the app shows a message that says what to do, and nothing breaks.
- The same flow works in a Claude, a Codex and a Gemini session.
- Unit tests cover the text cleaning, the state of the push-to-talk key (repeat, keyup, loss of focus), the decode schedule, the permission rules and the checksum check, with a fake speech process and a fake recognizer. No test records real audio or downloads a model.

## Left to the builder

- The exact model file URLs and their checksums.
- Whether the download fetches single files or an archive. Single files avoid an unpacker.
- The size and the look of the overlay and the button, within the existing design tokens.
- How the packaged app picks up the native sherpa-onnx binaries for each platform (`afterPack` or `dependencies`).
