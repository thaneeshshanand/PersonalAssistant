# Listening: on-device speech to text inside the app

Status: built 23 Nov 2026 (whisper-medium chosen; D-102 to D-106). Not yet checked by ear; see "Checking it by ear" below and the roadmap. Written 20 Nov 2026 for whoever builds it. Read [CLAUDE.md](../CLAUDE.md) first. This follows [voice.md](voice.md), which is built. Hands-free, described here, was removed on 28 Nov 2026 (D-126); the microphone button stays.

## What the owner asked for

macOS Dictation mis-hears too much. The owner chose, when asked: a Whisper model running on this Mac inside the app, knowing that it replaces D-078. Turned down: cloud transcription (voice leaves the Mac) and a separate dictation app (third party on the microphone, no hands-free).

## The shape

```
chat window            main process              listening window (hidden)
 mic button    --->   host.listen.start   --->   microphone, model
 message box   <---   text only, checked  <---   what was heard
```

- A second, hidden window does the listening. It is the only thing ever granted the microphone, and only sound, never the camera.
- It loads one fixed page from the app's own files. It never shows model output, files, calendar text or anything else from outside, and it has its own session, kept apart from the chat window's.
- Sound never leaves it. What comes out is text, which the main process checks (a string, the same 8000 limit as a message) before passing it to the chat window, where it lands in the message box.
- The chat window is still refused the microphone. The existing app test "refuses the microphone to the page" must pass unchanged.
- The listening window does not exist until "Listen in the app" is switched on in Settings, Voice. It starts off.
- The model ships with the app. The app never downloads anything.

## Rules this feature must keep

1. Only the listening window can be granted the microphone. Every other permission is refused to it, and every permission is still refused to the chat window.
2. The listening window has no Node access, no network, no inline scripts or styles and cannot navigate, like the chat window. Its content policy may differ only by what the model needs to run (see step 1), and by nothing else.
3. Only text crosses out of the listening window. Never sound.
4. What is heard is put in the message box. It is never an approval. Approvals stay a click, and hands-free stops when one is waiting (D-101 keeps holding).
5. The agent cannot start or stop listening or change its settings. These are host requests and host settings, never tools.
6. Listening starts only while the app's window is visible and in front, the way `main/dictation.ts` checks today, and the screen shows that it is listening.
7. The chat window's bridge still has exactly `request` and `onEvent`. The listening window gets its own preload with its own small bridge.
8. No new outside address at run time. The core, the gateway, the tools and the engines do not change.

## What exists today

- `apps/desktop/src/main/security.ts`: the chat session, its content policy, the deny-all permission handlers, the `app://` handler.
- `apps/desktop/src/main/dictation.ts` and `host.dictation.start` in `packages/protocol/src/api.ts` and `main/host-settings.ts`: how hands-free starts Dictation today.
- `apps/desktop/src/renderer/src/lib/useHandsFree.ts`: the hands-free loop (read the reply, start listening, send after a pause and a countdown, the ways it ends).
- `apps/desktop/src/renderer/src/lib/speech.ts`, `speakable.ts`: reading replies. Unchanged.
- Voice settings: `host.settings.setSpeech`, `main/preferences.ts`, Settings, Voice in `components/AccountSettings.tsx`.
- `apps/desktop/electron.vite.config.ts`: one renderer entry and one preload entry today.
- `apps/desktop/scripts/verify-package.mjs`: "entitlements are the minimum" allows two entitlements; "nothing unexpected in the bundle" allows five things in Resources and only `.node` files outside the archive.
- `apps/desktop/resources/entitlements.mac.plist`, `electron-builder.yml` (`extendInfo`, `extraResources`).

## Steps

### 1. Choose how Whisper runs, by measuring (throwaway, commit nothing)

Check the current documentation of whatever you try; do not rely on memory for library options or model sizes.

Try first: Whisper in the listening window itself, on the Mac's graphics chip, through `@huggingface/transformers` (WebGPU). No native code is added, so D-011 and D-083 stand. Find out exactly what the content policy must allow for it (expect `'wasm-unsafe-eval'` in `script-src` and `worker-src 'self'`), that it can be told to load the model and its own runtime files only from the app's files with remote loading off, and that it works in a hidden window (`backgroundThrottling: false`).

Fallback: whisper.cpp as a native module with Metal, in its own process, fed sound from the listening window. Faster, but it adds a native library and sound crosses a process boundary. Use it only if the first cannot meet the bar, and tell the owner first.

Measure with the owner's own voice, on sentences with names, dates and times, against Dictation:

- time from end of speech to text, for a ten-second sentence (aim: under two seconds);
- how many words are wrong;
- for two or three model sizes (a small one, a middle one, large-v3-turbo), the size on disk and memory used.

Bring the owner the numbers and let them pick the model. Record the choice and the numbers in the decision.

### 2. The listening window and a microphone button

Near the boundary: plan, commit, `/security-review` on the unpushed commit, push only when clean.

Main process:

- New `main/listening.ts`: creates the hidden window on first use, in its own in-memory session, serving one page from the app's files under its own policy. Permission handlers for that session allow only the microphone, only for that page's top frame, and refuse the rest. `lockDownWebContents` already covers navigation and new windows; requests to anywhere but the app's files are cancelled as in the chat session.
- Before the first start, ask macOS for the microphone (`systemPreferences.askForMediaAccess('microphone')`). A refusal becomes a plain message in the chat window saying where to allow it.
- A separate preload for the listening window: start, stop, and "heard this text". The main process checks every message from it and accepts them only from that window.
- `hostApi`: `host.listen.start` and `host.listen.stop`, no parameters, refused unless listening is switched on and the app's window is visible and in front. What was heard goes to the chat window as a host event (text only), added to the `events` list with a strict shape, beside `host.navigate`.
- Settings: `listenInApp: boolean` (off at first) and `listenLanguage` (bounded string), through the existing speech settings path and `preferences.json`.

Listening window page (new renderer entry in `electron.vite.config.ts`):

- Capture sound, cut it at the end of speech, run the model, send the text. Detect the end of speech with a small pure function over loudness frames (no dependency), so it can have unit tests.
- Release the microphone when stopped, so the macOS orange dot goes out.

Chat window:

- A microphone button in the composer, shown only when listening is switched on. Click to start, click or Escape to stop. A plain "Listening" mark while it is on. What was heard is added to the message box; nothing is sent by itself outside hands-free.
- Settings, Voice: "Listen in the app" checkbox and the language. One line saying the sound stays on this Mac.
- Drawing in `components/Sketch.tsx`, classes in `styles.css`, no bold, no arrow or tick characters.

The model:

- Not in git. A script (`npm run speech:model`) fetches it at build time from one fixed address into `apps/desktop/resources/speech-model/` and checks a pinned SHA-256 for every file. The address and hashes live in one file.
- Packaged through `extraResources`. Served only to the listening session.

Packaging:

- `entitlements.mac.plist`: add `com.apple.security.device.audio-input`.
- `electron-builder.yml` `extendInfo`: `NSMicrophoneUsageDescription` with a true sentence ("So you can talk to the assistant. The sound is turned into text on this Mac and is not kept or sent anywhere.").
- `verify-package.mjs`: the allowed entitlements become exactly three; Resources gains exactly `speech-model`, whose files must match the pinned hashes; the usage sentence must be present. These checks change to match a recorded decision; they are tightened to the new exact set, not loosened.

### 3. Hands-free moves to listening

- `useHandsFree.ts`: after the reply has been read, call `host.listen.start` instead of `host.dictation.start`. The end of speech now comes from the listening window, so the two-second "stood still" guess can go; keep the visible countdown before sending, and every way hands-free ends today.
- Remove `host.dictation.start`, `main/dictation.ts` and its test stand-in. The dictation key still works as a system feature, with no help from the app.
- If listening is switched off, hands-free is not offered.

### 4. Tests

App tests in `apps/desktop/tests/e2e/launch.test.ts`. The real model is not in git, so app tests use a stand-in in the existing style (`ASSISTANT_E2E_LISTEN_FILE`, honoured only from source: the listening window "hears" the lines in that file). Names state what holds:

- refuses the microphone to the page (existing, unchanged)
- gives the listening window the microphone and nothing else
- keeps the listening window off the network and unable to navigate
- gives the listening window no Node or Electron access
- does not open the listening window until listening is switched on
- refuses to listen while the window is not in front
- passes on text only, and refuses anything else from the listening window
- keeps the listening window's requests closed to the chat page
- puts what was heard in the message box and sends nothing by itself
- listens again only after the reply has been spoken
- stops hands-free when an approval is waiting
- does not treat a heard yes as an approval
- stops listening when the assistant is paused

Unit tests for the end-of-speech function. A local-only check (`npm run speech:check`, not on GitHub) plays a known recording through the real model using Chromium's fake microphone and compares the text.

Existing guards pass unchanged, above all the chat bridge having exactly `['onEvent', 'request']`, the strict content policy for the chat window, and "keeps every host port closed to the page".

### 5. Documents, in the same commits

- `docs/DECISIONS.md`. Entries are replaced, never deleted:
  - Replaces D-078: the chat window is as before; a second, hidden window that shows nothing may be granted the microphone alone and passes out only text. Why, and what was turned down.
  - Replaces the listening half of D-098 and all of D-100: listening is Whisper on this Mac; the numbers from step 1; the model and its licence.
  - The new dependency, fixed to an exact version, and the model's address and hashes (a dependency is a decision).
  - D-083 if anything new sits outside the checksummed archive.
  - D-101 updated: end of speech is heard, not guessed.
- `docs/SECURITY.md`: the listening window and its limits. Known limits to add: any voice the microphone picks up is taken as yours, so a recording nearby can put words in the message box, and in hands-free they are sent after the countdown (approvals still ask); a taken-over chat page could start listening while the app is in front, and macOS shows the orange dot; the model is a large file trusted by its hash.
- `CLAUDE.md`, rules table: a row for "only the listening window is granted the microphone; it shows nothing and passes out only text", beside its guards.
- `README.md`, `docs/ARCHITECTURE.md` (the second window, the new entry, the model script), `docs/ROADMAP.md` (built ahead of "Not yet proven" at the owner's request; "listening in the installed app" is not yet proven).

## Commits

1. The listening window, the microphone button, settings, packaging, tests, documents. Security review before the push.
2. Hands-free on listening, Dictation start removed, tests, documents. Security review before the push.

Before each: `npm run typecheck && npm test && npm run test:e2e`, then `npm run screens` and `npm run screens -- 880x560` and look at both looks. Then `npm run package && npm run package:verify`. Then `git push origin main`.

## Checking it by ear

In `npm run dev` (data in `PersonalAssistant-dev`):

1. Switch on Listen in the app. macOS asks for the microphone once.
2. Click the microphone, say a sentence with a name, a date and a time. Read what landed in the box.
3. Hands-free for three turns without the keyboard.
4. Ask for something that needs approval. Hands-free stops; saying "yes" does nothing.
5. Switch listening off. The button goes, the orange dot stays out, and the dictation key still types.
6. Install the packaged app and repeat 1 and 2 there; the installed app asks for the microphone under its own name.
