# Always listening: a wake word, automatic sending, spoken confirmation

Status: built 24 Nov 2026. Step 1 accepted by the owner on its present results; steps 2 to 4 built (the core, the main process and listening page, the chat). The installed app passes `npm run package:verify` with the wake model, and the owner tried the spoken round by ear in it on 24 Nov 2026 and reported it working. Still unproven: false wakes from an hour of real talk and of television, and waking from across a room (ROADMAP). Written 23 Nov 2026 for whoever builds it. Read [CLAUDE.md](../CLAUDE.md) first. This follows [voice.md](voice.md), [listening.md](listening.md) and [natural-voice.md](natural-voice.md), which are built. It changes rules those three set, so read the "Decisions this replaces" section before writing anything. Hands-free, mentioned here, was removed on 28 Nov 2026 (D-126); always listening took its place.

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

### What step 1 measured by machine (24 Nov 2026, Apple M2 Pro, macOS 26.6.2, Electron 45.4.1)

The trial is in `apps/desktop/tests/wake-trial` and is not product code. A hidden window like the listening window, sandboxed, its own in-memory session, nothing outside its page, the listening page's policy. It cuts sound into stretches with the real `Endpointer`, reads each with a small Whisper on WebGPU, and checks the start of the text. `synth.ts` makes recordings with the Mac's own voices, `run.ts` measures, `hidden.ts` checks the hidden chat window. **Every recording here is a synthetic voice.** The owner's runs below are the ones that decide.

The models, `onnx-community`, `q4f16` like medium, through the pinned `@huggingface/transformers` 4.3.2:

| Model | Revision | Encoder, decoder |
|---|---|---|
| `whisper-tiny-ONNX` | `ea7c447ab3780e36818661384dea74a8e6b82fc6` | 6.3 MB, 45.9 MB |
| `whisper-base-ONNX` | `e2227b9835949f10a62424b0a84b5ed5b62e1267` | 14.1 MB, 68.3 MB |

The English-only `whisper-tiny.en-ONNX` and `whisper-base.en-ONNX` were fetched too and do not run: their exports want a `cache_position` input the pinned library does not give. They are out, which also keeps the wake phrase possible in any listening language.

How a stretch is matched: lower case, letters only, then each word of the phrase against the same word heard, allowed to differ by a quarter of its letters (so "hey" must be heard exactly, "assistant" may lose two). One filler may come first ("oh", "okay", "so"). The rest of the stretch is the request.

1. **False wakes.** About an hour of ordinary prose (the repository's own documents, so "assistant" comes up often), twenty voices, a pause between paragraphs: 183 stretches, **no false wake** for tiny or base, for "Hey Assistant" and for "Hey Juniper". Sixty sentences built to sound like the phrase ("Hey, assist him with that", "Hey, assistance is on its way", "Hey Siri", "The assistant said no"): tiny woke on **11**, base on **2**, both "Hey, assistance…", which no engine can tell from the phrase. Across a room: tiny 9 of 57, base 2 of 57. An hour of television or a podcast was not measured: it needs real recordings, and is the owner's run.
2. **Missed wakes**, fifty tries, half the phrase alone and half with a request, twenty voices:

   | Phrase | Where | tiny | base |
   |---|---|---|---|
   | Hey Assistant | near | 33 of 50 | 33 of 50 |
   | Hey Assistant | across a room (14 dB quieter, echoes, hum) | 30 | 29 |
   | Hey Juniper | near | 18 | 34 |
   | Hey Juniper | across a room | 5 | 27 |

   Most misses are one voice missing every time ("here assistant", "pay a system", "Okay, see you soon"), so these say more about the Mac's voices than about the owner's. A rare name is read as a common word by tiny ("Junior", "Julie") and costs base nothing. At 24 dB quieter only 6 of 50 tries made a stretch at all: the `Endpointer` never hears speech below its floor of -45 dB, whatever the model.
   Tiny once read 2.4 seconds of a near miss as "assistant" over four hundred times, taking 3.4 s. Wake mode needs a limit on tokens: with `max_new_tokens: 24` the longest read was 0.3 s and nothing else changed.
3. **Cost.** Reading a short wake stretch: tiny about 0.2 s, base about 0.25 s. A long stretch of continuous talk (up to 25 s) with the limit: tiny 0.31 s median, base 0.39 s. Left listening for two and a half minutes on Chromium's stand-in microphone: quiet room 0.3% of one core and an energy impact of about 3 (Activity Monitor's column); continuous talk 0.6% and about 6, with brief peaks of 12 to 17 while a stretch is read. Battery was not measured directly; `powermetrics` needs the owner's password.
   **Memory**, macOS's footprint for all of the app's processes, the graphics process included: empty window 87 MB; tiny loaded 0.98 GB (graphics 358 MB, page 539 MB); base loaded 1.24 GB (470 MB, 685 MB); with medium as well about 3.75 GB and 3.9 GB. **Disposing of medium inside the page gave back nothing**; the memory went only when the page went. So medium cannot share a page with the wake model and still be let go after 10 minutes: step 3 needs medium in a window of its own, or the page reloaded on idle.
4. **Delay from the end of a request to its text**, medium reading the same stretch after the small model: about **1.5 s** with medium loaded (the spacing of 21 queued requests), **4.2 s** when medium first had to load. Medium also misheard some synthetic requests ("add exit red to my list").
5. **A hidden chat window.** The app's window closed (hidden, the app in the menu bar), a message put in the box and Enter pressed with no click: the scripted reply came in about 40 ms and was read aloud by the Mac voices (51 ms) and the natural voice (470 ms), and the window stayed hidden. After six minutes hidden, when Chromium slows a background page the most, the same: reply in about 50 ms, the Mac voices after 70 ms, the natural voice after 526 ms. (For the natural voice this checks that speaking started, not the sound; natural-voice.md step 1 showed a hidden window plays sound.) Nothing has to move to the main process for sending or speaking. The timers do: the chat window is throttled while hidden, which is why the voice session's timers belong in main, as planned.

What the owner still has to run, by ear (`run.ts live <model> <minutes> [phrase]` with the real microphone. `WAKE_MODELS` is a folder holding each model under its name: from `https://huggingface.co/onnx-community/<model>/resolve/<revision>/` the five `.json` files of the medium model's manifest and `onnx/encoder_model_q4f16.onnx` and `onnx/decoder_model_merged_q4f16.onnx`. Step 3 pins them properly.):

- an hour of ordinary talk in the room and an hour of television or a podcast, counting wakes;
- fifty tries of the chosen phrase at normal distance and fifty across the room;
- the name: "Hey Assistant" is easily woken by "Hey, assistance". A name that is not an ordinary word wakes less by mistake, if the model hears it.

**Recommendation from the machine runs:** base, not tiny. It is woken a fifth as often by near misses, misses no more, holds up across a room, and costs 0.25 GB more and 50 ms more a stretch. Not openWakeWord: the small Whisper is good enough to try by ear, so no new dependency is needed yet.

### What the owner measured by ear (24 Nov 2026, this Mac, base, "Hey Assistant")

`run.ts live` now keeps what it hears in `voice/`, which git ignores, so a run can be scored again without saying it twice. `WAKE_ALSO` adds spellings that also count as the phrase.

- **First run, close by, about five minutes of tries.** Tries said quickly ran together into one stretch ("He assistant, he assistant, he assistant…"), because a stretch ends only after 1.2 s of quiet; only the first of each counts. Requests said after a long pause came as a stretch of their own, which the design already takes as the request (the next stretch within 8 seconds). Not kept: it ran before the recording was added.
- **Second run, close by, a breath between tries, kept.** Sixty tries in 5 min 11 s. Read again from the recording: **50 of 60** with the plain match, **56 of 60** when "he is assistant", "here assistant", "here is assistant", "here you assistant", "he assistant" and "hay assistant" also count. Whisper base writes the owner's "hey" as "he is" or "here" about one try in ten. The four still missed were heard as "He is a student", "any assistant", "Hey, that's a stupid" and "Hey, I'm still". No false wake from the owner's words between tries.
- **The extra spellings cost nothing measured:** with them, still no false wake in the hour of synthetic talk and still 2 of 60 near misses (2 of 57 across a room), the same two "Hey, assistance…". Real talk may hold "he is assistant…"; the owner's hour of talk will say.
- Requests as base hears them ("add by multiple to my list" for "add buy milk") are worse than the phrase. In the product the request is read again by medium; the trial's `request` command measures that.

Not run: across the room, an hour of ordinary talk, an hour of television or a podcast. The name stays "Hey Assistant" until the owner renames it in Settings.

### The owner's decision (24 Nov 2026)

The owner chose to go ahead on these results without the remaining runs by ear. Accepted: Whisper base as the wake engine, no openWakeWord, the costs measured above and the limits in "What the owner still has to accept". The extra spellings the owner's "hey" is heard as count as the phrase. False wakes from real talk and television, and waking from across a room, remain unproven and go on the roadmap's "Not yet proven" list with the feature.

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
