# Voice: talk to the assistant, hear it reply

Status: built on 20 Nov 2026 (D-098 to D-101). Reading replies aloud stands as built. Listening through macOS Dictation and the Dictation-driven hands-free were replaced on 23 Nov 2026 by listening in the app ([listening.md](listening.md), D-102 to D-106), so what this page says about D-078 and about starting Dictation is history. Not yet checked by ear end to end; see "Checking it by ear". Written 20 Nov 2026 for whoever builds it. Read [CLAUDE.md](../CLAUDE.md) first; its rules apply to every step here. Hands-free was removed altogether on 28 Nov 2026 (D-126).

## What the owner asked for

To speak to the assistant and have it answer aloud. The owner chose, when asked:

| Question | Choice |
|---|---|
| How speech becomes text | macOS Dictation. The system listens and types into the message box. The app never gets the microphone. |
| The voice for replies | The Mac's own voices, on-device, no network. |
| How an exchange goes | Speak, then send. After the first send, a button turns on hands-free: the reply is spoken, then listening starts again by itself. |

Turned down: an on-device speech model inside the app, cloud transcription, a cloud voice. Each would need the microphone in the window, which D-078 refuses. Do not reach for any of them without asking the owner.

## Why this shape

- D-078 stays in force: the window is never granted the microphone or any other permission.
- D-011 stays in force: no Swift, no native helper.
- No new entitlement, dependency, outside address, capability or tool. `npm run package:verify` must pass untouched.
- Voice is presentation in the Mac app. `packages/core`, the gateway, the tools and the engines do not change. The only change outside `apps/desktop` is the host-only list in `packages/protocol/src/api.ts`.

The roadmap says to work down "Not yet proven" before adding features. This is built ahead of that list at the owner's request; say so in the ROADMAP entry.

## Rules this feature must keep

1. The window still cannot be granted the microphone. No test pins this today; add one.
2. A spoken word never answers an approval. Dictation only types into the message box. Approvals stay a click. When an approval is requested, hands-free stops.
3. The bridge still exposes exactly `request` and `onEvent` (app test "gives the page no Node or Electron access").
4. The agent cannot switch voice on or off or start listening. These are host settings and host requests, never tools.
5. No network. The content policy in `apps/desktop/src/main/security.ts` and `resources/entitlements.mac.plist` are not edited.
6. Only the assistant's reply text is spoken. Never tool titles, approval text or anything the user did not ask to hear.

## What is known and what is not

Known from reading the code (20 Nov 2026):

- Permission handlers deny everything: `apps/desktop/src/main/security.ts:91-93`.
- The production content policy has no `media-src`; nothing here needs one.
- The page sends requests through `window.assistant.request`; `ipc.ts:27-31` accepts them only from the app's own top-level page. Methods in `hostApi` are answered by the main process (`ipc.ts:37-44`).
- Reply text streams as `chat.event` with types `turn_started`, `route_changed`, `text_delta`, `tool_started`, `tool_finished`, `turn_finished`. The handler is `apps/desktop/src/renderer/src/pages/ChatPage.tsx:64-126`. `route_changed` with `restarted` resets the live text.
- App settings follow D-079: schema `HostSettings` and methods in `hostApi` (`packages/protocol/src/api.ts:407-427`), handler `apps/desktop/src/main/host-settings.ts`, stored in `userData/preferences.json` by `main/appearance.ts` (temp file, rename, mode 0600), shown by `AppSettings` in `renderer/src/components/AccountSettings.tsx:97-170`.
- The app menu is built in `apps/desktop/src/main/menu.ts` and already has an Edit menu with the standard roles.
- Stand-ins for Mac features in app tests are environment switches honoured only when unpackaged, for example `ASSISTANT_E2E_PICK_FILE` and `ASSISTANT_E2E_NOTICES_FILE` in `main/index.ts`.

Not yet seen working. Prove both in step 1 before building on them:

- That `window.speechSynthesis` speaks and lists the system voices in this sandboxed window with every permission denied.
- That the main process can start Dictation with `Menu.sendActionToFirstResponder('startDictation:')` while the message box has focus, and that the words land in the textarea.

## Steps

### 1. Prove the two unknowns

Throwaway work in `npm run dev`; commit nothing from it.

- In the window: `speechSynthesis.getVoices()` returns voices and `speechSynthesis.speak(new SpeechSynthesisUtterance('hello'))` is audible. Note that voices can arrive late (`voiceschanged`).
- In the main process, with the message box focused: `Menu.sendActionToFirstResponder('startDictation:')` starts Dictation. Dictation must be switched on in System Settings, Keyboard.

If speaking fails: stop and tell the owner. The fallback would be a host port that speaks from the main process, which is a different design.

If starting Dictation fails: build steps 2 and 3 only, and tell the owner that hands-free needs either a different trigger or an in-app microphone, which replaces D-078 and is the owner's call.

### 2. Speak replies

New file `apps/desktop/src/renderer/src/lib/speech.ts`:

- A pure function from reply markdown to speakable sentences. It drops fenced code, inline code marks, link addresses, list marks, heading marks and table pipes. It takes text in pieces, since replies stream, and holds back an unfinished sentence.
- A speaker: queue sentences, `cancel()`, a callback when it goes idle, the chosen voice and rate.

In `ChatPage.tsx`, inside the existing `chat.event` handler:

| Event | Speech |
|---|---|
| `text_delta` | Feed the text. Speak each sentence as it completes. |
| `route_changed` with `restarted` | Cancel and clear, as the text is cleared. |
| `turn_finished` | Speak what is left. |
| `chat.cancel`, `core.failed`, `agent.paused` | Cancel. |

Add a stop-speaking button beside Send while speech is playing. Escape also stops it. Drawings go in `components/Sketch.tsx`, styling is classes in `styles.css`. One weight, no bold, no arrow or tick characters.

### 3. Voice settings

- `packages/protocol/src/api.ts`: extend `HostSettings` with `speakReplies: boolean` (default off), `voice: string | null` (bounded length) and `speechRate` (bounded number). Add `host.settings.setSpeech` with a strict shape.
- `apps/desktop/src/main/host-settings.ts` and the store beside `main/appearance.ts`: keep them in `preferences.json` the same way. Write only keys that have been set. The existing settings test pins the exact contents of that file for appearance and must pass unchanged.
- `AppSettings`: a "Speak replies" checkbox, a voice list filled from `speechSynthesis.getVoices()`, a speed control and a "Try it" button. One plain line on talking: use the dictation key or Edit, Start Dictation, and where to switch Dictation on.
- An unknown or missing voice falls back to the system default without an error.

### 4. Hands-free

This touches the main process and the host list, so it is near the boundary: plan, commit, run `/security-review` on the unpushed commit, push only when clean.

- `hostApi`: `host.dictation.start`, no parameters. The main process starts Dictation only when the app's window is focused. Add a stand-in for app tests in the existing style (`ASSISTANT_E2E_DICTATION_FILE`, unpackaged only) that records each call and starts nothing.
- `ChatPage.tsx`: a hands-free switch that appears once a message has been sent in the conversation. While it is on:
  1. The reply is spoken, whatever the "Speak replies" setting says.
  2. When the speaker goes idle, focus the message box and call `host.dictation.start`. Never listen while speaking, so the assistant does not hear itself.
  3. When dictated text has not changed for about two seconds, show a short visible countdown, then send. Typing or Escape cancels the send.
- Hands-free turns off on any of: the switch, Escape, `approval.requested`, `agent.paused`, the window losing focus, about thirty seconds with no words.
- It is off at every start of the app. It is not a stored setting.

### 5. Tests

In `apps/desktop/tests/e2e/launch.test.ts`. Tests cannot hear, so wrap `speechSynthesis.speak` in the page and read what was queued. Names state what holds:

- refuses the microphone to the page
- speaks a reply when speaking is switched on
- stays silent when speaking is switched off
- does not speak code or link addresses
- stops speaking when the reply is stopped
- keeps the voice settings across a restart
- listens again only after the reply has been spoken
- stops hands-free when an approval is waiting
- does not treat a dictated yes as an approval
- refuses to start dictation for a page that is not the app's own

The existing guards must pass unchanged, above all the bridge having exactly `['onEvent', 'request']`, the strict content policy, and "keeps every host port closed to the page". If the scripted engine (`packages/core/src/engines/fake.ts`) needs a longer reply with code and a link in it, add one line there.

Put the pure sentence function where it can have unit tests if the app has a place for them; otherwise cover it through the app tests above.

### 6. Documents, in the same commits as the code

- `docs/DECISIONS.md`, new entries:
  - Voice uses macOS Dictation and the Mac's own voices. Why: D-078 and D-011 stay in force, with no entitlement, dependency or outside address. Instead of: an in-app model or a cloud service.
  - The app may start Dictation but never holds the microphone.
  - Speech never answers an approval, and hands-free stops when one is waiting.
  - Voice settings are app settings (D-079); hands-free is never stored.
- `docs/SECURITY.md`: what is spoken and what is not. Known limits: a spoken reply is heard by anyone nearby, calendar and file content included; where Dictation processes sound is decided by macOS and the owner's Dictation settings, not by this app; hands-free sends after a pause, so a mis-heard sentence can be sent.
- `README.md`: the feature and how to switch Dictation on.
- `docs/ARCHITECTURE.md`: `lib/speech.ts` and the host request, in "where to add things" if it fits.
- `docs/ROADMAP.md`: voice built ahead of "Not yet proven" at the owner's request; add "voice in the installed app" to not yet proven.

Do not edit `docs/PLAN.md`.

## Commits

1. Speak replies, settings, their tests and documents.
2. Hands-free, its tests and documents, with the security review before the push.

Before each commit:

```bash
npm run typecheck && npm test && npm run test:e2e
```

Then `npm run screens` and `npm run screens -- 880x560`, and look at both looks in `test-results/`. After the second commit also run `npm run package && npm run package:verify`; the entitlement and bundle checks must pass without being changed. Then `git push origin main`.

## Checking it by ear

In `npm run dev`, which uses `PersonalAssistant-dev` and never the real data folder:

1. Switch on Speak replies, ask a question, listen. Try a reply with a code block and a link.
2. Press the dictation key, speak, send.
3. Turn on hands-free and hold three turns without touching the keyboard.
4. Ask for something that needs approval. Hands-free stops, and saying "yes" does nothing.
5. Stop a reply mid-sentence. The voice stops with it.
