# Roadmap

What is open. Move an item out of this file when it is done, in the same commit as the work. Reasons for what was built are in [DECISIONS.md](DECISIONS.md).

## Not yet proven

These are built and tested, but against stand-ins or by tests only. Each is a place where the first real use is the first real test. Working through this list comes before adding features.

1. **A real request to each keyed provider.** Anthropic, OpenAI and Gemini by API key have only run against a local server that speaks their wire formats. Text, tool requests, tool answers, refusals, a rejected key, rate limits and outages were exercised through it. Nothing has run with a real key. The thing most likely to differ is how each provider accepts the tool descriptions.
2. **Reading and changing real Google events.** Signing in worked against Google itself on 20 November 2026, with an External client in Testing. Listing, adding, changing, deleting and inviting have otherwise only run against a stand-in.
3. **The first real launch of the installed app.** `npm run package:verify` checks the packaged app from the outside, always with a throwaway data folder and a stand-in keychain. On 24 Nov 2026 the installed app was first started with real data and the real Keychain: the core started and made its encrypted database once macOS's Keychain prompt was answered with Always Allow. Before that, a prompt left open for 20 seconds made the core give up; the start now waits for it (D-115), which has not yet been seen in a fresh build. The menu bar icon is still not covered. A due reminder in the installed app is, since 25 Nov 2026 (see 5).
4. **Start at login.** The switch calls the macOS login-item service, which has never been exercised, because doing so changes a system setting. It may behave differently for a build signed for this Mac only.
5. **The snooze button on a reminder notification.** It needs a properly signed build. Whether it appears in the present build has not been checked. Since 25 Nov 2026 a due reminder also shows the app's own card with a snooze button, a chime and the reminder read aloud (D-121, D-122). From source that was seen and heard working on 25 Nov 2026 (card at the top right, not taking the front; chime and a Mac voice). On 25 Nov 2026 you tried the new build as the installed app and reported it working: a reminder set by asking, its card, its sound. The shorter confirmations (D-120) were in the same build. What that trial covered in detail was not written down, and later that day you clicked Snooze on the card with the mouse; the reminder came back with its card and its sound. A ten-minute snooze run from source the same evening came back 28 seconds after it was due, which is the scheduler's 30-second look. You measured that snooze arriving 52 seconds late in the installed app; reminders now fire at their own time (D-123), measured from source at under a fifth of a second, and that is still to be seen in the installed app. Still open until noted: Done under a real mouse, which voice read it (a reminder read by the natural voice has only been heard from source), and whether macOS shows or refuses its own notification, which the app now reports.
6. **A conversation on a dedicated Claude token.** Saving and removing a token are tested. A conversation that uses one is not, because that needs your token.
7. **Regions that use a 12-hour clock.** The screens have only been looked at with 24-hour times.
8. **Voice in the installed app, and hands-free by ear.** Voice was built ahead of this list at your request (20 Nov 2026, [features/voice.md](../features/voice.md)). Reading replies aloud was tried in a copy run from source. The installed app, with its fixed protections, has not been tried.
9. **Listening in the installed app, and by ear.** Listening in the app was built ahead of this list at your request (23 Nov 2026, [features/listening.md](../features/listening.md)). The real model has run in a copy started from source, fed a Mac voice through Chromium's stand-in microphone (`npm run speech:check`), and your own recording was measured in a trial window. Hands-free by ear (it has run only with the listening stand-in) and always listening by ear have not been recorded as tried. On 25 Nov 2026 you found it still mis-hears names, ordinary words and the ends of sentences, on the Mac's microphone and on AirPods. A larger measuring set and its trial are built (D-103); names and words to listen for are built and measured on a Mac voice (D-115). Your first AirPods recordings showed the headset giving silence for about half a second each time the microphone opens, which lost first words; the app now says "Listening" only once sound arrives, and the trial holds the microphone open (D-103). Clean recordings on both microphones then measured it: 5 of 618 words wrong on the Mac's microphone and 11 on AirPods with your names shown, half of what it was without; a wider margin and a lower bar changed nothing and were left out (D-103). The installed app was rebuilt with these changes the same day (`npm run package:verify`, 21 of 21, without the live model round trip), and you spoke to it through the real microphone and found listening working. Still not tried: context between stretches (the set has no sentence in two stretches), and gain control or noise suppression.
10. **The natural voice in the installed app, by ear.** Built ahead of this list at your request (23 Nov 2026, [features/natural-voice.md](../features/natural-voice.md)). The real model has spoken in a copy started from source and been heard back by the listening model (`npm run speech:check`). A long reply, a reply with code in it, a stop in the middle of a sentence and a full hands-free round, by ear, and the installed app have not been tried.
11. **Always listening: false wakes and distance.** Built at your request (24 Nov 2026, [features/always-listening.md](../features/always-listening.md)). The wake engine was measured on Mac voices and on fifty of your own tries close by, and you accepted it on those results. False wakes from a real hour of talk and of television, and waking from across a room, have not been tried. The installed app passes `npm run package:verify` with the wake model (24 Nov 2026) and starts with the real Keychain. Spoken confirmation is in the core (D-109). The wake word, background listening and the voice session are in the main process and the listening page (D-111 to D-113), tested with the listening stand-in and unit tests. The real wake model has run in a copy started from source, fed a Mac voice through Chromium's stand-in microphone (`npm run speech:check`): only the words after the phrase reached the chat, with the window hidden. The chat sends a heard request at once and reads spoken confirmations (D-114); the whole round, a spoken "yes" adding a todo with the window hidden, runs in the app tests with the listening stand-in. On 24 Nov 2026 you tried the round by ear in the installed app (the wake name, the read-back, "yes", a follow-up without the name, and a calendar delete that needs a click) and reported it working. What is left to prove is how often it wakes by mistake in real talk and television, and whether it hears the name across a room.
12. **Interrupting by voice, by ear.** Built at your request (25 Nov 2026, [features/interrupting.md](../features/interrupting.md), D-124). Echo cancelling was measured to take the natural voice out of the microphone on the Mac's own speakers, and the stop words, the session and hands-free are tested with stand-ins. Nobody has yet said "wait" over a real reply. Still to try, from source and in the installed app: whether a stop word gets through while the voice is speaking and how long it takes; how often a long reply stops itself; AirPods; and whether the first words after the beep are lost while the microphone reopens. The cutting for stop words (400 ms of quiet, 150 ms of speech) was chosen, not measured.

## Known issues

- **Activity shows a waiting approval as "Blocked"** until it is answered.
- **`npm run speech:model` cannot fetch from a clean start.** On 24 Nov 2026 Hugging Face sent the large model files to `us.aws.cdn.hf.co`, which is not among the download hosts the script allows (D-104), so it refuses. Files already in place and matching their hashes are left alone, so this Mac is unaffected. Adding the host is a decision for the owner.
- **The Google setup guide is unsure about one tick box.** It tells you to tick "Use this client for an AI-powered agent" and also says a client made that way has not been tried. A connection has since worked (20 November 2026), but whether that client had the box ticked was not noted. Correct [GOOGLE_SETUP.md](GOOGLE_SETUP.md) once it is known.
- **Build tools carry known advisories.** `npm audit` reports moderate issues in `minimatch`, used by electron-builder while packaging. Nothing that ships in the app is affected: `npm audit --omit=dev` is clean, and the checks on GitHub fail if that stops being true.
- **One unit test failed once and could not be reproduced.** The test that makes 200 separate saves to check the memory limit failed once in a full run on 18 November 2026, and not again in over 100 further runs. Its message was not captured. A busy disk is the most likely cause; that is not confirmed. Test databases no longer wait for the disk, and that test has a longer time limit.

## On hold

**M10, the cloud host.** Held on 20 November 2026. What it will involve:

- `apps/server`: the same core behind HTTPS and a WebSocket, with a strong single-user login, in a container whose outbound traffic is limited to the model providers and Google.
- API keys for every provider. The Claude subscription stays a Mac-only option.
- SQLite on a persistent volume to begin with; the stores keep a move to another database open.
- The scheduler runs on the server, so reminders and briefings fire while the Mac is asleep. Notifications and approval requests have to be pushed to your devices.
- The workspace becomes a folder on the server. A cloud assistant cannot see folders on your Mac unless the desktop app later acts as a bridge.
- A stored time zone for you, because times currently follow the computer's own (D-071).
- A different Google sign-in route, because the present one sends Google's answer to this computer (D-063).

## Not built

From the original plan, checked against the code on 20 November 2026:

- **Onboarding.** The plan had a first-run sequence: connect Claude, choose a workspace, connect Google, add other providers, review permissions. Today each is done on its own screen.
- **Quick capture from the menu bar.** The plan had a popover with a capture box and today's events and todos. The menu bar icon offers Open, Pause and Quit.
- **Rate limits on the assistant's actions.** The plan listed them beside the bulk threshold and size limits. The threshold, the size limits, the step limit and the inbox limits exist; a rate limit does not.
- **Bringing back a removed todo or birthday.** Removing one only hides it, whether you or the assistant did it, but no screen shows the hidden ones yet (D-116).

Found during the build:

- **Deleting conversations.** Until it exists, something you told the assistant in chat stays in that conversation's stored history even after the matching memory is erased (D-075).
- **A Developer ID signature and notarisation.** Would let the app run on another Mac, stop the Keychain asking after each rebuild, and let macOS refuse a changed copy of the SQLite library (D-081, D-105).
- **Tidying times as the speech model writes them.** It wrote some spoken times as bare digits, such as "945". Nothing corrects them before they reach the message box (D-103).
- **A provider per level.** The routing cannot say "quick requests to one provider, deep ones to another" (D-054).
- **Keeping Electron current.** Its updates carry browser security fixes. It is fixed to an exact version, so updating is a deliberate step: check for a new stable release about once a month.

## Ideas

(Yours to fill in.)
