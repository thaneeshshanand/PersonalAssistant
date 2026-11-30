# Personal Assistant

A security-first personal assistant for todos, reminders, birthdays, notes and Google Calendar. The assistant's logic lives in a headless core that can run on a Mac today and on a server later; the macOS app is one client of it. Model providers (Claude, OpenAI, Gemini) plug in behind one interface, and every action passes a policy check before it runs.

The documents:

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how it is built
- [docs/SECURITY.md](docs/SECURITY.md): what it defends against, what it guarantees, and the known limits
- [docs/DECISIONS.md](docs/DECISIONS.md): what was decided, and why
- [docs/ROADMAP.md](docs/ROADMAP.md): what is not yet proven, not built, or on hold
- [docs/GOOGLE_SETUP.md](docs/GOOGLE_SETUP.md): connecting Google Calendar
- [docs/PLAN.md](docs/PLAN.md): the original plan, kept as it was written
- [features/](features): the brief each later feature was built from ([voice](features/voice.md), [listening](features/listening.md), [natural voice](features/natural-voice.md), [always listening](features/always-listening.md), [interrupting](features/interrupting.md), [editing on screens](features/editing-on-screens.md), [notes](features/notes.md), [notes by voice](features/notes-by-voice.md)), kept as written with a status line
- [CLAUDE.md](CLAUDE.md): the rules for working in this repository

## Status

Milestones M0 to M9 of the original plan are built, apart from a few things listed in the [roadmap](docs/ROADMAP.md); the cloud host (M10) is on hold. Much of it has so far run against stand-ins, not the real services, which the roadmap also lists. You can chat with the assistant, and it can manage todos, reminders and birthdays, and work with text files in a workspace folder you choose. Every action it takes goes through the policy gateway, risky ones ask for approval, and everything is recorded in the Activity log. The Permissions screen switches each capability Off, Ask or Auto, manages which folders are shared, and lists saved approvals.

While the app is running (its window can be closed; it stays in the menu bar), reminders show a card on top of your other apps when they come due, with a chime, and are read aloud unless you switch that off under Settings, Voice, birthdays are announced a week ahead and on the day, and scheduled tasks run on their own. A daily briefing at 08:00 is built in and switched on; change its time or switch it off under Automations. A scheduled task can read what you allow it, but anything it wants to change waits in an inbox for your approval. The Today screen gathers what is due, today's reminders, this week's birthdays and the latest briefing. Nothing fires while the app is not running; missed reminders are announced when it next starts.

Todos, reminders and birthdays can each be added, changed and removed on their own screen as well as by asking. Reminders shows everything still to come and, below, the ones that have fired or were cancelled. What you do on these screens goes straight to the core, not through the assistant, and is recorded in Activity as yours. Under Automations every scheduled task can be deleted, the daily briefing included; "Restore daily briefing" brings it back.

Notes is a small scratchpad: name a note, such as Grocery list, and write a few lines in it. "Add to todos" puts it on your list as one todo that links to the note; the todo shows the note's name and opens it, and holds no copy of the text. The assistant can start a note, add a line to one and read one when you ask. What a note says is handled as outside content, because pasted text ends up in notes: after the assistant has read one, it asks before every change for the rest of that conversation. Replacing the whole text of a note always asks.

You can talk to a note. Ask the assistant to open one ("open my grocery list") and it shows on the Notes screen; ask what is on it and the assistant reads it and answers. With Listen in the app switched on, an open note has a Dictate button: what you say is written into the note, and words about the text are carried out instead of written down, so "milk, eggs and bread" becomes three lines, "make that a list" reworks them and "scratch that" takes the last change back. Nothing is stored until you press Save. With always listening on you can do it hands-free: say the wake phrase and "dictate" with a note open, speak, and end with "save note" or "cancel" ("save" alone works too: one short word is the easiest to mishear, so it is read a second time, and if it is still missed the note shows what was heard). If a chat has read a note, the calendar or a file, a change asked for in it needs a click; so a request after the wake phrase then starts a new chat, where a spoken yes works again. A new note works the same way: "create a grocery list" adds an empty note with that name (asked aloud, after your yes) and opens it, ready for "dictate".

The assistant keeps a memory of lasting facts and preferences you tell it, and has them in mind at the start of every conversation. The Memory screen lists every item with who saved it and when; you can edit, add, restore and erase items, or erase everything.

File access is off until you choose a workspace folder and switch the file permissions on.

Google Calendar can be connected under Settings, once you have created a Google sign-in client of your own ([docs/GOOGLE_SETUP.md](docs/GOOGLE_SETUP.md) has the steps). The assistant can then read your events, find free time, and add, change and delete events. Reading runs by itself; adding or changing an event asks first; deleting always asks; inviting other people is switched off until you turn it on. The Calendar screen lists the next two weeks, Today shows today's events, and Birthdays can copy the birthdays Google keeps from your contacts. The sign-in has worked against Google itself; reading and changing events have otherwise been tested against a stand-in for Google.

Each request is graded quick, standard, complex or deep, and sent to the matching model and effort: Haiku at low effort, Sonnet at medium, Opus at high, and Opus at extra-high. Obvious requests are graded instantly; unclear ones are graded by the quick model. The reply shows which model answered and why, the chat box lets you pick a level yourself, and Settings holds the editable table and a count of replies per model.

The assistant runs on your Claude subscription, using the Claude Code login already on this Mac. Settings can instead hold a sign-in of its own (a token from `claude setup-token`), which is stored encrypted and never shown again.

It can also use Anthropic, OpenAI and Gemini with an API key, which each of them bills for separately. Paste a key under Settings: it is checked with the provider, stored encrypted and never shown again, and a model is suggested for each level from the list the provider returns. Under Permissions you switch each provider on or off, set the order they are tried in, and decide which may be sent what the assistant reads from your calendar and files. A provider you add starts with that set to No. The chat box lets you name the provider for one request. This has been tested against a stand-in that speaks each provider's wire format, not yet with a real key.

The app is drawn as if by hand and lettered in Excalifont, the typeface made for Excalidraw: a whiteboard with ink outlines and pastel fills in light mode, a chalkboard in dark mode. It follows the appearance set in macOS unless you pick one yourself under Settings → App → Appearance (Match macOS, Whiteboard or Chalkboard). Approval cards are coloured by risk, so a high-risk request looks different from a medium one before you read it. Both typefaces ship inside the app and nothing is loaded from the network; their licences are in [apps/desktop/src/renderer/src/assets/fonts](apps/desktop/src/renderer/src/assets/fonts).

Replies can be read aloud by the Mac's own voices, on this Mac and without the network: switch on Speak replies under Settings, Voice, and choose a voice and a speed there. Code and link addresses are left out, and Stop speaking or Escape stops it. For a more natural sound choose Natural voice there: replies are then read by a voice model that comes with the app and runs on this Mac, in one of six English voices, American or British. Replies in another script are still read by the Mac voices, and so is everything if the model cannot start. To talk to the assistant, switch on Listen in the app under Settings, Voice, and choose the language you speak. A microphone appears beside the message box: click it, speak, and what you said is added to the message for you to send. The sound is turned into text on this Mac by a speech model that comes with the app, and is never kept or sent anywhere. macOS asks once for the microphone. Click the microphone again or press Escape to stop. When running from source, fetch the model once first with `npm run speech:model`. macOS Dictation (the dictation key) also still types into the message box.

What the microphone button hears is only put in the message box; you send it yourself. To talk without touching the Mac, switch on always listening (below). There was once a Hands-free button for this; always listening took its place and it was removed.

While the natural voice is reading a reply, with always listening on, you can interrupt it: say stop, wait or no (or hold on, pause, enough, never mind) and it stops, then say what you want. Say continue (or go on, carry on, resume, keep going) and it reads on from the sentence it stopped in, without asking the model again. Only the stop words are heard while it speaks, and anything said in the same breath after them is dropped. A reply read by a Mac voice cannot be interrupted this way. The switch is Say stop to interrupt, under Settings, Voice.

If names or unusual words are heard wrongly, add them under Settings, Voice, Names and words to listen for. The speech model is told to expect them, along with the names on your birthdays list. Nothing from your calendar or files is used, and they stay on this Mac.

Always listen, under Settings, Voice, keeps listening whenever the app runs, window open or not. Say the wake name ("Hey Assistant" until you rename it) and what you want, such as "Hey Assistant, add buy milk to my list". It is sent at once, the reply is read aloud, and for about 8 seconds afterwards you can say more without the name. A name the wake model finds hard is heard best said alone: say it, wait for the tone, then ask. Say "nothing, thank you", "that's all" or "thanks" to end that sooner; it is not sent. A bare "okay" in those seconds is not sent either, because typing is heard as that word: say "yes", or more than the one word. Before a change the assistant reads it back, "Add todo "buy milk". Please confirm.", and a "yes" or "confirm" does it, "no" or silence does not. Only small changes can be confirmed aloud; anything bigger says "This needs your approval in the app" and waits for a click, unless you switch on Approve by voice beside it. Then the whole request is read out, "Add to note "Grocery list". New line: coffee. ... Say yes to approve, or no.", and a "yes" approves it with no click; macOS asks before that is switched on, because any voice that says the name and then yes can then approve bigger changes too. A request the second check finds dangerous still waits for a click. macOS asks before it is switched on, the microphone stays open and macOS shows its orange dot, and any voice that says the name counts as yours. Stop Listening in the menu bar, or Pause, stops it.

It can be built into an installable app; see [Installing the app](#installing-the-app).

## Commands

Needs Node 22.12 or newer and npm. The app itself is for macOS.

```bash
npm install          # install everything
npm run dev          # run the desktop app with hot reload
npm test             # unit tests
npm run test:e2e     # build, then launch the real app and test it
npm run coverage     # unit tests, with a report of which source lines they reach (coverage/index.html)
npm run screens      # build, then save a picture of every screen, light and dark, to test-results/
npm run core:smoke   # start the core with no desktop shell (proves it is portable)
npm run core:live    # drive the real Claude engine end to end (uses your subscription)
npm run typecheck    # type-check all packages
npm run lint:install # install the linter into tools/lint (once, and after its versions change)
npm run lint         # lint the source, tests and scripts
npm run db:generate  # after editing packages/core/src/db/schema.ts
npm run package      # build the installable macOS app
npm run package:verify            # check the packaged app from the outside
npm run package:verify -- --live  # the same, plus one question to the model (uses your subscription)
npm run speech:model # fetch the speech, voice and wake models (once, about 930 MB) and check them against their pinned hashes
npm run speech:check # play a recording to the built app's listening window and check the words, then have
                     # the natural voice read a reply and check listening hears it (local only)
```

Every push to the main branch runs the type check, the unit tests, the headless core check and an audit of what ships, on GitHub ([.github/workflows/checks.yml](.github/workflows/checks.yml)). The app tests need a Mac and a screen, so they are run here before each commit. Leave the Mac alone while they run, about a minute: listening by the microphone button ends when the app's window is no longer in front, so using another app makes those tests fail.

## Installing the app

```bash
npm run speech:model     # once; the app carries the speech, voice and wake models
npm run package
npm run package:verify   # checks the build before you use it
```

This produces `apps/desktop/release/mac-arm64/Personal Assistant.app`. Drag it to Applications and open it. It keeps its own data, separate from development runs, so it starts empty: choose a workspace and set permissions again.

Things to know about this build:

- **It is signed for this Mac only** ("ad hoc"), because no Developer ID certificate is installed. It runs here, but another Mac would refuse it. To sign it properly, install a Developer ID certificate and remove the `identity` line in `apps/desktop/electron-builder.yml`.
- **macOS may ask for your login password after each rebuild**, to let the new build read the Keychain item that protects its secrets. That is a consequence of ad hoc signing: every build looks like a different app to the Keychain. Choose "Always Allow". The assistant waits for your answer before it starts (D-115).
- **Start at login** is a switch in Settings, in the installed app only.
- **On a Mac without the models, `npm run speech:model` currently refuses to download.** Hugging Face now serves the large files from a host the script does not allow (ROADMAP, Known issues). Models already in place and matching their hashes are kept, so a Mac that has them is unaffected.
- The app is about 1.6 GB, of which about 350 MB is the Claude engine it carries, about 520 MB the speech model, about 330 MB the voice model and about 83 MB the wake model.
- **macOS asks for the microphone** the first time you start listening, under the app's own name. Nothing is heard unless Listen in the app is switched on.

`npm run package:verify` checks the result: the switches fixed into the binary, the signatures, that the entitlements are exactly the three expected, what is in the bundle, the speech, voice and wake models against their pinned hashes, and that the app refuses debugger and sandbox switches, cannot be run as plain Node.js, ignores `NODE_OPTIONS` and the switches meant for tests, and will not start from a copy whose code was altered. It works by running the app's own `--self-test`, always against a throwaway data folder and a stand-in keychain, so it never touches real data.

## Layout

```
packages/protocol   request, response and event schemas; RPC plumbing
packages/core       headless core; must never import Electron
apps/desktop        Electron shell: main process, preload bridge, React UI
docs/               architecture, security, decisions, roadmap, the original plan
features/           the brief each later feature was built from
CLAUDE.md           rules for working here, read by Claude Code at the start of every session
```

## Where data lives

| What | Where |
|---|---|
| Database (SQLCipher-encrypted) | `~/Library/Application Support/PersonalAssistant/core/assistant.db` |
| Secrets (ciphertext; key held in the login Keychain) | `~/Library/Application Support/PersonalAssistant/secrets.enc.json` |
| The chosen look and the voice settings | `~/Library/Application Support/PersonalAssistant/preferences.json` |
| Development runs | `~/Library/Application Support/PersonalAssistant-dev/` |
| The speech, voice and wake models (not personal data) | inside the installed app; from source, `apps/desktop/resources/speech-model`, `voice-model` and `wake-model`, which are not in git |

Nothing in those directories is ever readable by the agent, and none of it belongs in this repository.

## Trying it without a model

Start the app with the scripted test engine, which understands commands such as `add todo buy milk`, `list todos` and `add 7 todos`:

```bash
ASSISTANT_ENGINE=fake npm run dev
```

It also understands `add note Grocery list: milk`, `list notes`, `read note <id>`, `append eggs to note <id>`, `replace note <id> new text`, `remove note <id>`, `show note <id>`, `start note Apparel list` and `add todo Shopping from note <id>`, as well as `write file notes/a.md some text`, `replace file notes/a.md new text`, `read file notes/a.md`, `remind 5s stretch your legs`, `remember I like tea`, `recall` and `forget tea`, and, with a calendar connected, `list events`, `add event Lunch in 3h`, `move first event 1h` and `delete first event`. `read aloud` answers with a code block and a link, to try Speak replies.

## Security in brief

- The model can only ask. It has no tools of its own; each request it makes is checked against your permissions, logged, and run only if the rules allow it.
- Risky actions ask you first, on a card drawn from the request itself. Anything the assistant reads from a file or the calendar makes it ask more, not less.
- It reaches one workspace folder and whatever else you share through the macOS folder dialog, and nothing beyond.
- It cannot change its own permissions, approve its own requests, schedule its own work or read a secret.
- Everything it does is written to a log that shows tampering, and its data is encrypted on disk.
- Only a hidden listening window can hear the microphone, and only once you switch listening on. Speech becomes text on this Mac. A spoken "yes" can confirm only a small change that would have run without asking if typed; every other approval is a click.
- The natural voice speaks from a hidden window of its own that is given no permission at all, and replies never leave the Mac to be read.

The full list of guarantees, who they hold against and where they stop is in [docs/SECURITY.md](docs/SECURITY.md).
