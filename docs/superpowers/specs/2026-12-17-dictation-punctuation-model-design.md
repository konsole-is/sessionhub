# Punctuation model for dictation

## Intent

The speech models sometimes put a period where the speaker only paused, in the middle of a sentence. The owner wants the sherpa-onnx punctuation model to fix the punctuation of each dictation. The model must work on every install. A mirror that goes away must not break it, so it ships inside the app.

## Goals

- A period, comma, question mark or exclamation mark that the speech model put at a pause inside a sentence goes away. The right punctuation comes back.
- File names, versions and paths keep their dots: `.env`, `3.5`, `../src/api.ts`.
- Each word keeps the letters that the speech model gave it, so `getUserName` stays as it is.
- The model ships inside the app. The app makes no new network request.

## Non-goals

- No grammar correction. The words stay the same.
- No change to which speech models exist or how they download.

## Anti-goals

- A dictation that comes out worse than the speech model gave it. When the punctuation model cannot run, or its output does not line up with the words, the text stays as the speech model gave it.

## Approach

Three sources were considered for the model files:

- A Hugging Face mirror of a personal account. It fits the download code that exists, but the files are gone if the account removes them.
- The official archive of the sherpa-onnx GitHub release, downloaded by the app. It adds an archive library and a 30 MB download for 7.6 MB of files.
- The official archive, unpacked at build time and shipped inside the app. The owner chose this one: no download at run time and no mirror.

The model is `sherpa-onnx-online-punct-en-2024-08-06`, its int8 file (7.5 MB) and its `bpe.vocab` (150 KB). In a test it took 2 to 4 ms for a sentence.

## Design

- `scripts/fetch-punctuation-model.sh` downloads the official archive, checks its SHA-256 sum, and puts `model.int8.onnx` and `bpe.vocab` in `apps/desktop/resources/punctuation/`, which git ignores. It does nothing when the files are there with the right sums. `make dist`, `make dev` and `make start` run it first. electron-builder copies the folder into the resources of the app.
- The main process sends the folder of the punctuation model with each load to the speech process: `process.resourcesPath/punctuation` in a packaged app, the folder in the checkout otherwise.
- The speech process loads the punctuation model with the speech model. When its files are missing, it runs without it and dictation works as before.
- After the decode, the speech process takes the punctuation off the end of each word and gives the model the words in lower case. The model gives lower case words better punctuation, but its capital letters are not reliable: in tests it wrote `.GITIGNORE` and `Fetchuser`. So the app takes only the punctuation mark after each word from the model. A word that starts a sentence gets a capital first letter. A word that had a capital only because a removed period came before it gets a small one, unless the model wrote it with a capital, as it does for names. The text ends with a period when the model gave no end mark.
- When the model gives a different number of words, the text stays as the speech model gave it.
