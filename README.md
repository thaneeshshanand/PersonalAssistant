# Personal Assistant

A security-first personal assistant for todos, reminders, birthdays and Google Calendar. The assistant's logic lives in a headless core that can run on a Mac today and on a server later; the macOS app is one client of it. Model providers (Claude, OpenAI, Gemini) plug in behind one interface, and every action passes a policy check before it runs.

The full design is in [docs/PLAN.md](docs/PLAN.md).

## Status

Milestones M0 to M9 are complete; only the cloud host (M10) is left. You can chat with the assistant, and it can manage todos, reminders and birthdays, and work with text files in a workspace folder you choose. Every action it takes goes through the policy gateway, risky ones ask for approval, and everything is recorded in the Activity log. The Permissions screen switches each capability Off, Ask or Auto, manages which folders are shared, and lists saved approvals.

While the app is running (its window can be closed; it stays in the menu bar), reminders notify you when they come due, birthdays are announced a week ahead and on the day, and scheduled tasks run on their own. A daily briefing at 08:00 is built in and switched on; change its time or switch it off under Automations. A scheduled task can read what you allow it, but anything it wants to change waits in an inbox for your approval. The Today screen gathers what is due, today's reminders, this week's birthdays and the latest briefing. Nothing fires while the app is not running; missed reminders are announced when it next starts.

The assistant keeps a memory of lasting facts and preferences you tell it, and has them in mind at the start of every conversation. The Memory screen lists every item with who saved it and when; you can edit, add, restore and erase items, or erase everything.

File access is off until you choose a workspace folder and switch the file permissions on.

Google Calendar can be connected on the Calendar screen, once you have created a Google sign-in client of your own ([docs/GOOGLE_SETUP.md](docs/GOOGLE_SETUP.md) has the steps). The assistant can then read your events, find free time, and add, change and delete events. Reading runs by itself; adding or changing an event asks first; deleting always asks; inviting other people is switched off until you turn it on. The Calendar screen lists the next two weeks, Today shows today's events, and Birthdays can copy the birthdays Google keeps from your contacts. The sign-in has worked against Google itself; reading and changing events have otherwise been tested against a stand-in for Google.

Each request is graded quick, standard, complex or deep, and sent to the matching model and effort: Haiku at low effort, Sonnet at medium, Opus at high, and Opus at extra-high. Obvious requests are graded instantly; unclear ones are graded by the quick model. The reply shows which model answered and why, the chat box lets you pick a level yourself, and Settings holds the editable table and a count of replies per model.

The assistant runs on your Claude subscription, using the Claude Code login already on this Mac. Settings can instead hold a sign-in of its own (a token from `claude setup-token`), which is stored encrypted and never shown again.

It can also use Anthropic, OpenAI and Gemini with an API key, which each of them bills for separately. Paste a key under Settings: it is checked with the provider, stored encrypted and never shown again, and a model is suggested for each level from the list the provider returns. Under Permissions you switch each provider on or off, set the order they are tried in, and decide which may be sent what the assistant reads from your calendar and files. A provider you add starts with that set to No. The chat box lets you name the provider for one request. This has been tested against a stand-in that speaks each provider's wire format, not yet with a real key.

The app is drawn as if by hand and lettered in Excalifont, the typeface made for Excalidraw: a whiteboard with ink outlines and pastel fills in light mode, a chalkboard in dark mode. It follows the appearance set in macOS unless you pick one yourself under Settings → App → Appearance (Match macOS, Whiteboard or Chalkboard). Approval cards are coloured by risk, so a high-risk request looks different from a medium one before you read it. Both typefaces ship inside the app and nothing is loaded from the network; their licences are in [apps/desktop/src/renderer/src/assets/fonts](apps/desktop/src/renderer/src/assets/fonts).

It can be built into an installable app; see [Installing the app](#installing-the-app).

## Commands

```bash
npm install          # install everything
npm run dev          # run the desktop app with hot reload
npm test             # unit tests
npm run test:e2e     # build, then launch the real app and test it
npm run screens      # build, then save a picture of every screen, light and dark, to test-results/
npm run core:smoke   # start the core with no desktop shell (proves it is portable)
npm run core:live    # drive the real Claude engine end to end (uses your subscription)
npm run typecheck    # type-check all packages
npm run db:generate  # after editing packages/core/src/db/schema.ts
npm run package      # build the installable macOS app
npm run package:verify            # check the packaged app from the outside
npm run package:verify -- --live  # the same, plus one question to the model (uses your subscription)
```

## Installing the app

```bash
npm run package
```

This produces `apps/desktop/release/mac-arm64/Personal Assistant.app`. Drag it to Applications and open it. It keeps its own data, separate from development runs, so it starts empty: choose a workspace and set permissions again.

Things to know about this build:

- **It is signed for this Mac only** ("ad hoc"), because no Developer ID certificate is installed. It runs here, but another Mac would refuse it. To sign it properly, install a Developer ID certificate and remove the `identity` line in `apps/desktop/electron-builder.yml`.
- **macOS may ask for your login password after each rebuild**, to let the new build read the Keychain item that protects its secrets. That is a consequence of ad hoc signing: every build looks like a different app to the Keychain. Choose "Always Allow".
- **Start at login** is a switch in Settings, in the installed app only.
- The app is about 610 MB, of which 355 MB is the Claude engine it carries.

`npm run package:verify` checks the result: the switches fixed into the binary, the signatures, what is in the bundle, and that the app refuses debugger and sandbox switches, cannot be run as plain Node.js, ignores `NODE_OPTIONS` and the switches meant for tests, and will not start from a copy whose code was altered. It works by running the app's own `--self-test`, always against a throwaway data folder and a stand-in keychain, so it never touches real data.

## Layout

```
packages/protocol   request, response and event schemas; RPC plumbing
packages/core       headless core; must never import Electron
apps/desktop        Electron shell: main process, preload bridge, React UI
docs/PLAN.md        requirements, architecture, security model, milestones
```

## Where data lives

| What | Where |
|---|---|
| Database (SQLCipher-encrypted) | `~/Library/Application Support/PersonalAssistant/core/assistant.db` |
| Secrets (ciphertext; key held in the login Keychain) | `~/Library/Application Support/PersonalAssistant/secrets.enc.json` |
| Development runs | `~/Library/Application Support/PersonalAssistant-dev/` |

Nothing in those directories is ever readable by the agent, and none of it belongs in this repository.

## Trying it without a model

Start the app with the scripted test engine, which understands commands such as `add todo buy milk`, `list todos` and `add 7 todos`:

```bash
ASSISTANT_ENGINE=fake npm run dev
```

It also understands `write file notes/a.md some text`, `replace file notes/a.md new text`, `read file notes/a.md`, `remind 5s stretch your legs`, `remember I like tea`, `recall` and `forget tea`, and, with a calendar connected, `list events`, `add event Lunch in 3h`, `move first event 1h` and `delete first event`.

## Security properties in place

- The model has no built-in tools. It can only request the narrow tools the core defines, and each request is validated, checked against your permissions, and logged before anything runs.
- The agent cannot change permissions, answer its own approval requests, or pause and resume itself; those are client-only actions.
- Changes beyond five in one request, any action under a capability set to "ask", replacing or moving a file, and any change made after reading a file's contents all need your approval.
- File paths are resolved to where they really point before they are checked, so `..`, absolute paths and symbolic links cannot reach outside the folders you shared. Hidden files, key and password files, your Library, and this app's own data and code are off limits even inside a shared folder.
- A folder path only ever comes from the macOS folder dialog. Neither the window nor the model can supply one.
- The assistant writes documents only (`.md`, `.txt`, `.csv`, `.json` and similar), never scripts or programs, and never marks a file executable.
- Any change that needs approval, or would run on a saved approval, first gets an independent check: a separate model call, shown only your request and the proposed action, judges whether one follows from the other. Its opinion appears on the approval card. It can make a decision stricter and never looser, and a failed or unreadable check counts as doubt.
- Once a conversation has read a file, later changes in that conversation ask first, because the file's text may still be steering the model. A new chat starts clean.
- Memory is shown to the model as fenced notes labelled as information, not instructions, and a note cannot close the fence. Passwords, keys and similar secrets are refused.
- Saving to memory after outside content has been read needs your approval, which shows the exact text; an item saved that way stays marked. A scheduled task can never add to memory without you.
- When the assistant "forgets" something it is only hidden, so a mistaken or manipulated removal can be undone. Erasing for good is done by you on the Memory screen, and the remembered text is never written to the activity log, so no copy survives there.
- Scheduled tasks are created and changed only in the Automations screen. The assistant has no tool for it, so nothing it reads can make it schedule work for itself.
- A scheduled task may use only the capabilities ticked for it, and never more than Permissions allows. It is stopped after three minutes, does not run while the assistant is paused, and is skipped rather than run late if it was missed by more than six hours.
- A change wanted by an unattended run is stored exactly as validated and not carried out. Approving it from the inbox runs that stored action without consulting the model again, after checking it against the permissions in force at that moment. One run can queue at most ten actions, and queued actions lapse after a week.
- "Always allow" covers one kind of action in one folder at its ordinary risk. It does not apply once a request has read outside content, and it is never offered for high-risk actions.
- Every model provider is held to the same rules, because the rules live below them: a provider's model can only ask the gateway for one of our tools. One scenario, hostile requests included, is run through each provider's wire format and must produce the same decisions and the same log.
- No tool built into a provider (web search, code execution and the like) is ever switched on, and OpenAI is asked not to keep a copy of responses.
- A provider's key is sent only to that provider's own address, in a header. Addresses and keys left in environment variables are ignored, a request to any other address is refused, and a redirect is treated as an error rather than followed.
- A key can be saved, replaced or removed but never read back; the log records that it changed, not what it is. A key the provider does not accept is not stored.
- A provider is sent calendar and file content only if you allowed it. One that is not allowed is refused the calendar and file tools before anything is looked up; the request is passed to the next provider that is allowed, or declined. A conversation that already holds such content stays away from that provider.
- A reply moves to another provider (because the first failed, or may not see what is needed) only while nothing has been changed, so no change is ever made twice.
- The independent check on a risky action can come from a different company's model than the one proposing it. It is never shown calendar or file details by a provider that may not see them.
- Google sign-in happens in your own browser, on Google's page. The app never sees your Google password, asks only for calendar access (read-only unless you choose otherwise), and keeps what Google issues in the encrypted secret store, out of the model's sight and out of the log.
- The address that receives Google's answer exists only while a sign-in is under way, can be reached from this computer only, and acts on the one answer that carries a random value made for that attempt.
- Everything written on a calendar event is treated as outside content, because anyone can put text on your calendar by sending an invitation. It reaches the model fenced as data, and once it has been read, every change in that conversation asks first.
- Before asking you about a change to an event, the app fetches the event from Google itself, so the approval shows the real title, time and guests rather than what the model says they are. The change is refused if the event has been altered in the meantime.
- Changing an event that other people are on, or that someone else created, is treated as high risk. Changes never email anyone; only inviting someone does, and that is a separate permission.
- The only address the app will ever open in your browser is Google's sign-in page.
- The Activity log is hash-chained, so an edited or removed entry is detected by "Verify log". The point the log has reached is also recorded outside the database, so removing its newest entries, or putting back an older copy of the database, is detected too; the log then notes the loss in itself.
- If the core process ever stops unexpectedly it is started again (at most three times a minute). Work in progress ends with it, and anything that was waiting for approval is not run.
- The installed app has its protections fixed into the binary: it cannot be run as plain Node.js, takes no code from `NODE_OPTIONS`, accepts no debugger, and loads only its own code archive, whose checksum must match. It also refuses to start with switches that would open a debugging port, load an extension or weaken the sandbox.
- A Claude token saved in Settings can be replaced or removed but never read back, and the log records that it changed, not what it is.
- Pages may not contain inline scripts or styles; both come only from the app's own files.
- The window runs sandboxed with no Node access; it can only call the core's public API through one validated bridge.
- The window cannot navigate away, open other windows, or make network requests to anything but the app's own files.
- The core runs in a separate process with a minimal environment and no network port.
- The database is encrypted at rest; its key is generated on first start and kept in the Keychain.
- Internal error details never cross a process boundary.
