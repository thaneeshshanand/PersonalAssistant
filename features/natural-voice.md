# Natural voice: a voice model inside the app reads replies

Status: built 23 Nov 2026 (D-107, D-108). Written 23 Nov 2026 for whoever builds it. Read [CLAUDE.md](../CLAUDE.md) first. This follows [voice.md](voice.md) and [listening.md](listening.md), which are built; the listening window is the pattern to copy. Hands-free, mentioned here, was removed on 28 Nov 2026 (D-126).

## What the owner asked for

The Mac's own voices sound mechanical. The owner was offered four routes and chose, when asked: a neural voice model shipped with the app and run on this Mac, the way listening runs Whisper. Turned down: only switching to the Mac's Premium voices (no new power, but less natural), and a cloud voice (every reply's text would leave the Mac).

D-098 turned a voice model down for reading replies and said to ask the owner first. The owner has now chosen it, so a new decision replaces the reading half of D-098. Nothing is decided yet about the three costs below; they are the owner's to accept when step 1 reports.

## What the owner still has to accept

1. **A licence to note.** The model needs text turned into phonemes. The only practical way inside a page is `phonemizer` 1.2.1, an Apache-2.0 wrapper that carries eSpeak NG compiled to WebAssembly, and eSpeak NG is GPL-3.0. That matters if the app is ever given to others. Record it in the decision.
2. **Size.** The app grows by about 90 to 330 MB, depending on which model file step 1 picks, plus about 0.5 MB for each voice.
3. **English only at first** (American and British voices). Replies in other languages keep using the Mac voices.

## The shape

```
chat window              main process               speaking window (hidden)
 reply sentences  --->   host.speak.say    --->     phonemes, model, sound out
 "speaking" state <---   state only, checked <---   started, finished, problem
```

- A third, hidden window does the speaking. It is given nothing: no microphone, no network, no permission of any kind. It loads one fixed page from the app's own files and has a session of its own.
- It is a separate window from the listening window on purpose. Reply text is model output, which is untrusted, and it must never enter the page that holds the microphone.
- Text goes in and sound comes out of the Mac's speakers. The only thing that crosses back is a small state: speaking or not, and whether there was a problem. Never text, never sound.
- The chat window is unchanged: no new permission, no network, the same content policy. It hands sentences to the host exactly as it hands them to `speechSynthesis` today.
- The Mac voices stay, as the other choice in Settings and as the fallback when the model cannot speak.
- The speaking window does not exist until Natural voice is chosen and something is first said. It closes when Natural voice is switched off or after a while unused, which frees the model's memory.
- The model ships with the app. The app never downloads anything.

## Rules this feature must keep

1. Every permission is refused to the speaking window, and still to the chat window. Only the listening window can be granted the microphone, as now.
2. The speaking window has no Node access, no network, no inline scripts or styles and cannot navigate. Its content policy is the listening window's (`LISTEN_CSP`) and differs by nothing unless step 1 shows a need, which is then a decision.
3. Only a state crosses out of the speaking window, parsed strictly, from a sender checked the way `isListeningPage` checks.
4. Only the reply's own words are read. Tool titles and approvals never are. `speakable.ts` stays the one place that decides what is said.
5. The agent cannot make the app speak, stop it or change voice settings. These are host requests and host settings, never tools.
6. Speaking stops at once on everything that stops it today: the Stop speaking button, Escape, stopping the reply, pausing the assistant, a new turn, a restarted route, an unfinished reply, a failed core.
7. Hands-free listens again only after the reply has been spoken, so the assistant does not hear itself (D-106). This must hold for the natural voice too.
8. The chat window's bridge still has exactly `request` and `onEvent`. The speaking window gets its own preload with its own small bridge.
9. No new outside address at run time. The core, the gateway, the tools and the engines do not change. The core and protocol still import nothing from Electron.
10. Speak replies stays off until switched on, and Natural voice is a choice the owner makes in Settings; the default stays the Mac voices.

## What exists today

- `apps/desktop/src/renderer/src/lib/speech.ts`: `Speaker` (`say`, `cancel`, `speaking`, `subscribe`), one utterance per sentence, `useSpeaking`, `useVoices`, the settings cache.
- `apps/desktop/src/renderer/src/lib/speakable.ts`: what is read (no code, no link addresses), sentence by sentence as the reply streams.
- `apps/desktop/src/renderer/src/pages/ChatPage.tsx`: calls `speaker.say` on `text_delta` and `turn_finished`; `stopSpeaking` and `silence`; passes `busy: live !== null || speaking` to `useHandsFree`.
- `apps/desktop/src/main/listening.ts`: the whole pattern. The session and its `app://` handler, model files served only by manifest name after `checkModel`, `onBeforeRequest`, the permission handlers, the hidden window's options, the sender check, idle close, the test stand-in honoured only when not packaged.
- `apps/desktop/src/preload/listen.ts`, `apps/desktop/src/listen/main.ts`, `apps/desktop/listen.vite.config.mts` (the `speechRuntime` plugin, `assetsInlineLimit: 0`).
- `apps/desktop/speech-model.json`, `apps/desktop/scripts/speech-model.mjs` (https only, a fixed host list, redirects followed by hand, size and SHA-256 checked, `sha256Of` exported).
- `apps/desktop/electron-builder.yml` (`extraResources`), `apps/desktop/scripts/verify-package.mjs` ("the speech model is exactly the pinned files"; "nothing unexpected in the bundle" lists what may be in Resources).
- `packages/protocol/src/api.ts`: `SpeechSettings`, `host.settings.setSpeech`, `host.listen.*`. `apps/desktop/src/main/host-settings.ts`, `preferences.ts`.
- `VoiceSettings` in `apps/desktop/src/renderer/src/components/AccountSettings.tsx`.
- Pinned already: `@huggingface/transformers` 4.3.2, which brings `onnxruntime-web` 1.31.0-dev.20260914-8d85527a0 (D-104).

## The model

- `onnx-community/Kokoro-82M-v1.0-ONNX`, Apache-2.0, at revision `1939ad2a8e416c0acfeecc08a694d14ef25f2231`. Checked on 23 Nov 2026.
- Files needed: `config.json` (44 bytes), `tokenizer.json` (3497), `tokenizer_config.json` (113), one file from `onnx/`, and the chosen `voices/*.bin` (522240 bytes each).
- The `onnx/` candidates: `model_quantized.onnx` (92 MB), `model_q8f16.onnx` (86 MB), `model_fp16.onnx` (163 MB), `model.onnx` (326 MB). Step 1 picks one.
- Voices proposed to ship: `af_heart`, `af_bella`, `am_michael`, `am_fenrir`, `bf_emma`, `bm_george`. The owner picks by ear in step 1.
- Do not use `kokoro-js` (1.2.1). It asks for the speech library at `^3.5.1` where the app pins 4.3.2, and it is believed to fetch voice files from huggingface.co when run in a page. Its glue is small: phonemes, the tokenizer, the voice's style vector for the length of the input, the model call. Write that here, reading only the app's own files. Confirm the fetch by reading its source before saying so in the decision.

## Step 1: prove it first

Build nothing permanent until this passes. A throwaway page built like the listening page (`env.allowRemoteModels = false`, local paths, no browser or wasm cache) and served under `LISTEN_CSP`:

1. Does `@huggingface/transformers` 4.3.2 load and run this model from local files? This was not checked when the brief was written. If it does not: try `onnxruntime-web` directly (it is already pinned), and if that fails stop and tell the owner; a different model is their call.
2. Does `phonemizer` run under `script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'`, with nothing inline and no request outside the page?
3. Which model file? Measure the time to first sound for a sentence of about fifteen words, on WebAssembly and on WebGPU, and have the owner listen. Take the smallest that sounds right and starts within about a second.
4. Does sound play from a hidden window (`autoplayPolicy: 'no-user-gesture-required'`, `backgroundThrottling: false`)?
5. Does it sound right at the four speeds in Settings (0.8, 1, 1.25, 1.5), using the model's own speed input?

Write what was measured into this file, then the decisions, then build.

### What step 1 measured (23 Nov 2026, Apple M2 Pro, macOS 26.6, Electron 45.4.1)

A throwaway hidden window, sandboxed, its own in-memory session, every permission refused, `onBeforeRequest` cancelling anything not under `app://speak/`, every file served with `LISTEN_CSP`. The sentence: "Your dentist appointment is on Thursday at half past three, so leave a little early." (15 words, 88 tokens, 5.3 seconds of speech), voice `af_heart`.

1. **The library runs it.** `@huggingface/transformers` 4.3.2 loads `StyleTextToSpeech2Model` and `AutoTokenizer` from the app's own files with `env.allowRemoteModels = false`. `onnxruntime-web` directly was not needed. The library has no `q8f16` data type; that file was loaded by name.
2. **The phonemizer fits the policy.** `phonemizer` 1.2.1 is eSpeak NG compiled to plain JavaScript (Emscripten's wasm2js), its data built in, so it needs not even `'wasm-unsafe-eval'`. It has no dependencies and no install scripts. Under `LISTEN_CSP` there was no refused script, no policy report and no request outside the page. Its XMLHttpRequest code is Emscripten's lazy-file loader, never reached. Phonemes for the sentence took 73 to 82 ms.
3. **The model file.** Time to make the 5.3 seconds of speech, after the model was loaded, and whether what came out was sound:

   | File | Size | WebAssembly | WebGPU |
   |---|---|---|---|
   | `model_quantized.onnx` | 92 MB | 10.3 s, sound | 11.2 s, then 9.7 s, sound |
   | `model_q8f16.onnx` | 86 MB | 10.1 s, sound | 87 s, 50 seconds of silence |
   | `model_fp16.onnx` | 163 MB | 7.6 s, sound | 0.95 s, then 0.48 s, but only silence |
   | `model.onnx` | 326 MB | not measured | 2.2 s, then 1.8 s, sound |

   A correction: the first report took `model_fp16.onnx` on WebGPU as the answer from its time alone. Its output was all zeros, so the voice clips first sent for listening were silent. Every clip is now checked for its loudness, and `npm run speech:check` fails on silence. WebAssembly runs on one thread here (no cross-origin isolation), slower than speech, so it is out. Only `model.onnx`, full precision, on WebGPU makes sound fast enough: a sentence of 15 words in about 1.8 s, three times faster than it is spoken, so the next sentence is ready before the one playing ends. Loading it takes about 1.2 s; a cold start with a short first sentence ("Sure, I can do that.") took 1.45 s. In the app, a reply's first sound came 1.4 s after sending, with the model already loaded. The app grows by about 330 MB (the model and six voices). The owner accepted this and listened again to the real clips.
4. **Sound plays from the hidden window** with `autoplayPolicy: 'no-user-gesture-required'` and `backgroundThrottling: false`: the `AudioContext` ran, and 5.35 s of sound ended after 5.46 s. The page asked for two permission checks (`background-sync`, `media`, from the audio output); both were refused and sound played anyway, so every permission can stay refused.
5. **Speeds.** The model's own speed input gives 6.65 s, 5.3 s, 4.63 s and 3.4 s at 0.8, 1, 1.25 and 1.5, all with sound.
6. **Heard back.** `npm run speech:check` has the natural voice read a reply in the app, copies the sound it played out of the speaking window, and plays that to the listening model: all of 'Added "call Priya on Thursday afternoon" to your list.' was heard.

`kokoro-js` 1.2.1 was read (its published `dist/kokoro.js`, and its source on GitHub): in a page it fetches each voice from `https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/<id>.bin` and keeps it in the Cache API, and it asks for `@huggingface/transformers` `^3.5.1`. Not used. The tokenizer is one character per token, wrapped in `$` (id 0); the style is row `min(max(tokens - 2, 0), 509)` of the voice's 510 by 256 floats; the output is `waveform`, 24000 samples a second.

## Step 2: the model, pinned and packaged

- `apps/desktop/voice-model.json`: a second manifest in the shape of `speech-model.json`: the source at the pinned revision, and the size and SHA-256 of every file.
- `apps/desktop/scripts/speech-model.mjs`: take a manifest and a target folder so one script fetches both. `npm run speech:model` fetches both. The host list, the redirects by hand and the checks do not change. It downloads to `resources/voice-model`, which is ignored by git.
- `apps/desktop/electron-builder.yml`: copy `resources/voice-model` to `voice-model`.
- `apps/desktop/scripts/verify-package.mjs`: a second "exactly the pinned files" check, and `voice-model` added to what may be in Resources. Entitlements do not change.

## Step 3: the speaking window

Plan before writing; this is the main process and the bridge.

- `apps/desktop/src/main/speaking.ts`, modelled on `listening.ts`. Move what both need (`ModelManifest`, `checkModel`, `within`, `sha256`, the file-serving handler) out of `listening.ts` into one shared file, so there is one copy. The listening tests must pass unchanged after the move.
- `app://speak/index.html`, an in-memory partition `assistant-speak`, the listening content policy, `onBeforeRequest` cancelling anything not under `app://speak/`, model files served only by manifest name and only after the hash check.
- Permission request, permission check and device handlers all refuse everything.
- Hidden, sandboxed, context isolated, no Node, navigation and redirects prevented. Closed after ten minutes unused, when Natural voice is switched off, and with the chat window.
- `apps/desktop/src/preload/speak.ts`: `onCommand` and `state`, nothing else.
- In: `speak:command`, either `{ kind: 'say', sentences, voice, rate }` or `{ kind: 'stop' }`. Out: `speak:state`.
- Pausing the assistant stops it, beside the existing `listening?.stop()` in `src/main/index.ts`.
- A stand-in for tests, honoured only when not packaged, as `ASSISTANT_E2E_LISTEN_FILE` is: it records what was asked to be said and stays "speaking" until told to finish. Tests then need no model and make no sound. Add it to what the installed app refuses if `startup-guard.ts` lists such switches.

The page, `apps/desktop/src/speak/` (`index.html`, `main.ts`, `phonemes.ts`), built by `speak.vite.config.mts` into `out/speak` as part of `build`:

- Loads the model once. For each sentence: phonemes, tokens, the voice's style, the model, then play through one `AudioContext`.
- Makes the next sentence while the current one plays, so there are no gaps.
- `stop` cuts the sound at once and drops what was waiting.
- Reports speaking when the first sentence is taken and not speaking when the last sound has ended, or at once on stop. A sentence the model cannot say is skipped; a model that cannot load reports a problem.

## Step 4: protocol and settings

`packages/protocol/src/api.ts`:

- `SpeechSettings` gains `speaker: 'mac' | 'model'`, `'mac'` at first, and `modelVoice`, one of the shipped voice names.
- `host.speak.say { sentences, rate }`: a bounded number of strings of bounded length. Refused unless `speaker` is `'model'`. The voice comes from the stored setting, not from the page, except for "Try it", which needs a way to try a voice before it is saved; decide how in the plan and keep it to the enum.
- `host.speak.stop`.
- Event `host.speak.state { speaking: boolean, problem: 'model' | null }`.

These go on the host-only list. `apps/desktop/src/main/host-settings.ts` and `preferences.ts` store and default the two settings and pass the requests to `speaking`.

## Step 5: the chat page

- `lib/speech.ts`: `Speaker` keeps its surface and gets two ways to speak. `'mac'` is today's code, untouched. `'model'` sends `host.speak.say` and takes `speaking` from `host.speak.state`. `ChatPage.tsx`, `speakable.ts` and `useHandsFree.ts` should then need no change; if they do, say why in the commit.
- If the model reports a problem, the reply is read by the Mac voice and Settings says why.
- `VoiceSettings`: a choice between Natural voice and Mac voices. The voice list shows the shipped voices or the Mac's. "Try it" works for both. The page text says the natural voice is a model that came with the app and runs on this Mac.
- Styling is classes in `styles.css`. One weight, no bold, no arrow or tick characters.

## Step 6: tests

App tests in `apps/desktop/tests/e2e/launch.test.ts`, beside `describe('voice')`, using the stand-in. Named as sentences:

- "speaks a reply with the natural voice when it is chosen": exactly the reply's sentences, no tool title.
- "stops the natural voice when asked, by the button or by Escape", and when the reply is stopped or the assistant paused.
- "never reads an approval with the natural voice".
- "listens again only after the natural voice has finished".
- "refuses every permission to the speaking window".
- "lets the speaking window reach nothing outside its page".
- "reads with the Mac voice when the voice model is missing".
- "accepts only speech settings of the right shape", extended for the two new settings.
- "refuses to speak with the model while the Mac voices are chosen".
- "keeps the voice settings across a restart", extended.

The existing Mac-voice tests stay as they are. "refuses the microphone to the page" and "still refuses the microphone to the chat page" must pass unchanged.

Unit tests in `apps/desktop/tests/unit`: the sentence queue (order, stop drops what waits, a failed sentence is skipped), phonemes for a few plain sentences, and `preferences.test.ts` for the new settings. `packages/protocol/tests/rpc.test.ts`: the shapes of the new requests and the event.

Checking it by ear: extend `npm run speech:check` so the real model speaks a sentence and the listening model hears the same words back. Then the owner listens: a long reply, a reply with code in it, a stop in the middle of a sentence, and a full hands-free round.

## Step 7: documents, in the same commits

- `docs/DECISIONS.md`:
  - A new entry, "A hidden speaking window reads replies with a voice model". It replaces the reading half of D-098. Update D-098's status line; do not delete the entry. Say what was turned down: the Mac's Premium voices alone, a cloud voice, speaking from the chat window (it would need `'wasm-unsafe-eval'` and file access in the page that shows untrusted text), and speaking from the listening window (untrusted text in the page with the microphone).
  - A new entry, "The voice model and the phonemizer are fixed": the revision and hashes, `phonemizer` at an exact version, the GPL-3.0 note, and why not `kokoro-js`.
  - D-105: the voice model also sits outside the checksummed archive.
- `docs/SECURITY.md`: the new window and what it is given. Known limit to add: a chat page that was taken over could make the app say words aloud, as it already could with the Mac voices.
- `docs/ARCHITECTURE.md`, `README.md`, and `docs/ROADMAP.md` ("the natural voice in the installed app, by ear" under Not yet proven).
- `CLAUDE.md`: a row in the rules table for the speaking window, beside its guarding tests.
- This file: the status line, and what step 1 measured.

## How the work goes

Follow CLAUDE.md. Commit each working step and push to main. Steps 2 to 4 touch the main process, the bridge and build settings: plan first, commit, run `/security-review` on the commit, and push only when it is clean. Before every commit:

```bash
npm run typecheck && npm test && npm run test:e2e
```

## Done when

1. `npm run speech:model` fetches both models, and a changed byte in either is refused.
2. The type check and all tests pass.
3. From `npm run dev`: Natural voice chosen, "Try it" speaks, a reply is spoken, Escape stops it mid-sentence, and hands-free does a full round without hearing itself.
4. `npm run screens` and `npm run screens -- 880x560` show Settings, Voice right in both looks.
5. `npm run package && npm run package:verify` passes: both models are exactly the pinned files, nothing unexpected is in the bundle, and the entitlements are unchanged.
6. The documents above are true.
