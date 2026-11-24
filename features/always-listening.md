# Always listening: a wake word, automatic sending, spoken confirmation

Status: not built. Written 23 Nov 2026 for whoever builds it. Read [CLAUDE.md](../CLAUDE.md) first. This follows [voice.md](voice.md), [listening.md](listening.md) and [natural-voice.md](natural-voice.md), which are built. It changes rules those three set, so read the "Decisions this replaces" section before writing anything.

## What the owner asked for

To work with the assistant by voice all the time:

- It listens whenever the app is running and wakes on a spoken name, like "Hey Siri". The name is to be decided later, so it must be a setting.
- When the owner speaks to it, the app moves to chat.
- What was said is sent without pressing Enter.
- Before it changes something, it says what it is about to do, for example "Adding buy milk to your todo list, please confirm", and the owner answers "yes" or "confirmed".

The owner was asked three things on 23 Nov 2026 and chose:

1. **A spoken yes confirms low-risk changes only.** Every spoken change is read back first. Anything riskier still needs a click. Turned down: no confirmation with a read-back afterwards (faster, how other assistants treat lists), and a spoken yes for every approval (a recording or a visitor could then approve a calendar delete or an invite).
2. **After a reply it keeps listening about 8 seconds** for a follow-up without the wake word. Silence returns it to waiting for the wake word.
3. **On waking while the window is hidden or behind other apps, nothing moves on screen.** The app only speaks. The chat section is selected, so chat is showing when the window is next opened. Anything that needs a click waits there.

## What the owner still has to accept

These are for step 1 to report on and the owner to accept before step 2 starts.

1. **Any voice the microphone picks up counts as the owner's, now all the time.** A recording, a video call or a visitor can say the wake word, ask for a low-risk change and confirm it. They cannot reach anything that asks for a click. Today this limit exists only while the owner has clicked hands-free on.
2. **The microphone is open whenever the app runs.** macOS shows its orange dot permanently. Nothing heard leaves the Mac, and nothing heard leaves the listening window unless it follows the wake word.
3. **Memory and battery.** A small speech model stays loaded and runs on every stretch of sound. Step 1 measures the cost.
4. **False wakes and missed wakes.** Step 1 measures both. If neither engine is good enough, stop and report.
5. **It cannot be interrupted by voice.** The microphone is off while the app speaks, so the wake word does nothing during a reply. Interrupting needs echo cancelling, which is left out.
6. **Several changes mean several confirmations.** "Add milk, eggs and bread" asks three times.
7. **English confirmation words at first.** In other listening languages a confirmation is a click until words are added.

## The shape

```
listening window (hidden)        main process                     chat window            core
 wake mode: small model   --->   voice session (state machine)
 drops all but wake text         waiting, request, replying,
 request: Whisper medium         follow-up, confirming
                                   heard text, send: true   --->  send() at once  --->   chat.send, spoken: true
                                                                                          a low-risk change now asks,
                                   approval.requested       <---------------------------  spokenAnswer: true
                                   speaks the checked title
                                   hears "yes" or "no"
                                   approvals.resolveSpoken  --------------------------->  refused unless spokenAnswer
```

The one rule for confirmation: **a spoken yes can only confirm something that would have run without asking had it been typed.** Voice adds a check and never removes one. Everything that asks today still asks for a click.

## Rules this feature must keep

1. Only the listening window is granted the microphone, sound only. The chat window and the speaking window are still refused everything.
2. The listening window still passes out only text and a state. It never sends an approval. Deciding that a heard word is a yes happens in the main process, against a fixed list.
3. In wake mode, no text leaves the listening window unless it follows the wake phrase. Everything else is dropped inside the page.
4. A spoken yes never answers a click-only approval. The app tests "does not treat a heard yes as an approval" and "stops hands-free when an approval is waiting" stay exactly as they are and keep guarding this. Do not weaken them.
5. The core decides which requests a spoken answer may resolve, not the app. `approvals.resolveSpoken` is refused unless the pending request is marked `spokenAnswer`.
6. The chat page cannot call `approvals.resolveSpoken`. It is not on the page's list of methods. The page gains no power from this feature.
7. Spoken is never looser than typed. For every input, the decision for a spoken turn is the same as or stricter than the typed one. This is a property in `policy.test.ts`.
8. The spoken confirmation is the request's `title`, built by `tool.describe` from the checked input. Never model prose. A click-only approval's content is never read.
9. Unanswered means refused. A spoken confirmation that hears nothing, or hears something else twice, is denied. The re-check after approval still runs.
10. Unattended work is unchanged: it never reaches the approval broker and never has a spoken turn.
11. The agent cannot start, stop or configure listening, and cannot resolve a confirmation. These are host requests, host settings and client requests, never tools.
12. Switching always listening on asks in a native macOS dialog from the main process, the way sharing a folder does, so a page that had been taken over cannot open the microphone for good. Switching it off needs no dialog.
13. Pause stops listening at once, as now. The menu bar shows whether the app is listening and can stop it.
14. The app listens again only after its last sound has ended, for replies and for confirmations, so it does not hear itself (D-106, D-107).
15. Voice never shows or focuses the window.
16. No new outside address at run time. The app downloads nothing. The core and protocol still import nothing from Electron.
17. Always listening is off until the owner switches it on.

## What exists today

All paths are under `apps/desktop` unless they start with `packages/`.

- **Listening window**: `src/main/listening.ts`. `start()` throws unless the chat window is visible and focused (around lines 226 and 264), and `watch()` stops on blur, hide and minimise (203 to 209). It closes after 10 minutes off. Messages out are `listen:heard` (a string) and `listen:state`; in is `listen:command` with start or stop. Main forwards `host.listen.heard { text }` and `host.listen.state` to the chat window.
- **Listening page**: `src/listen/main.ts` and `src/listen/endpoint.ts`. Whisper medium through `@huggingface/transformers` 4.3.2 on WebGPU, one whole stretch of speech at a time, not streaming. The `Endpointer` is a loudness threshold: a stretch ends after 1.2 s of quiet, shorter than 0.3 s is dropped, 25 s is the longest. Capture is raw, with echo and noise processing off (D-103).
- **Model files**: pinned in `speech-model.json`, fetched by `npm run speech:model`, re-hashed by `src/main/model-page.ts` once per run, checked by `scripts/verify-package.mjs`.
- **Hands-free**: `src/renderer/src/lib/useHandsFree.ts`, wired in `pages/ChatPage.tsx` (72 to 85). Starts from a click, only after a first message. Heard text goes into the draft, and a 3-second countdown sends it. It ends on Escape, blur, 30 s with no words, an approval being asked for, Pause, or listening stopping for any reason. It stops listening when a reply starts and listens again only once speaking has finished.
- **Speaking**: `src/main/speaking.ts`, `src/speak/main.ts`, and `src/renderer/src/lib/speech.ts` with `lib/speakable.ts`. The renderer decides what is read: only reply text reaches `speaker.say`. Main checks size and the saved voice, not content.
- **Views**: no router. `App.tsx` keeps the active section in state, and `ChatPage` stays mounted while another section shows. Main can switch section only through the `host.navigate` event, whose shape allows only `today` and `automations` (`packages/protocol/src/api.ts`, around line 457).
- **Background**: the app keeps running in the menu bar when its window is closed (`src/main/index.ts`: `window-all-closed` does nothing, closing hides, the tray has Open, Pause and Quit). There is no global shortcut.
- **Settings**: `SpeechSettings` in `packages/protocol/src/api.ts` (481 to 496), changed by `host.settings.setSpeech`, kept in `preferences.json` by `src/main/preferences.ts`, handled in `src/main/host-settings.ts`. The screen is `VoiceSettings` in `src/renderer/src/components/AccountSettings.tsx`.
- **Rules**: `packages/core/src/security/policy.ts`. `decide()` takes the tool's effect and base risk, the capability state, pause, and the run (`mode`, `tainted`, `writesSoFar`). Risk 1 or lower is allowed. `todo_add`, `reminder_set`, `birthday_add` and `memory_save` are write, risk 1, capability on Auto, so **a single spoken "add buy milk" runs today without asking.** A change asks when the capability is on Ask, after outside content was read, from the sixth change in one request, or at base risk 2 and up.
- **Gateway**: `packages/core/src/gateway/gateway.ts`. The ask is built at 298 to 311 from `tool.describe(input)`; for a todo the title is `Add todo "buy milk"` (`packages/core/src/tools/todos.ts`, 48 to 56). The independent check (`security/judge.ts`) runs on a change that is about to ask. After approval the rules are applied again (338 to 342).
- **Broker**: `packages/core/src/gateway/approvals.ts`. One timeout for all, five minutes. Only a client calling `approvals.resolve { id, decision }` approves; nothing records who answered or how.
- **Send**: `chat.send` in `packages/protocol/src/api.ts` (78 to 93) is strict and has no field for where a message came from. While an approval waits the turn is busy, so a second `chat.send` is refused: a spoken "yes" cannot arrive as a chat message.
- **Approval card**: `src/renderer/src/components/ApprovalCard.tsx`.

## The wake word

- The wake phrase is a setting, plain text, two to four words. Pick a working default such as "Hey Assistant"; the owner will rename it.
- First choice of engine: a small Whisper model (tiny or base) through the library already pinned. No new dependency, and the phrase can be anything. In wake mode it transcribes each short stretch the `Endpointer` cuts and the page compares the start of the text with the phrase, allowing for small mis-hearings.
- If the phrase matches and more words follow in the same stretch ("Hey Assistant, add buy milk"), the same audio goes to Whisper medium, the phrase is stripped and the rest is passed out as the request.
- If only the phrase was said, the page reports it. Main beeps (`shell.beep()`), the menu bar icon changes, and the next stretch within 8 seconds is the request.
- Whisper medium keeps its 10-minute idle unload to free about 2.3 GB. The small model stays loaded. The first request after idle is slower; its audio waits in the queue while the model loads.
- Fallback if step 1 rules the small Whisper out: openWakeWord. That is a new dependency and a decision, its ready-made models carry a non-commercial licence, and a custom name needs a trained model. Ask the owner before taking it.

## Step 1: prove it first

A throwaway measurement in the manner of `npm run speech:check`, on this Mac, before any product code. Report:

1. False wakes over an hour of ordinary talk and an hour of television or a podcast, for tiny and for base.
2. Missed wakes out of fifty tries at normal distance and across the room.
3. Processor and battery cost of wake mode left running, and memory with and without Whisper medium loaded.
4. The delay from the end of a request to its text, when medium is loaded and when it has to load.
5. Whether a hidden chat window still sends a message and still speaks, with the Mac voices and with the natural voice. If not, say what has to move to the main process.

Write the numbers into this file under a new heading, as natural-voice.md did. Then stop for the owner to accept the costs above and the engine.

## Step 2: the core

This is a boundary change: plan first, commit, run `/security-review` on the commit, push only when clean.

- `chat.send` gains an optional `spoken: boolean`. The turn carries it (`TurnContext`). A page that leaves it out gets today's behaviour, which is no looser.
- `policy.ts`: `run.spoken` is a new input. When the decision would be `allow` for anything that is not a read and the turn is spoken, the decision is `ask` and the result is marked `spokenAnswer: true`. An ask reached any other way is `spokenAnswer: false`.
- `ApprovalRequest` in `packages/protocol/src/schemas.ts` gains `spokenAnswer: boolean`.
- The broker takes a timeout per request. A spoken confirmation expires after 20 seconds. Expired is refused, as now.
- The independent check is skipped for a spoken confirmation. These changes ran unchecked before, so nothing is loosened, and a model call before every "please confirm" would be slow. Record this as a decision.
- New request `approvals.resolveSpoken { id, decision: 'approve' | 'deny' }`, strict. Refused unless the pending request has `spokenAnswer: true`. There is no "always". The rules are applied again after it, as for any approval. The activity log records that the answer was spoken.
- Update the scripted engine (`packages/core/src/engines/fake.ts`) and the conformance scenario.

## Step 3: the main process and the listening page

Also a boundary change: plan, commit, review, push.

- **Setting**: `alwaysListen` and `wakePhrase` in `SpeechSettings`. Setting `alwaysListen` to true shows the native dialog first; refusing it leaves the setting off.
- **Listening window**: with `alwaysListen` on, `start()` no longer needs the window in front and blur, hide and minimise no longer stop it. With it off, everything behaves as today. The idle close applies to Whisper medium only.
- **Listening page**: a wake mode beside the present one, switched by `listen:command`. Pin the small model's files, sizes and hashes in `speech-model.json`, extend `npm run speech:model`, the hash check and `scripts/verify-package.mjs`.
- **Voice session**: a small state machine in the main process, because the page's timers cannot be trusted while the window is hidden. States: waiting for the wake word, taking a request, replying, follow-up (8 seconds), confirming. It owns when the microphone is on, and keeps it off while anything is being spoken.
- **Confirming**: on `approval.requested` with `spokenAnswer: true` during a voice session, main has the request's `title` spoken, followed by "please confirm". When the sound ends it listens for one utterance. The whole utterance, trimmed and lower-cased, must equal a word on a short fixed list: "yes", "yes please", "confirm", "confirmed" to approve; "no", "cancel", "stop" to deny. Anything else: ask once more, then deny. Then it calls `approvals.resolveSpoken`.
- **A click-only approval** during a voice session: one fixed sentence is spoken, "This needs your approval in the app", and the request waits its usual five minutes. Nothing of its content is read.
- **Tray**: shows the listening state and has "Stop listening". Pause stops the session.
- **Navigation**: `host.navigate` gains `'chat'`, sent on wake. The window is not shown.

## Step 4: the chat page

- `host.listen.heard` gains `send: boolean`. When true, `ChatPage` puts the text in the box and calls its existing `send()` at once with `spoken: true`. No countdown: the wake word is the intent and the 1.2-second pause is the gap. A request that is only "cancel" or "never mind" is dropped by main and never arrives.
- Replies are read aloud during a voice session whatever Speak replies says, as hands-free does today.
- The hands-free button stays for when always listening is off, and becomes a client of the same voice session.
- A status line for the session's state, and a look for a spoken confirmation on `ApprovalCard` that says it can be answered aloud. Its buttons still work.
- Settings: the always listening switch, the wake phrase field, a line saying plainly that the microphone stays open and that any voice counts.
- On screen: classes in `styles.css` only, one weight, no arrow or tick characters.

## Step 5: tests

Core, in `packages/core/tests` (`rpc.test.ts` in `packages/protocol/tests`):

- `policy.test.ts`: add `spoken` to "holds for all inputs", and a property that the spoken decision is never looser than the typed one. A spoken read is still allowed without asking.
- `gateway.test.ts`: a spoken low-risk change asks with `spokenAnswer`; `resolveSpoken` approves it and it runs; `resolveSpoken` is refused for a risk 2 ask, for a change after outside content, for a sixth change and for a capability on Ask; an unanswered spoken confirmation is refused after its short timeout; the rules are applied again after a spoken yes; an unattended run never produces a spoken confirmation.
- `agent.test.ts`: the model cannot call `approvals.resolveSpoken` or set `spoken`.
- `audit.test.ts`: a spoken answer is logged as spoken.

App, in `tests/e2e/launch.test.ts`, with the existing listening and speaking stand-ins:

- In wake mode nothing reaches the chat page without the wake phrase.
- A wake request is sent with no Enter, the section becomes chat, and the window stays hidden.
- A spoken todo is read back from the checked title; "yes" adds it; "no", silence and a stray sentence twice do not.
- A heard "yes" still does nothing to a click-only approval, and only the fixed sentence is spoken for it.
- The page is refused `approvals.resolveSpoken`.
- `alwaysListen` cannot be switched on without the native dialog, and a foreign page cannot switch it on.
- A follow-up within 8 seconds is sent without the wake phrase; after that it is not.
- The microphone is off while anything is spoken.
- Pause and "Stop listening" stop it.
- With `alwaysListen` off, every existing voice test passes untouched.

Also `npm run screens`, `npm run screens -- 880x560`, and `npm run package && npm run package:verify`.

## Decisions this replaces

Entries are replaced, never deleted, and the new ones go in with the code that needs them. The last entry today is D-108.

- **D-102 and D-106**: "only while the app's window is visible and in front", "never sent by itself", hands-free "off whenever the app starts and is not a setting". The new entries say when listening may run in the background and why the native dialog guards it.
- **D-098 and D-107**, the half that says approvals are never read: a spoken confirmation's title is read; a click-only approval never is.
- **D-101**, kept and reworded: approvals stay a click. A spoken confirmation is a separate, lower thing that exists only for changes that would otherwise not ask.
- **New**: the wake engine and its pinned model; the voice session living in the main process; the independent check skipped for spoken confirmations; the fixed list of confirmation words.

## Step 6: documents, in the same commits

- `CLAUDE.md`: reword the two rows for the listening and speaking windows in the rules table and name the new guards. Add rows for "spoken is never looser than typed" and "only the core decides what a spoken answer may resolve".
- `docs/SECURITY.md`: the protections, and the known limits from "What the owner still has to accept".
- `docs/ARCHITECTURE.md`: the voice session and the new step in how a request is checked.
- `docs/DECISIONS.md`, `docs/ROADMAP.md` (not yet proven: by ear, and in the installed app), `README.md`.
- This file's status line.

## How the work goes

As CLAUDE.md says: commit each working step and push to main; plan first for steps 2 and 3 and review each commit before pushing; `npm run typecheck && npm test && npm run test:e2e` before every commit; leave the Mac alone while the app tests run; never touch real data.

## Done when

- With always listening on and the window closed, saying the wake phrase and "add buy milk to my todo list" is answered aloud with a confirmation, "yes" adds the todo, and a follow-up question within 8 seconds is answered without the wake phrase.
- Asking by voice to delete a calendar event produces only "This needs your approval in the app", and no spoken word approves it.
- Every guard in CLAUDE.md's table still passes, with none weakened or deleted.
- The installed app passes `npm run package:verify` with the new model files.
- The owner has tried it by ear on this Mac.
