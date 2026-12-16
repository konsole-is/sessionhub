# Voice input: transcribe the whole recording, show a live waveform

## Intent

The owner speaks prompts into a session (see `2026-12-15-speech-to-text-prompts-design.md`). In use, the text is often wrong in three ways. The first word is cut off. A short pause becomes a period in the middle of a sentence. Filler words such as "uhm" land in the prompt. The owner also finds the box at the bottom of the terminal ugly and wants it next to the microphone button.

## Goals

- The text holds every word, also the first one, and has no period at a pause in the middle of a sentence.
- Filler words are not in the text.
- When sound from the microphone arrives, and not before, the view shows "Listening".
- A small box left of the microphone button shows a live waveform while the owner speaks.

## Non-goals

- Live text while the owner speaks. When listening stops, the text comes.
- A new model, or a language setting. Both models are English only.

## Anti-goals

- A long recording that the model reads worse than a short one, because it gets too much audio in one decode.
- A waveform that colors the whole box red. Only the bars of sound are red.

## Approaches

1. Keep the voice activity detector (VAD) and tune it: a longer pause, a lead-in before each piece, and joins without periods. It keeps the live text, but every tuning value is a guess, and the owner saw it fail.
2. When listening stops, decode the whole recording once. No VAD. Very long recordings are split at their quietest moment, so no decode gets more than 30 seconds. The owner picked this one on 2026-12-16.
3. Decode the whole recording again every few seconds for live text. The cost of each decode grows with the recording, so a slow CPU falls behind.

## Design

### Transcription

The speech process keeps all samples of a run. When listening stops, it decodes them. A recording longer than 30 seconds is cut into pieces of at most 30 seconds. Each cut is at the quietest 100 ms of the last 15 seconds of the piece, so the cut falls in a pause. The texts of the pieces are joined with spaces. The silero VAD is removed, and new downloads do not fetch it.

The `partial` speech event is removed, because no text exists before the stop.

### Filler words

The final text loses the filler words "uh", "uhm", "um", "erm", "hmm" and "mm". Only whole words go, in any case, with a comma or period right after them. This happens with the other cleaning of the text in the page, so it works the same for both models.

### Listening starts with the sound

The recorder sends a block every 50 ms. The view stays at "Starting" until the first block arrives, and then shows "Listening". A stop before that cancels the run, as a stop during "Starting" does today.

### The waveform box

The sketch is the VoiceInput board of the "sessionhub UI sketch" canvas.

- The box sits in the header of the agent terminal, left of the microphone button, and shows only for a run of that session. The box at the bottom of the terminal is removed.
- Listening: 48 bars, one for each block of 50 ms, with the loudness of the block as its height. A new bar comes in at the right edge, next to the microphone, and the bars move left. When all 48 show, the oldest bar drops off at the left. Before 48 blocks arrive, the free places show as small dots. Bars of sound are red. Quiet bars and the box itself are gray. A clock shows the time since the first sound, as m:ss.
- Transcribing: the bars stop and fade, and a spinner shows with "Transcribing".
- Downloading and errors show in the same place, in the same box shape. An error keeps its Dismiss button.
- The microphone button keeps its states, but is not red while listening.

## Left to the builder

- The exact gray and red values, from the theme variables of the app.
- How the waveform is drawn (elements or a canvas), as long as tests can read its state.
