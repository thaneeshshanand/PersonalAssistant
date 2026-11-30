# Architecture

How the Personal Assistant is put together today. This describes what exists, checked against the code. The reasons are in [DECISIONS.md](DECISIONS.md), the guarantees in [SECURITY.md](SECURITY.md), and what is still open in [ROADMAP.md](ROADMAP.md).

## The three packages

| Package | What it is | Rule |
|---|---|---|
| `packages/protocol` | The contract: every request the core answers, every event it sends, and the shape of each, written as zod schemas. Also the plumbing that carries them. | No logic of its own. |
| `packages/core` | The assistant: chat, routing, engines, the gateway, the rules, tools, stores, the scheduler, the database. | Never imports Electron or anything Mac-specific. |
| `apps/desktop` | The Mac app: the window, the menu bar icon, and the Mac services behind the core's ports. | Holds no assistant logic. |

## Three processes on the Mac

```
 Window                         Main process                      Core process
 (sandboxed web page)           (Electron)                        (plain Node, no window)
┌──────────────────────┐       ┌───────────────────────────┐     ┌───────────────────────────┐
│ React screens        │       │ the doorway (ipc.ts)      │     │ createCore()              │
│                      │ ◄───► │ window, menu bar icon     │ ◄─► │ chat, router, engines     │
│ window.assistant     │       │ app settings              │     │ gateway, rules, tools     │
│  .request(), .onEvent│       │ Keychain, folder dialog,  │     │ stores, scheduler         │
│                      │       │ notifications, Trash      │     │ encrypted database        │
└──────────────────────┘       └───────────────────────────┘     └───────────────────────────┘
```

- **The window** is a web page with no Node or Electron access. The only things it can do are send a named request and listen for events (`apps/desktop/src/preload/index.ts`).
- **The main process** owns everything Mac-specific. It accepts a request only from the app's own top-level page and only if it names something on one of two lists: the core's public API, which it passes on, or the app's own settings, which it answers itself (`apps/desktop/src/main/ipc.ts`). It starts the core and starts it again if it stops (`core-process.ts`, `supervisor.ts`). The core has 20 seconds to start, not counting time spent waiting for you to answer the Keychain (`startup-clock.ts`, D-115).
- **The listening window** (only once Listen in the app is switched on) is a second, hidden page that shows nothing and is the only thing ever granted the microphone. It runs the speech model on the graphics chip and hands back text through a bridge of its own (`preload/listen.ts`); the main process checks that text and passes it to the chat window as the `host.listen.heard` event (`main/listening.ts`). With always listening on (D-112) it also holds the small wake model and, in wake mode, hands back only what followed the wake phrase (`listen/wake.ts`, D-111).
- **The voice session** (`main/voice-session.ts`, D-113) runs always listening from the main process: it switches the listening window between wake mode and every stretch, keeps the microphone off while anything is read aloud except a reply in the natural voice, during which it listens for stop words only (`listen/interrupt.ts`, D-124), has the chat read a stopped reply on when it hears a resume word (`listen/resume.ts`, D-125), hands a heard request to the chat to send at once marked spoken, follows the core's approval events, and answers a spoken confirmation with `approvals.resolveSpoken` (D-109) only for one of a fixed list of words; with approve by voice on it does the same for a request the core marked `spokenApproval`, once the chat has said it read it to its last word (`host.voice.readOut`) and nothing is sounding (D-137), and it shows "needs a click" for as long as a request that needs one waits. It reaches the rest of the app only through the actions it is given, so its logic is unit-tested with its own clock. Its other half is in the chat (`renderer/src/lib/useVoiceSession.ts`, D-114): sending a heard request at once, reading a spoken confirmation's title or, for approve by voice, the whole request (`renderer/src/lib/approval-lines.ts`), and saying when it is reading aloud.
- **Dictation into a note** (D-129, D-130) joins three parts. The main process decides that what is heard is dictation: the voice session's dictating state on a fixed word (`listen/dictate.ts`), or the microphone button's listening when the note's Dictate button asked (`host.dictate.start`). It passes each stretch to the window as `host.dictate.heard`. The note's editor (`pages/NotesPage.tsx`) sends the stretch and its draft to the core as `notes.dictate`. The core (`notes/dictation.ts`) asks a model with no tools what the text should now be, checks the answer and returns the new draft; it stores nothing. Saving is the editor's ordinary `notes.update`. The assistant's only part is `note_show`, which makes the core send `notes.show` so the window opens a note.
- **The speaking window** (only once the natural voice is chosen and something is said) is a third, hidden page that shows nothing and is granted nothing. It runs the voice model on the graphics chip and plays the sound itself. The chat window hands reply sentences to the main process as `host.speak.say`, which passes them on, and the speaking window's bridge (`preload/speak.ts`) carries back only whether it has finished and how many sentences it has read to the end, which the main process checks and passes on as `host.speak.state` (`main/speaking.ts`). What both model windows share, the hash check and the page's session, is in `main/model-page.ts`.
- **The reminder card** (only while a due reminder or birthday notice is unanswered) is a fourth window, a small panel on top of other apps that cannot take the keyboard (`main/reminder-card.ts`, D-121). The core's notification port reaches it beside the macOS notification. Its page (`out/card`) shows the notices as text and makes the chime; its bridge (`preload/card.ts`) carries back only which button was pressed and that a sound has ended. The sound itself is run by `main/reminder-alerts.ts` (D-122): one reminder at a time, waiting for quiet, with the voice session keeping the microphone off, read by the card's page in a Mac voice or by the speaking window in the natural voice.
- **The core process** is started with six environment variables and no network port. Its entry point (`apps/desktop/src/core-host/entry.ts`) backs the core's ports with calls to the main process: secrets, the folder dialog, notifications, the Trash, and opening Google's sign-in page. Those port calls are a third list, which only the core can use and the window cannot reach.

The core also runs with no app at all: `npm run core:smoke` starts it in plain Node and talks to it, which is what makes a cloud host possible later.

## How one chat message travels

1. The Chat screen (`apps/desktop/src/renderer/src/pages/ChatPage.tsx`) calls `core.call('chat.send', …)` on the typed client defined in `lib/core.ts`. The request crosses the bridge to the main process, which checks where it came from and that `chat.send` is on the public list, then hands it to the core.
2. The core checks the parameters against the contract (`packages/core/src/core.ts`) and starts a turn in `agent/chat.ts`. The last 20 messages of the conversation are replayed to the model.
3. The router grades the request quick, standard, complex or deep (`agent/router.ts`). The provider registry lists who may answer, in your order, leaving out any provider that may not see what the conversation already holds (`agent/providers.ts`).
4. The chosen engine is given the system prompt (`agent/prompts.ts`, with memory notes), the conversation, and the tools whose capability is switched on. It streams text back, which the core sends to the window as `chat.event`.
5. When the model asks for a tool, the engine does not run it. It calls the gateway (`gateway/gateway.ts`), which goes through these steps in order:
   1. An unknown tool is refused and logged.
   2. The input is checked against the tool's strict shape. Anything extra or malformed is refused and logged.
   3. If the tool touches the calendar or files and this provider may not see such content, it is refused before anything is looked up.
   4. The tool may look its target up (for example, fetch the event about to be changed). Nothing is looked up for an action that is switched off or paused.
   5. The request is described for the approval card and the log from its checked input. If it cannot be described, it is refused.
   6. The rules decide allow, ask or deny (`security/policy.ts`) from: paused or not, the capability's state, whether the target is forbidden, the action's risk, what has happened in this turn, whether a saved approval covers it, and whether the message was spoken. A scheduled task is also held to its own list of capabilities. For a spoken message (`chat.send` with `spoken`), a change the rules would allow is asked about instead, and that ask alone is marked `spokenAnswer`, so it may be confirmed aloud (D-109). With approve by voice on (`voice.approval`, set only by the main process), an ask that would need a click is marked `spokenApproval` and is otherwise the typed decision (D-137).
   7. If the action changes something and, typed, would be asked about or run on a saved approval, the independent check gives its opinion (`security/judge.ts`). It can only make the decision stricter; a doubt turns a spoken confirmation into one that needs a click, or with approve by voice on into one read out in full; a request it calls dangerous always needs a click.
   8. The decision is written to the log.
   9. Deny: the model is told no, and told not to look for another way. Ask, in a chat: an approval is requested and the core waits, five minutes at most, or 20 seconds for a spoken confirmation (`security/approvals.ts`). A click answers it with `approvals.resolve`. Only a spoken confirmation can also be answered with `approvals.resolveSpoken`, which is on a list of its own (`voiceApi`) that only the main process calls. Ask, in a scheduled task: the action is stored in the inbox and not carried out (`security/inbox.ts`).
   10. After an approval the rules are applied once more, in case something changed while the question was open. After a spoken yes to a small confirmation they are applied as if the message were typed, and the change runs only if that would still allow it. After a spoken yes to a request read out in full, the change runs only if it is not now denied, approve by voice is still on, and its risk is no higher than what was read.
   11. The tool runs. The outcome is logged. If what it returns can contain other people's text, it goes back to the model fenced and labelled as data, and the turn is marked as having read outside content.
6. Events flow the other way: the core emits `approval.requested`, `data.changed` and the rest; the main process passes on only known events with valid contents; screens refresh themselves.

A request can change hands part-way, to a more capable model or to another provider, but only while nothing has been changed (`agent/chat.ts`).

## Where things live

```
packages/protocol/src/
  api.ts          the public API, the events, and the app's own settings list, gathered from api/:
                  core.ts (what a client may ask the core), speech.ts (shapes for listening, reading
                  aloud, the reminder card and the voice session), events.ts, host.ts (the app's own
                  settings), voice.ts (the two requests only the main process makes)
  ports.ts        what the core may ask its host for
  schemas.ts      shared shapes (capabilities, risk levels, todos, messages, ...), and the limits on what a todo, reminder, birthday or note may hold
  rpc.ts, contract.ts   the plumbing

packages/core/src/
  core.ts         createCore(): builds everything and joins the handlers that answer the public API
  api/            those handlers, one file per area (todos, notes, reminders, birthdays, memory,
                  calendar, background, permissions, providers, system); handlers.ts (their types,
                  which refuse a file that leaves a request out), refusing.ts (which failures a
                  client is shown as a refusal)
  errors.ts       ToolError, the failure told in plain words; time.ts
  index.ts        what the package exports; version.ts holds its version
  agent/          chat.ts (a turn), router.ts (levels), providers.ts (who answers),
                  tasks.ts (scheduled tasks), prompts.ts and context.ts (the system prompt)
  engines/        engine.ts (the interface), claude-subscription.ts, native.ts and
                  vendors.ts (providers by key), fake.ts (scripted, for tests)
  gateway/        gateway.ts (the one place tools run), tool.ts (what a tool declares)
  security/       policy.ts (the rules), capabilities.ts (the fixed list), acl.ts,
                  approvals.ts, rules.ts (saved approvals), judge.ts, inbox.ts,
                  paths.ts (the path guard), audit.ts (the log)
  tools/          todos, reminders, birthdays, notes, files, memory, calendar; shared.ts (what they share; the limits themselves are in the protocol, so the screens are held to the same ones)
  stores/         todos, reminders, birthdays, notes, memory, folders
  notes/          dictation.ts: dictation into a note, a model call with no tools that returns a draft (D-129)
  files/          file-service.ts (reading and writing within the path guard)
  integrations/google/   oauth.ts, account.ts, calendar.ts, endpoints.ts
  scheduler/      scheduler.ts, recurrence.ts (repeat rules), schedule.ts
  db/             schema.ts, client.ts, drizzle.ts, migrate.ts, migrations.generated.ts
  ports/          the interfaces the host fills in

apps/desktop/src/
  main/           index.ts (startup, the chat window, and what joins the parts), dialogs.ts (the questions macOS
                  asks for the app, and the sign-in page), ipc.ts (the doorway),
                  security.ts (content policy, navigation locks), origin.ts,
                  core-process.ts, supervisor.ts, secrets.ts, host-settings.ts,
                  preferences.ts, appearance.ts, listen-words.ts (words the speech
                  model is told to expect), listening.ts (the listening
                  window), listen-stand-in.ts (lines the tests give it to hear), speaking.ts (the speaking window), reminder-card.ts
                  (the reminder card), model-page.ts (the locked-down page session
                  those three share), notifications.ts, reminder-alerts.ts (the card's chime and reading
                  aloud), menu.ts, tray.ts (the menu bar item) and tray-icon.ts,
                  startup-guard.ts, self-test.ts, dev-switches.ts (the one place a
                  development or test switch is read; an installed app gets none)
  core-host/      entry.ts (the core process's entry point)
  preload/        index.ts (the bridge), listen.ts and speak.ts (the model windows' own bridges),
                  card.ts (the reminder card's)
  listen/         the listening window's page, built on its own by listen.vite.config.mts
                  into out/listen: main.ts (microphone and model), endpoint.ts (end of speech), cut.ts (the sound of each stretch),
                  read.ts (one stretch to text), prompt.ts (words the model is shown first),
                  warm.ts (when a microphone just opened is really giving sound)
  speak/          the speaking window's page, built on its own by speak.vite.config.mts
                  into out/speak: main.ts (model and sound), phonemes.ts (text to
                  phonemes), queue.ts (sentences in order, without gaps)
  card/           the reminder card's page, built on its own by card.vite.config.mts
                  into out/card: main.ts (the cards, the chime, a Mac voice)
  renderer/src/   App.tsx, sections.ts, pages/ (one per screen), components/,
                  lib/ (the typed clients and small hooks; speech.ts and
                  speakable.ts read replies aloud,
                  useListening.ts is the microphone button),
                  styles.css (all styling)
```

The speech and voice models are not in git. `npm run speech:model` fetches them into `apps/desktop/resources/speech-model` and `resources/voice-model` from the addresses and hashes in `apps/desktop/speech-model.json` and `voice-model.json`, and the packaged app carries both beside the code archive.

Tests sit beside each package: `packages/*/tests`, `apps/desktop/tests/unit` and `apps/desktop/tests/e2e`. The stand-ins for Google and for the keyed providers are `packages/core/tests/fake-google.ts` and `fake-providers.ts`.

## The database

One SQLite file, encrypted as a whole. Tables: `settings`, `capabilities`, `todos` (with `note_id`, a link to a note), `notes`, `reminders`, `birthdays`, `conversations`, `messages`, `audit_log`, `folder_access`, `approval_rules`, `scheduled_tasks`, `task_runs`, `pending_actions`, `sent_notices`, `memory_items`.

They are defined in `packages/core/src/db/schema.ts`. After editing that file run `npm run db:generate`, which writes a migration and builds it into the code.

Where the files are on disk is in the [README](../README.md#where-data-lives). The app also keeps `preferences.json` in its data folder, for the chosen look and the voice settings (`main/preferences.ts`).

## Where to add things

| To add | Touch |
|---|---|
| A tool | A `defineTool` in `packages/core/src/tools/`, added to the list given to the gateway in `core.ts`. Follow the checklist in [CLAUDE.md](../CLAUDE.md). |
| A capability | `CapabilityId` in `packages/protocol/src/schemas.ts` and its entry in `packages/core/src/security/capabilities.ts`. The entry has to say whether it brings private content (`privateContent`), which decides which providers may be offered its tools. The type check refuses an entry without it, and `capabilities.test.ts` pins which ones are private. |
| An outside service | Its addresses fixed in one file, as in `packages/core/src/integrations/google/endpoints.ts`. Requests never follow a redirect, anything it issues goes through the secret store, and tests use a strict stand-in, never the real service. |
| A request a screen can make | Its shape in `packages/protocol/src/api/core.ts` and its handler in the file for its area under `packages/core/src/api/`, joined in `core.ts`. Remember that this list is everything a client can do, and that the agent can reach none of it. |
| An app setting | `hostApi` in `packages/protocol/src/api/host.ts` and its handler in `apps/desktop/src/main/host-settings.ts`. If it is saved, add it to `FIELDS` in `main/preferences.ts`. A setting the chat needs, such as the voice ones, reaches it through `lib/speech.ts`. |
| Something Mac-specific the core needs | A port: the interface in `packages/core/src/ports`, its request in `packages/protocol/src/ports.ts`, the Mac side in `core-process.ts`, the wiring in `core-host/entry.ts`. |
| A model provider reached by key | `packages/core/src/engines/vendors.ts` and `native.ts`, where it is built in `core.ts`, and its name on screen in `apps/desktop/src/renderer/src/lib/format.ts`. Then the stand-in (`packages/core/tests/fake-providers.ts`) and the conformance suite. |
| A screen | `sections.ts`, a page in `pages/`, and `App.tsx`. Style it with the classes in `styles.css`. |
| A table or column | `packages/core/src/db/schema.ts`, then `npm run db:generate`. |
