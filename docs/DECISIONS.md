# Decisions

Why the Personal Assistant is built the way it is. Each entry says what was decided, when, why, what was turned down and what it costs.

How to use this file:

- Before changing something that looks odd, look for its entry here. It was probably deliberate.
- A new decision gets the next number and goes in the section it belongs to, in the same commit as the code that carries it out.
- An entry is never deleted. When a decision changes, add a new entry and mark the old one "Replaced by D-0xx".
- What is still unproven or unfinished is in [ROADMAP.md](ROADMAP.md). How the system is put together is in [ARCHITECTURE.md](ARCHITECTURE.md). What it defends against is in [SECURITY.md](SECURITY.md).

"You" in this file is the owner of the project. M0 to M10 are the milestones of the original plan, kept in [PLAN.md](PLAN.md).

Sections: [Scope](#scope) · [Architecture](#architecture) · [Security](#security) · [Model providers and routing](#model-providers-and-routing) · [Google Calendar](#google-calendar) · [Background work](#background-work) · [Memory](#memory) · [Desktop shell and packaging](#desktop-shell-and-packaging) · [Voice](#voice) · [The look](#the-look) · [Process](#process)

## Scope

### D-001 · A desktop app built with web technology
18 Nov 2026 · planning · In force
The assistant is an Electron app on the Mac: a menu bar icon, a chat window and notifications.
Why: you chose "Desktop app, web tech" when asked what form the interface should take.

### D-002 · Todos and reminders live in a local database
18 Nov 2026 · planning · In force
They are kept on this Mac, in the app's own encrypted database, and nowhere else.
Why: you chose "Local database only".
Costs: nothing syncs to a phone or another computer.

### D-003 · Google access is the calendar: read, and create and edit
18 Nov 2026 · planning · In force
You chose "Calendar: read events" and "Calendar: create and edit". Each is its own permission. Deleting events and inviting people were added as two further permissions during M3 (see D-061).

### D-004 · The only broader power in the first version is files in the workspace
18 Nov 2026 · planning · In force
No web browsing, no shell, no Gmail, no control of other Mac apps.
Why: you chose "Files in the workspace folder" and nothing else.
Consequence: with no web or email tools, the only way the assistant can reach another person is a calendar invitation, which is its own permission and off by default.

### D-005 · Four kinds of background work
18 Nov 2026 · planning · In force
Reminder notifications, a daily briefing, birthday heads-ups and unattended tasks. You chose all four.

### D-006 · Approvals depend on risk
18 Nov 2026 · planning · In force
Low-risk actions run, medium ones ask, high ones always ask, forbidden ones are blocked.
Why: you chose "Risk-tiered" when asked how strict approvals should be.

### D-007 · It runs on a Claude subscription and picks model and effort per request
18 Nov 2026 · planning · In force
In your words: "I have a Max plan. But the agent should be able to switch between the multiple models and choose the appropriate effort level based on the complexity of the items or tasks."
Checked against Anthropic's documentation at the time: a Claude subscription may be used through the Claude Agent SDK for personal use on your own machine. Anthropic prohibits offering that login to other people in a product.

### D-008 · Long-term memory, with a page to see and erase it
18 Nov 2026 · planning · In force
You chose "Yes, with a memory page".

### D-009 · OpenAI and Gemini are reached with API keys, not subscription logins
18 Nov 2026 · planning · In force
Why: checked against the vendors' own documentation. Google's terms say that third-party software using the Gemini CLI login is a violation and can get the account suspended. ChatGPT-plan sign-in exists only through OpenAI's Codex coding agent, and OpenAI recommends API keys for automation. You chose "API keys for both".
Costs: each provider bills for its key separately from any subscription.

### D-010 · Mac first; a cloud host is possible later and is on hold
18 Nov 2026, held 20 Nov 2026 · In force
The first home is your MacBook. Hosting it in the cloud is milestone M10. On 20 Nov 2026 you said "We can hold M10 for now".
Consequence: a cloud-hosted assistant would use API keys for every provider, Claude included, because subscription logins are for interactive personal use.

### D-011 · TypeScript throughout, no Swift
18 Nov 2026 · planning (revision 2) · In force
Why: Swift was only listed as installed and nothing used it. With one language the same code runs on the Mac and on a server.

### D-012 · It must not depend on one model provider
18 Nov 2026 · planning (revision 2) · In force
Claude, OpenAI and Gemini plug in behind one interface. Adding, removing or switching a provider changes nothing else.
Instead of: building directly on the Claude SDK, as the first draft of the plan did.

## Architecture

### D-013 · The core and the shell are separate
18 Nov 2026 · M0 · In force
All of the assistant's logic is in a headless core (`packages/core`). It reaches anything that depends on the platform through small interfaces called ports: the secret store, the clock, the folder chooser, notifications, the browser opener and the Trash. The Mac app is one client of the core.
Why: the same core can later run on a server with different things behind the ports.
Guard: a test fails if anything in `packages/core` or `packages/protocol` imports Electron.

### D-014 · The core runs in its own process, with no network port
18 Nov 2026 · M0 · In force
On the Mac the app starts the core as a separate background process. It is handed only six environment variables (PATH, HOME, TMPDIR, LANG, LC_ALL, USER), has no window, and listens on no network port. The app and the core exchange messages over a private channel between the two processes.
Why: nothing else on the machine or the network can talk to the core, and a fault in the window does not reach it.

### D-015 · One typed contract between the core and every client
18 Nov 2026 · M0 · In force
`packages/protocol` holds the list of requests the core answers, the events it sends, and the shape of each. Both sides check every message against it. A request for anything not on the list is refused, extra fields are refused, and the details of an internal error never cross from one process to another.
Why: the list is the whole of what a client can do. What is absent from it matters as much as what is on it (see D-027).

### D-016 · Engines are interchangeable, and an engine never runs a tool
18 Nov 2026 · M1 · In force
An engine turns a conversation and a list of tools into model output. It is the only part of the core that knows a particular provider. When the model wants a tool, the engine reports that and passes the answer back; it runs nothing itself.
There are three: the Claude subscription engine (wrapping the Claude Agent SDK), the native engine (our own loop for Anthropic, OpenAI and Gemini by key) and a scripted engine for tests.

### D-017 · Security lives in one gateway, below the engines
18 Nov 2026 · M1 · In force
Every tool request from every engine goes to one gateway, which checks the input, applies the rules, gets approval when needed, writes the log and only then runs the tool.
Why: adding a provider cannot weaken the security model, because no provider's model can do anything except ask the gateway for one of our tools.
Guard: one scenario, hostile requests included, is run through the scripted engine and each provider's wire format and must produce the same decisions and the same log.

### D-018 · One repository, three packages
18 Nov 2026 · M0 · In force
npm workspaces: `packages/protocol`, `packages/core`, `apps/desktop`. A cloud host would be added as `apps/server`.

### D-019 · SQLite, encrypted with SQLCipher, with Drizzle for the tables
18 Nov 2026 · M0 · In force
The database is one file, encrypted as a whole. Changes to its tables are generated by Drizzle and built into the code, so no SQL files have to be found when the app runs. That matters once the core is packaged or hosted elsewhere.
Kept open: the stores hide the database from the rest of the core, so a move to another database for the cloud stays possible.

### D-020 · Tests live beside each package, and the security cases are part of the ordinary run
18 Nov 2026 · M0 onward · In force
`npm test` runs the unit tests of every package, the security cases among them. `npm run test:e2e` builds the real app and drives it.
Instead of: the top-level `tests/` folder and the separate `npm run test:security` named in the original plan.
Why: (not written down at the time; my reading) the security cases are most of the tests, so a separate command would have been one more thing to forget to run.

### D-021 · Outside services are tested against strict stand-ins
19 Nov 2026 · M3, M4 · In force
Google and the three keyed providers are replaced in tests by local servers that are strict about the same things the real ones are: for Google, PKCE, the client secret, bearer tokens, granted scopes and version markers; for the providers, the key and each one's wire format.
Why: the tests need no accounts or keys and never touch real data.
Costs: a stand-in can be wrong about the real service. What has and has not run against the real thing is listed in [ROADMAP.md](ROADMAP.md).

### D-022 · The window is plain React with one stylesheet
18 Nov 2026 onward · In force
The screens are written directly in React with Tailwind and one stylesheet. shadcn/ui, Radix and Zustand, named in the original plan, are not used. Model replies are drawn with `react-markdown` set to drop raw HTML, remove images and show links as inert text; `rehype-sanitize`, also named in the plan, is not needed because no raw HTML is ever rendered.
Why: (not written down at the time; my reading) the same preference for fewer dependencies as elsewhere, in a window that shows untrusted text.

### D-116 · What you change on a screen goes straight to the core
24 Nov 2026 · In force
You asked to add, change and remove todos, reminders and birthdays on their own screens, not only through the assistant. Each is a client request beside the ones for ticking a todo off and cancelling a reminder: it goes to the store, not through the gateway, needs no approval and is written to the activity log as yours. The log names the todo, reminder or person, and never the notes. None of these is a tool, so the assistant gains nothing by them, and the limits on length and form are the same ones its tools are held to, kept in one place in the protocol. Only a reminder that is still scheduled can be changed, and ticking a todo off stays its own request.
Why: these are your own lists. Asking a model to change one word of a todo is slow and can go wrong.
Costs: a removed todo or birthday is only hidden, as when the assistant removes one, but there is no screen yet to bring it back.

### D-120 · A change is confirmed in a few words
25 Nov 2026 · In force
You said the replies could be smarter: "Remind me to start cooking in 30 minutes" should get "Reminder set", not the whole date and time, and the full detail only when it is really needed. The system prompt, which every provider gets (`agent/prompts.ts`), now says so: confirm a change that worked in a few words, do not repeat back what was just said, and give a date or time only when a choice was made between two readings, what was saved differs from what was asked, you asked for it, or items could be confused.
How: the prompt only. What a tool hands back to the model is unchanged, so the model still has the exact time if you ask for it. A reply that is read aloud is the same reply, so it is shorter too.
Costs: a model's wording is guided, not fixed, so a reply may still say more than it should. If the assistant misheard the time, a short confirmation will not show it; the reminder's own row on Today and Reminders does.

### D-127 · Notes are a scratchpad whose text is outside content, and a todo links to a note
28 Nov 2026 · In force
You asked for a small place to keep a few notes or a list of items, such as a note named "Grocery list", and to be able to put it on your todos. A note is a title and plain text (up to 10,000 characters, up to 500 notes) in the app's own encrypted database. You chose to build it before the "Not yet proven" list in the roadmap was worked down.
A todo links to a note: you chose one todo that holds only the link, never a copy of the text. The link is a `note_id` on the todo. The note's title is read each time the todo is, so a renamed note shows its new name, and a removed note reads as no link. The assistant links one by giving the note's id, the request names the note from the store and not from what the model calls it, and an id that matches no note is refused.
The assistant can read and write notes, under two new capabilities (D-128). You chose that a note's text is data: a scratchpad is where pasted text ends up, and pasted text can carry planted instructions. So `note_read` is the only tool that returns the text, it arrives fenced, and the rest of that conversation asks before any change (D-032). `note_list` returns titles only. A change hands back which note it touched and never the text, so a change is not a quiet read. `note_append` adds a line without reading, so "add oat milk to my grocery list" stays one step and does not make the conversation ask.
Replacing the whole text of a note always asks, at medium risk, and is never offered "always allow": the old text is gone afterwards, unlike a removed note, which is only hidden. Renaming, adding a line and removing do not ask on their own.
The text of a note never enters the activity log, whoever wrote it. The log records which note and how many characters (as for memory, D-075, and for your own edits, D-116).
Notes are not private content (D-097): they are written and kept inside this app, like todos and memory, so they go to whichever provider answers. You were told this before building and let it stand.
What you do on the Notes screen is a client request, not a tool (D-116).
Turned down: one todo per line of the note, and copying the text into the todo's notes field. Treating the text as your own words, as todo notes are: smoother, but a planted line in pasted text would then not make later changes ask.
Costs: after the assistant reads a note, every change in that conversation asks. Text you paste into a note can reach any provider you have switched on. A title is not fenced, so a note's title is trusted as a todo's is. There is no screen yet to bring a removed note back.
Guard: `notes.test.ts`; `stores.test.ts`: "a todo linked to a note"; `conformance.test.ts`; `background.test.ts`: "queues a change to a note as well…".

### D-133 · A short fixed word said alone is kept, and "safe" saves a dictated note
29 Nov 2026 · In force · "Save" alone was still not taken afterwards: measured, the speech model wrote it right once in twelve, so a lone save is now read a second time while dictating, which replaces "Not done" below for a short stretch (D-135)
You said "save" alone after a clear pause to end dictation. Once nothing was heard at all; once "safe" was written into the note.
Two causes, one for each. Speech shorter than 300 ms of loud sound is dropped as a cough or a click before any model reads it, and "save" said alone can be shorter than that: only its vowel is loud. And the speech model, given one short word with nothing around it, wrote "safe".
How: while the voice session waits for a fixed word said alone, which is while dictating and while a confirmation waits for its answer, the listening page keeps speech from 150 ms, the length already used for stop words (D-124). The main process says so with the start command; it changes only how sound is cut, never what may leave the page or what is done with it. At every other time the 300 ms stays, so a cough in the eight seconds after a reply does not become a request. And the words "safe", "safe it", "saved", "save in", "safe note" and "safe the note" end dictation as "save" does, when they are all that was said. They are a fixed list matched in the main process, like the others (D-130).
Not done: telling the speech model to expect "save". D-130 left the end words out of the expected words on purpose, so that a line of a list is not written as "save", and that stands.
Costs: the 150 ms is the stop words' figure, not one measured for these words. You tried it by ear the same day and a spoken "save" then worked; which of the two changes did it was not told apart. While dictating, a cough or a knock is now more likely to be read; what the speech model makes of it goes to the dictation model and can land in the unsaved draft. While a confirmation waits, such a sound counts as an answer that is not on the list: the request is read once more, and a second one is a no (D-113). What is left is the speech model writing "yes" for such a sound; that has not been seen and cannot be ruled out by reading, and a spoken yes confirms only a change that would have run unasked if typed (D-109). A note line that is only the word "safe" or "saved" cannot be dictated; type it. The Dictate button without always listening has no spoken save, as before.
Guard: `voice-session.test.ts`: "saves on a save word the speech model wrote as "safe"…", "keeps short words while a fixed word said alone is waited for, and at no other time", "the fixed words of dictation". The cut on the listening page itself is by review.

### D-135 · A lone "save" is read a second time, and the note shows what was heard and not understood
29 Nov 2026 · In force · Extends D-133, and replaces its "Not done" for a short stretch while dictating · Measured on your voice the same day
After D-133 you still found "save" said alone not taken, while "save it" was. The note's screen said the words were not understood, so the stretch was heard and the speech model wrote something that is on neither list. Nothing showed what.
First, the same day: when the dictation model changes nothing, the note's line gives the words: Heard "…" and did not understand it, so nothing was changed. They are your own, already on that page for the note, shown as text, cut to eighty characters, and go nowhere new. And the hint while dictating by voice says "Say save note or cancel to end".
Then measured, on twelve tries of "save" said alone into the Mac's microphone (the recording is in `voice/`, which git ignores): the speech model wrote "Save" once. The rest were "See you" four times, "same" twice, "Seeb" twice, "S.A.P.", "soup" and "soon". Those are ordinary words, so they cannot be added to the list as "safe" was: "See you." is a fair last line of a note. Read again with "save" and "save note" shown to the model, all twelve came back "Save."
You chose the second reading ("Build it, save only").
How: while the voice session is dictating in English, it asks the listening page to read a lone save a second time (`saveAgain` with the start command; `src/listen/dictate-read.ts`). A stretch is read as any other first. Only if it is at most 1.2 seconds, was not written as a word that ends dictation, was written as at most eight letters beginning with "s" (every one of the twelve was), and holds no brackets, asterisks or music notes (how the model marks a sound that is not speech), is it read once more with the two save words shown. The second reading is kept only when it is exactly a save word; otherwise the first stands. The main process matches the text against its fixed list as before (D-130), so the page still hands back only text.
What it cannot do: turn a stretch into "cancel", which would drop the draft; touch a longer line; read a noise again that the model wrote as "Okay", "Thank you" or a sound in brackets; or run while a confirmation waits. A noise the model writes as a bare short word beginning with "s" ("Sigh.") is still read again, and at worst saves the note early. A yes is still written only when it was heard (D-113): the session never asks for a second reading then, and the words shown answer no confirmation.
Costs, measured on forty other short words in three Mac voices (120 stretches, read as the app reads while dictating): 12 were taken as "save" where 7 were before. The 7 are D-133's "safe" and "saved", and one "sieve" the model wrote as "Save" unprompted. The 5 new are "say" twice, "saver" twice and "shave". So a note line that is only "say" or "shave", said alone, may save the note early: the draft is stored as it stood, that one word is not written, and you dictate on. "Same", "soon", "soup", "see you", "stay" and "seven" were left as they were. A short line of the note that begins with "s" is read twice as well; thirty such words in the same three voices ("sugar", "salt", "six eggs", "stop", "sorry" and the like, 90 stretches) all kept their first reading. Each short stretch that qualifies is read twice, so it lands a little later. Mac voices stand in for yours only roughly, and typing or a knock while dictating has not been measured against this.
Not done: the same for "cancel" or for a spoken yes or no; showing the model the save words for every stretch (D-130 and D-133 stand for those); and the Dictate button without always listening, which has no spoken save.
Guard: `dictate-read.test.ts`; `voice-session.test.ts`: "has a lone save read a second time only while dictating", "never has an answer read a second time: a yes is written only when it was heard". The page choosing the reader from the start command is by review.

### D-132 · A request after the wake phrase leaves a chat that has read outside content
29 Nov 2026 · In force · A follow-up's change can be approved aloud with approve by voice switched on (D-137)
You said "add milk to my todo list" aloud, the request came up, and "yes" did nothing. Every spoken request went into whichever chat was open. Once that chat had read a note, the calendar or a file, every later change in it needs a click (D-032, D-127), which a spoken yes cannot give (D-109). With notes readable by asking, this is easy to walk into: ask what is on a list, and every change asked for aloud after it needs a click.
You chose: a request that follows the wake phrase starts a new chat when the open one has read outside content. The voice session says whether a request followed the phrase or was a follow-up to a reply; the chat passes that on as `afterWake`; the core, which alone knows what a chat has read, starts a new conversation for the message when the one named has read outside content. The new chat has none of the old one's history, so nothing read there can steer it. It is what pressing "New chat" does. The chat window follows the request to the new chat and says why.
A follow-up in the eight seconds after a reply stays in the same chat, so "what is on my list" and then "add milk to it" still needs a click.
This does not loosen D-109: a spoken turn is still never looser than the same turn typed in the same chat. A page could always start a new chat by leaving the conversation out, so the mark gives it nothing.
The words that count as a spoken yes gain "yup", "approve" and "approved" at your asking, beside yes, yes please, confirm and confirmed. Still a fixed list, all that was said, matched in the main process.
The menu bar said "listening" while a request waited for a click, with the microphone off. It now says "needs a click", and "dictating" during dictation.
Turned down: a new chat for every request after the phrase, which is simpler to predict but loses the thread every time. Keeping the rule and only saying it more clearly.
Costs: a request moved to a new chat does not know what was said in the old one, so "add that to my todos" after a read, said after the phrase rather than as a follow-up, has nothing to refer to. Chats made this way add up in the list. Three more words that anyone in the room can say to confirm a small change.
Not confirmed: that this was what you hit. It is the only path found where a plain spoken request cannot take a yes; it is to be tried by ear.
Guard: `notes.test.ts`: "a request after the wake phrase, in a chat that has read a note"; `voice-session.test.ts`: "which requests followed the wake phrase", "the words that answer a spoken confirmation"; app test: "moves a request after the phrase to a new chat once the open one has read a note…".

### D-129 · Dictation into a note is a tool-less rewrite of an unsaved draft
29 Nov 2026 · In force
You asked to dictate into a note, with the dictation understanding you the way Claude's own does: "add these items as a list" makes a list rather than writing those words down.
Dictating through the chat assistant would not do. A spoken turn confirms every change aloud (D-109), so each line would need a yes, and the assistant would have to read the note, after which every change needs a click (D-127). Loosening either rule for dictation would loosen it for everything that is heard.
So dictation does not go through the assistant or the gateway. `notes.dictate` is a client request (D-116). It takes the text on screen and one stretch of speech and asks a model that has no tools, no history and no memory what the text should now be: the words added at the end, the text reworked, the last change taken back, or nothing. The core checks the answer against a strict shape and the note's size, and hands the new draft back to the screen. It stores nothing. An answer that is not exactly the expected shape, is too long, is late (20 seconds) or fails changes nothing.
You chose that the draft stays on screen until you save it: a fixed word or the Save button stores it through the ordinary `notes.update`, and "Keep as it was" drops it. One confirmation covers the whole dictation, and nothing the microphone picks up reaches a stored note by itself.
What a planted line in a note can do here: at most, make the model return a different draft of that same note, which you see before saving and can drop. It cannot reach a tool, another note, or anything outside the app, because the model is given none and the answer is only ever text.
The text and the speech go to the model as two JSON strings, which neither can break out of. The everyday model of the provider that answers chat is used; a note is not private content (D-127), so no provider is ruled out. Dictation is refused while the assistant is paused. The activity log records that a note was dictated into and how many characters were heard, never the words.
Turned down: storing each stretch as it lands, with an undo. Nothing would be lost if you walked away, but whatever the microphone heard would be written with no confirmation. Sending the note to the model as fenced text, as tools do: the model has to hand the text back, and escaping it would damage it.
Costs: every stretch of speech is a model call, about as slow as the standard model plus the three seconds listening already takes. A model can misread content as an instruction or the other way round; "scratch that" and "Keep as it was" are the way back. An unsaved draft is lost if the app closes.
Guard: `dictation.test.ts`.

### D-130 · Dictation has its own state in the voice session, started and ended only by you
29 Nov 2026 · In force
For D-129 the microphone has to reach an open note two ways, and you chose both: a Dictate button on the note, and hands-free in always listening.
Both go through two new host requests, `host.dictate.start` and `host.dictate.stop`, which take nothing: the page cannot say where dictation goes or how it ends. What is heard arrives as `host.dictate.heard`, text only, and the Notes screen applies it to the note that is open; with no note open it answers the start with a stop.
With always listening off, the button uses the microphone button's own way of listening (D-102), with its limits unchanged: the window in front, and stopped by leaving it, Escape or pause. The main process only sends what is heard to the note's draft instead of the message box. It fills a box on screen, as before, and sends nothing.
With always listening on, the voice session (D-113) has a new state, dictating. You chose that only a fixed word you say starts it: "dictate", "start dictating", "start dictation" or "take dictation", all that was said, after the wake phrase or in the eight seconds after a reply. The button starts it too, only from rest and only while the window is in front, so a page cannot have what is heard in the background handed to it without the wake phrase. The assistant has no tool for it; asked to, it shows the note (D-131) and tells you the word. While dictating, every stretch goes to the note's draft and nowhere else: it is never a request, and "yes" is a word for the note, not an answer. The eight-second window does not apply.
It ends on fixed words matched in the main process, all that was said: "save", "save it", "save note", "save the note", "done" or "done dictating" tell the screen to save the draft, and "cancel", "never mind", "discard" or "discard it" to drop it. That save is the screen's own `notes.update`, the one you make by pressing Save, and it is the one confirmation for the whole dictation. A minute with nothing heard, a pause, a request that needs you, switching always listening off, or the button end it with the draft left on screen, unsaved. A due reminder sounds with the microphone off, and dictation goes on after it. The words are English only; in another language the buttons do both. The end words are kept out of the words the speech model is told to expect (D-115).
This does not loosen D-109. No tool request is made by dictation, so there is no change for a spoken yes to confirm, and what is stored is the draft on the Notes screen. With the window hidden you have not seen that draft; a spoken save is refused when the note changed elsewhere meanwhile, and that one waits for the button.
When dictation ends, whatever the listening page is still reading from the microphone is dropped: it was said for the note, and without this the next mode would take it as having followed the wake phrase and send it as a request. Dictation started by the button in always listening ends when the window is left, as the microphone button's listening does. While the microphone button is listening for the message box, the Dictate button is refused, and the other way round, so the page cannot change where heard words go by asking twice.
Turned down: letting the assistant start dictation, so "open my grocery list and take dictation" works in one sentence. A planted instruction it had read could then turn the microphone to dictation too. Routing in the page, by which window part asked last: Hands-free was removed for being a path decided in the page (D-126).
Costs: two steps by voice, "open my grocery list" and then "dictate". While dictating, everything the microphone hears goes to the model provider, with no wake phrase, until an end word or a minute of quiet; the status line and the menu bar say it is awake. "Save" said by anyone in the room saves the draft. A line that is only "done" or "cancel" cannot be dictated. Leaving the Notes screen drops the draft, as it does a typed one.
Not covered by a test: dropping the tail and following the window are in the main process's listening module, which has no stand-in for a real page; they were checked by reading.
Guard: `voice-session.test.ts`: "the voice session: dictating into a note", "the fixed words of dictation"; app tests: "takes dictation into an open note by its button…", "opens a note when asked aloud, takes dictation on the fixed word…", "drops a dictated draft on "cancel"…".

### D-131 · The assistant may put one of your notes on screen
29 Nov 2026 · In force
You asked to be able to tell the assistant to open a note. Until now nothing the assistant did could move the screen: only the main process could, after a click on a notification. `note_show` takes a note's id and, when the gateway lets it run, the core sends `notes.show` with that id; the app then opens that note on the Notes screen. The window is not raised or focused.
It is a read at no risk under the existing "notes: read" capability, so it runs unasked, typed or spoken. It returns the note's title and none of its text, so it is not a read of the note: it does not make the conversation ask. An id that matches no note is refused, and so is a run on a schedule, which has nobody to show anything to.
What this gives the model: it can change which of your own notes you are looking at. It cannot show anything else, start dictation, save, or reach a setting. A planted instruction it had read could flip the screen to a note; the note is yours and nothing is sent anywhere.
Also in this change: an open note reloads when it changes elsewhere, and a save from the screen says when the note last changed as the screen saw it, so it can never silently replace a line the assistant added meanwhile.
Turned down: a link on the chat's tool line that you click. Safer by a hair, but no use when you are talking to the app from across the room.
A note the assistant has just made at your asking ("create a grocery list") is shown too, so that "dictate" can follow at once: the prompt tells it to add the note empty, named from your words, and then show it. That is the same two tools and no new power; spoken, the adding is still confirmed aloud and the showing is not. Turned down: having `note_add` open the note by itself, since a note saved in passing from the chat would then pull you away from the chat every time.
A note you are in the middle of writing is never replaced: while an open note holds unsaved words, the request to show another does nothing.
Costs: the screen can change without a click from you. Leaving the note is one click. With unsaved words in an open note, the assistant says it opened a note that did not open.
Guard: `notes.test.ts`: "shows a note on screen by its id…", "shows nothing for a note that is unknown or removed…"; `background.test.ts`: "cannot move the screen to a note while nobody is there"; `conformance.test.ts`; app test: "lets the assistant start a note, which then shows on the Notes screen".

## Security

### D-023 · Nothing is allowed unless it is a switched-on capability
18 Nov 2026 · M1 · In force, except the list, which is replaced by D-128
There is a fixed list of fifteen capabilities: todos (read; add and change), reminders (read; set and cancel), birthdays (read; add and change), files (read; create and change; move to Trash), calendar (read; add and change events; delete events; invite other people), memory (use; save and change). Nothing the assistant says can add one. Each is Off, Ask or Auto. Auto means "follow the risk levels"; Ask means ask even for low-risk actions. A tool whose capability is Off is not even shown to the model.
Differs from the plan: "Notifications" and "Unattended tasks" are not capabilities. Reminders and birthday notices involve no model, and unattended tasks are switched per task (D-068).

### D-128 · Seventeen capabilities: notes are added
28 Nov 2026 · In force · Replaces the list in D-023
The fixed list grows from fifteen to seventeen with notes (read; add and change), for D-127. Both start on Auto at low risk, like todos, and neither is private content. Everything else in D-023 stands.

### D-024 · File capabilities and inviting people start Off
18 Nov 2026 · M2, M3 · In force
Reading, writing and removing files do nothing until a workspace is chosen and the capabilities are switched on in Permissions. Inviting other people to an event is Off until you turn it on. Everything else starts on Auto.

### D-025 · A tool is one narrow action that declares what it touches
18 Nov 2026 · M1 · In force
Each tool has a strict input shape and declares its capability, its effect (read, write, destructive or outward), its ordinary risk, and whether what it returns can contain text written by someone other than you. That declaration, not the model, decides how the request is treated.

### D-026 · The rules are one pure function that fails closed
18 Nov 2026 · M1 · In force
The decision "allow, ask or deny" is made by a function with no side effects that reads nothing but its input, so every rule can be tested over every combination.
Risk levels: 0 read, 1 low write, 2 medium (asks; "always allow" may be offered), 3 high (always asks), 4 forbidden. Three things each raise a change by one level: outside content has been read, more than five changes in one request, or the run is unattended. They can raise an action to "always ask" but never forbid it outright.
While the assistant is paused everything is denied, reads included.

### D-027 · The assistant cannot reach its own controls
18 Nov 2026 · M1 · In force
Changing permissions, answering an approval, pausing and resuming, granting or revoking a folder, creating scheduled tasks, changing settings, erasing memory and reading secrets are requests only a client can make. None of them is a tool, so nothing the assistant reads can make it do any of them.
The one thing it can do in this area is ask: a tool, `request_folder_access`, puts a request to share a folder in front of you. If you approve, the macOS folder dialog opens and you pick the folder (D-034).

### D-028 · Approvals are drawn from the validated request, not from what the model wrote
18 Nov 2026 · M1 · In force
The card shows what will happen, the exact details, the risk and the reasons, all built from the checked request. A request that cannot be described is refused. No answer within five minutes counts as no. After an approval the rules are checked again, because permissions or the target may have changed while the question was open: an approval answers the question that was asked, nothing more.

### D-029 · "Always allow" is narrow
18 Nov 2026 · M2 · In force
It covers one kind of action in one place (one folder, or events nobody else is on) at its ordinary risk. It is never offered for high-risk actions, and it does not apply once a request has read outside content.
Why: so an instruction planted in a file or an event cannot ride on an earlier "always allow".
Differs from the plan, which did not have the outside-content limit.

### D-030 · An independent check, which can only make things stricter
18 Nov 2026 · M6 · In force
Any change that needs approval, or would run on a saved approval, first gets a separate model call with no tools. It is given your request and the proposed action, never the outside content the assistant read, so that content cannot argue with it. Its opinion appears on the approval card and in the log. A failed, slow or unreadable check counts as doubt. It runs on the standard-level model, of the provider that is answering or of another one (D-059).

### D-031 · The independent check never denies by itself
18 Nov 2026 · M6 · In force
A "dangerous" verdict raises the action to high risk and removes "always allow", but the decision stays with you.
Why: a mistaken verdict cannot lock you out of something you asked for.

### D-032 · Outside content is fenced, and the caution carries across the conversation
18 Nov 2026 · M1, M6 · In force
File contents and calendar text reach the model inside a fence labelled as data, with "<" escaped so the content cannot close the fence. Once a conversation has read such content, every later change in it asks first, because that content may still be steering the model. A new chat starts clean.
Costs: after reading a file or the calendar, the assistant asks about everything for the rest of that conversation.

### D-033 · One workspace, and explicit grants for anything else
18 Nov 2026 · M2 · In force
The assistant works in one workspace folder. Any other folder needs a grant, which is read-only or read-and-write, can expire, and can be revoked. The workspace must be separate from this source folder, so the assistant can never edit its own code.

### D-034 · A folder path only ever comes from the macOS folder dialog
18 Nov 2026 · M2 · In force
Neither the window nor the model can supply one. The tool the assistant has for this can only ask you to share a folder; you pick it in the system dialog. It may name the folder it thinks is needed, which is shown to you on the approval and only sets where the dialog opens: what is shared is whichever folder you select. The home folder itself, anything above it, hidden folders and protected folders are refused even when picked. A folder shared this way is shared for a week.

### D-035 · Paths are judged by where they really point
18 Nov 2026 · M2 · In force
Every path is resolved to its real location before it is checked, so "..", absolute paths and symbolic links cannot leave the shared folders. Hidden files, key and password files, your Library, and this app's own data and code are refused even inside a shared folder.

### D-036 · Documents only, never programs, and deleting means the Trash
18 Nov 2026 · M2 · In force
The assistant writes documents (`.md`, `.txt`, `.csv`, `.json` and similar), never scripts or programs, and never marks a file executable. It reads at most 256 KB of a file, writes at most 1 MB, and refuses files that are not text. Removing a file moves it to the Trash, where you can get it back.

### D-037 · Removing a todo, a birthday or a memory only hides it
18 Nov 2026 · M1, M8 · In force
The row is kept so that a mistaken or manipulated removal can be undone.

### D-038 · Secrets go through one port and are write-only
18 Nov 2026 · M0, M9 · In force
API keys, the Google sign-in, a Claude token and the database key are kept by the secret store. On the Mac that is a file of ciphertext whose key macOS holds in the login Keychain. A key or token can be saved, replaced or removed, but never read back by a client, and never placed in front of the model or in the log.

### D-039 · The database is encrypted, and its key lives in the secret store
18 Nov 2026 · M0 · In force
The key is made on first start. If the database exists but its key is gone, the core refuses to start instead of making a new, empty database.

### D-040 · A tamper-evident activity log
18 Nov 2026 · M1, M9 · In force
Every tool request, decision, approval and outcome is appended to a log in which each entry carries a hash of the one before, so an edited or removed entry is detected. The point the log has reached is also recorded outside the database, in the secret store, so that removing its newest entries, or putting back an older copy of the database, is detected too; the log then notes the loss in itself.
Its limits are in [SECURITY.md](SECURITY.md).

### D-041 · Pause is the kill switch
18 Nov 2026 · M1 · In force
Pausing stops running work and blocks every tool until resumed. It is in the sidebar, on Permissions and in the menu bar.

### D-042 · Inputs are checked in the gateway, in one place
20 Nov 2026 · M4 · In force
The model is shown each tool's input shape, but the provider library is not asked to enforce it: what the model writes reaches the gateway as written, so one place checks it and logs what it refuses. A request the library cannot match to a tool, or cannot parse at all, is reported to the gateway too.
Detail: the long text patterns in the shapes (for dates) are left out of what the model sees, because providers differ in which they accept.

### D-043 · A tool may look its target up before the decision
19 Nov 2026 · M3 · In force
A tool can have a look-up step that runs before the rules decide, and only for actions that are not switched off or paused. It may read but must not change anything.
Why: an approval then shows what is really there (the event's real title, time and guests) and not what the model says is there.

### D-044 · A tool tied to an account is not offered while the account is not connected
19 Nov 2026 · M3 · In force
The calendar tools do not exist for the model until a calendar is connected.

### D-045 · Unattended work can never approve its own changes
18 Nov 2026 · M7 · In force
A change wanted by a scheduled task is stored exactly as checked and not carried out. Approving it from the inbox runs that stored action without consulting the model again, after checking it against the permissions in force at that moment. One run can queue at most ten actions, and queued actions lapse after a week. There is no way to pre-approve a change for a scheduled task.

### D-046 · If the core stops, it is started again, and nothing waiting is run
18 Nov 2026 · M9 · In force
At most three restarts a minute. Work in progress ends with the old core, and anything that was waiting for approval is not carried out.

### D-097 · A capability has to say whether it brings private content
20 Nov 2026 · In force
Each capability in the catalogue declares whether what its tools return is covered by the provider setting "calendar and file content" (D-057). Leaving the declaration out does not compile. A capability the catalogue does not know is treated as private.
Instead of: matching the capability's name, which is how it was first built. Names starting with `calendar.` or `files.` counted, and nothing else did.
Why: a capability added later that returns private content, such as email, would have been offered to every provider unless someone remembered to add it by hand. A reader new to the project found this while checking these documents, and you asked for it to be fixed.
Nothing changed for the fifteen capabilities that existed: the calendar and file ones are private, the rest are not.
Guard: `capabilities.test.ts` pins the list, and the type check fails if the declaration is ever made optional.

## Model providers and routing

### D-047 · The Claude engine is stripped of everything but our tools
18 Nov 2026 · M1 · In force
The Claude Agent SDK is started with no built-in tools, no settings loaded from the Mac, no other tool servers, nothing saved between sessions, and a minimal environment. Our tools are the only ones it is offered.
Why: nothing from your developer Claude Code setup can leak into the assistant.

### D-048 · Claude sign-in uses the login already on the Mac, or a dedicated token
18 Nov 2026 · M1, M9 · In force
By default the app uses the Claude Code login already on this Mac. Settings can instead save a dedicated token (from `claude setup-token`), kept in the secret store and used with a configuration folder of its own.

### D-049 · Requests are graded into four levels
18 Nov 2026 · M5 · In force
Quick, standard, complex, deep. Obvious requests are graded instantly by their shape; unclear ones by the quick model; if grading fails, the standard level is used. The Claude defaults are Haiku at low effort, Sonnet at medium, Opus at high, and Opus at extra-high. The chat box lets you pick a level, and each reply shows the model that actually answered, the effort and how it was chosen.

### D-050 · On a subscription the deep level is Opus, not Fable
18 Nov 2026 · M5 · In force
On a Claude subscription, the Agent SDK answers a request for Fable 5.2 with Opus 5.5. The deep level therefore runs Opus at extra-high effort. With an API key the deep level can point at Fable (D-056).

### D-051 · A request moves up a level only while it has changed nothing
18 Nov 2026 · M5 · In force
The model can hand a request up one level, and a run that hits its step limit moves up, at most twice.
Why: moving up re-runs the request from the start, so it must not happen once something has been done.

### D-052 · The keyed providers share one loop, on the AI SDK, fixed to exact versions
20 Nov 2026 · M4 · In force
Anthropic, OpenAI and Gemini by key all run through the Vercel AI SDK. Claude by key goes through the same library, not Anthropic's own SDK, so that all three share one loop.
Why a library here but not for Google Calendar (D-062): three streaming formats with tool calls are not easy to speak directly, and they change.
Safeguards: the libraries read addresses and keys from environment variables when given none, so both are always given outright; every request goes through a check that it is bound for the provider's own address; a redirect is an error; their telemetry and default error logging are off.

### D-053 · No provider's built-in tools are ever switched on
20 Nov 2026 · M4 · In force
Web search, code execution and the like stay off. OpenAI is asked not to keep a copy of responses.

### D-054 · One order of providers, and a model per level for each
20 Nov 2026 · M4 · In force
The first provider that is switched on, ready and allowed answers; the next takes over if it cannot.
Instead of: the plan's ordered list of provider, model and effort for each level.
Why: simpler to set and to explain.
Costs: it cannot say "quick requests to one provider, deep ones to another".

### D-055 · Model names for the keyed providers are read, not fixed
20 Nov 2026 · M4 · In force
Saving a key lists the provider's models and suggests a small, a middle and a large one by the shape of their names (for example `gpt-<n>-nano`, `-mini`, plain). A name that does not fit a known shape is not guessed at: the level is left empty, the provider shows as not ready, and you choose from the list in Settings. "Reset to defaults" asks the provider again.

### D-056 · With an API key the deepest level can use Fable
20 Nov 2026 · M4 · In force
The suggestion for Anthropic by key puts Haiku, Sonnet, Opus and Fable on the four levels when the key offers them.

### D-057 · You decide which providers may see calendar and file content
20 Nov 2026 · M4 · In force
"Calendar and file content" means what the calendar and file tools return (each capability declares whether it counts, D-097). A provider you add starts switched off and set to No. A provider set to No is not offered those tools unless another provider that is allowed stands behind it, in which case asking for one hands the request over before anything is read. A conversation that already holds such content stays away from that provider.
What it does not cover: your own messages, your todos, reminders, birthdays and what the assistant remembers about you go to whichever provider answers. If a memory was saved from something read in a file, it travels with the rest of memory.

### D-058 · A reply changes hands only while nothing has been changed
20 Nov 2026 · M4 · In force
A reply moves to another provider, because the first failed or may not see what is needed, only before anything has been done, so no change is ever made twice.

### D-059 · A second opinion from another provider is on by default
20 Nov 2026 · M4 · In force
Once two providers are ready, the independent check (D-030) comes from a different provider than the one proposing the action. It can be switched off under Permissions. It costs one small request to the other provider per risky action. If that provider cannot be reached, the proposing provider is asked instead. A provider that may not see calendar and file content is never shown those details by the check.

### D-060 · A scheduled task chooses its provider before it starts
20 Nov 2026 · M4 · In force
A task allowed to read the calendar or files runs only on a provider that may see them, since nobody is there to hand over to part-way. Tasks follow the same order as chat, so putting a keyed provider first means the daily briefing is billed to it.

Also recorded in M4: `system.status` reports as "engine" the provider that needs no key (the Claude subscription, or the scripted engine in tests). The packaged app's self-test uses it to confirm the scripted engine cannot be selected there.

### D-140 · The Claude Agent SDK is fixed to an exact version too
30 Nov 2026 · In force
`@anthropic-ai/claude-agent-sdk` was written `^0.3.327` while the other provider libraries were exact (D-052). The lockfile held it at 0.3.327 for `npm ci`, but an `npm install` or `npm update` could have moved it. It is now `0.3.327`, the version already installed, so nothing that runs changes.
Why: the Claude engine's safety rests on settings checked by review and `npm run core:live` (`tools: []`, `settingSources: []`, `strictMcpConfig`, `persistSession: false`). A new release could change what those mean, so a move to one should be a deliberate step followed by that check, not a side effect of installing something else.

## Google Calendar

### D-061 · Reading runs, changing asks, deleting always asks, inviting is separate
19 Nov 2026 · M3 · In force
Adding and changing events never emails anyone. Inviting is its own capability and its own tool, off by default, and asks every time. Deleting an event with guests removes it from their calendars without an email. Changing an event that other people are on, or that someone else created, is high risk.

### D-062 · No Google libraries
19 Nov 2026 · M3 · In force
The core speaks to four Google addresses directly: the sign-in page, the token and revoke addresses, and the Calendar API. Requests never follow a redirect.
Why: fewer dependencies, and it is easy to see that nothing else is contacted.
Instead of: `@googleapis/calendar` and `google-auth-library`, named in the original plan.

### D-063 · You sign in to Google in your own browser, with a sign-in client of your own
19 Nov 2026 · M3 · In force
The app never sees your Google password. The answer from Google is received at an address that exists only while a sign-in is under way, can be reached from this computer only, and acts on the one answer that carries a random value made for that attempt. The only address the app will ever open in your browser is Google's sign-in page.
Consequence: a cloud host will need a different sign-in route, because the browser-to-this-computer step only works when the core runs on your machine.

### D-064 · Access is narrower than planned, and chosen when connecting
19 Nov 2026 · M3 · In force
Read-only access asks for the list of calendars and their events (`calendar.calendarlist.readonly`, `calendar.events.readonly`); read-and-change swaps the second for `calendar.events`.
Instead of: access following Permissions automatically. Google has to ask you again whenever access widens, so the choice is made when connecting.

### D-065 · All event text is untrusted, your own events included
19 Nov 2026 · M3 · In force
The plan said "text written by other people". An event you created can still carry someone else's words (an "add to calendar" link, an event made from an email), so no event text is trusted.
Costs: after the assistant has read the calendar, every change in that conversation asks, and "always allow" does not apply.

### D-066 · Approvals show the event as Google has it, and a stale change is refused
19 Nov 2026 · M3 · In force
Before asking you, the app fetches the event from Google, so the approval shows its real title, time and guests. The change is sent with the event's version marker, so it fails if the event changed while the question was open.

### D-067 · Smaller choices about events
19 Nov 2026 · M3 · In force
- Repeating events: the id from a listing refers to one occurrence, so changes and deletions apply to that occurrence. Changing a whole series is possible only with the series' own id and is high risk.
- Birthday import depends on Google's wording. Google names these events "Ada Lovelace's birthday" in English; the name is taken by removing that ending. In other languages the full title is kept as the name. Your own birthday and anniversaries are skipped.
- The Google sign-in client: the plan asked for the consent screen to be "In production" so the sign-in would not expire after seven days. Google now refuses to publish an External app without a homepage and privacy policy on a domain the owner controls. Its Personal mode does what was wanted (only the creating account can sign in, nothing expires, no warning page), but it is not offered to every account. [GOOGLE_SETUP.md](GOOGLE_SETUP.md) leads with Personal mode and keeps External-in-Testing, with a weekly reconnect, as the fallback. Your own connection, made on 20 Nov 2026, uses the fallback.

### D-119 · The calendar is connected under Settings
24 Nov 2026 · In force
You asked for the connection to move out of the Calendar screen. Entering the Google client, signing in, allowing changes and disconnecting are now a Google Calendar block in Settings, beside the model providers. The Calendar screen shows only the next two weeks, and while nothing is connected it says so with a button that opens Settings. The requests and what they are allowed to do are unchanged (D-061 to D-067); only where the buttons sit has moved. What the assistant says when the calendar is not connected now points to Settings too.

## Background work

### D-068 · Unattended tasks are switched per task, not in Permissions
18 Nov 2026 · M7 · In force
Each scheduled task has its own on/off switch and its own list of allowed capabilities in Automations, never wider than Permissions allows. A run is stopped after three minutes, is skipped instead of run late if it was missed by more than six hours, and does not run while the assistant is paused.

### D-069 · Scheduled tasks are made only by you
18 Nov 2026 · M7 · In force
They are created and changed only on the Automations screen. The assistant has no tool for it, so nothing it reads can make it schedule work for itself.

### D-070 · The daily briefing is on by default
18 Nov 2026 · M7 · In force; that it cannot be deleted is replaced by D-117
At 08:00, read-only, on the standard level. It makes one model request each morning while the app is running. Its time and its switch are under Automations.

### D-071 · Repeat rules are handled in-house
18 Nov 2026 · M7 · In force
Repeating reminders use a small, strictly parsed subset of the calendar repeat rule format (FREQ, INTERVAL, BYDAY for weekly rules, UNTIL), and task schedules are "every day at" or "every week on". Anything outside the subset is refused instead of misread.
Instead of: the `rrule`, `croner` and `luxon` libraries named in the plan.
Why: fewer dependencies.
Costs: times follow the computer's own time zone. A cloud-hosted core will need a stored time zone for you.

### D-072 · Reminders and birthday notices are yours, not the agent acting
18 Nov 2026 · M7 · In force
They involve no model, so they keep working while the assistant is paused. Birthdays are announced a week ahead and on the day, once each, not before 8 in the morning, with an off switch. Nothing fires while the app is not running; missed reminders are announced when it next starts.

### D-123 · A reminder fires at its own time, not at the next look
25 Nov 2026 · In force
You noticed a snoozed reminder arrive 52 seconds after its time. The scheduler only looked every 30 seconds, so up to half a minute late was built in, and a timer in a background process can run later still. Now, beside the regular look, the scheduler keeps one timer set for the moment the next reminder is due (`scheduler/scheduler.ts`, `rearm`). It is set again after every pass and whenever a reminder is set, changed, snoozed or cancelled. When it goes off it does an ordinary pass, so nothing else about firing changed: the reminder is still marked before it is shown, and a pass after wake still catches up. The regular look stays for birthdays, scheduled tasks and the inbox, and as the fallback.
Measured from the built app on 25 Nov 2026: the core fired 6 and 15 ms after the due time, and the card was on screen within 150 ms. Before, a ten-minute snooze came back 28 seconds late from source.
Costs: none known. A reminder already overdue that a pass could not take is tried again a second later, never in a tight loop. Not yet seen in the installed app, where the 52 seconds were measured; the rest of that delay, beyond the 30-second look, was not explained.

### D-073 · Clicking a notification opens the screen it is about
18 Nov 2026 · M7 · In force · since D-121 a reminder also shows the app's own card, which has the snooze button
The snooze button on a reminder notification needs a properly signed build. Clicking the notification opens the Today screen, which has the snooze buttons.

### D-121 · A due reminder shows a card of the app's own, and chimes
25 Nov 2026 · In force
You set a reminder in the installed app and nothing appeared and nothing was heard. The app had only handed it to macOS as a notification. macOS can hide one (Focus, its notification settings) or refuse one (the build is signed for this Mac only, and the app never asks for leave), and the app learned of neither, so the reminder was lost while Today said "You were notified". You chose, when asked, a pop-up of the app's own as well.
What: when a reminder or a birthday notice comes due, a small window, the reminder card, appears at the top right on top of other apps, with the notice's text and, for a reminder, Snooze 10 min and Done. It stays until answered; several stack, four on show and the rest counted. Its page plays a two-note chime made with Web Audio, so there is no sound file and nothing depends on the Mac's alert sounds. The macOS notification is still sent, now silent, so the notice also lands in Notification Centre when macOS allows it, and a refusal is now written to the app's own output instead of being swallowed. Scheduled-task and inbox notices are unchanged.
How it is held: the text was written by a model, perhaps from something it read, so the card's page is treated like the chat window. It is the fourth window (`main/reminder-card.ts`): one fixed page from the app's own files (`out/card`, built on its own) at `app://card`, in an in-memory session of its own under the chat window's content policy, with every permission refused, no network, no Node, and no navigation. Text goes in and is shown as text. Its bridge carries back only which button was pressed on which card, and that a sound has ended, with exactly the known fields from its own top frame. A card is known to the page by a number the main process made up, never a reminder's id, and a button counts only for a card on show. Snooze is the same request Today's button makes; Done only puts the card away. The card is a panel that cannot take the keyboard, so it never becomes the window in front and listening in the chat is not ended by it.
Turned down: relying on macOS alone with a pointer to System Settings (still at the mercy of Focus and signing), and drawing the notice inside the chat window (it is usually closed or behind when a reminder comes due).
Costs: one more window to keep locked down. A card stays on screen until you answer it, and when macOS does show its notification you see both. Nothing shows while the app is not running, as before (D-072).
Tried: from source on 25 Nov 2026 (card at the top right without taking the front, chime, a Mac voice), and the same day by you in the installed app, where you reported it working.

### D-122 · A due reminder is read aloud after its chime
25 Nov 2026 · In force · widens "only the reply's own words are read" in D-098 and D-107
You chose, when asked, a chime and then the reminder read aloud. After the chime the fixed word "Reminder" is read, then the reminder's own text, in the voice saved in Settings: the Mac's voices speak in the card's page, the natural voice in the speaking window (D-107), with the Mac's voices as the fallback. A birthday notice only chimes. "Read reminders aloud" under Settings, Voice switches the reading off (on at first); it is an app setting like the others (D-099).
How it is held: the text is cut down by the same filter as a reply (`lib/speakable.ts`: no code, addresses or markup) and to six sentences of 300 characters. The sound is run from the main process (`main/reminder-alerts.ts`), one reminder at a time. It waits, up to a minute, while a reply is being read, a request is being taken or a confirmation is waiting, and the microphone is off from the chime to the last word (the voice session counts it as speaking; listening started from the chat ends). So the app never hears its own reminder, and a reminder can never answer a confirmation. Nothing is read while the assistant is paused, as with replies; the card and chime still come (D-072). Answering the last card silences it.
Why this is safe to widen: a reminder's text is one you or the assistant wrote down to be told later, it is spoken to you and to nothing that listens, and the agent still has no way to make the app speak at a time of its choosing other than by setting a reminder, which is a change like any other and asks where your rules say so.
Costs: anyone nearby hears the reminder. A reminder the assistant set after reading outside content could carry words from it; they are only spoken, never obeyed.

### D-117 · The daily briefing can be deleted, and brought back
24 Nov 2026 · In force
You asked for a Delete on the daily briefing. Before, it could only be switched off, and the core refused to delete it. Now it is deleted like any task of yours and stays deleted across restarts: the core makes a briefing only where there has never been one. "Restore daily briefing" on the Automations screen brings the same task back, switched on, with the time and level it had.
Replaces: the part of D-070 under which the briefing was always there.

### D-118 · Reminders have their own screen
24 Nov 2026 · In force
You could not find your reminders: they showed only on Today, and only the ones due that day. Reminders is now a screen in the sidebar, after Todos. It lists everything still scheduled, soonest first, and under "Earlier" the last thirty that fired or were cancelled. Today keeps its short list and the snooze buttons.
A reminder is changed in place: its words, its time, and whether it repeats every day, week, month or year. A rule the assistant set that this choice cannot express, such as every other Monday, is shown as "Repeats as set" and kept unless you choose another.

## Memory

### D-074 · Memory is notes in the prompt, plus a lookup tool
18 Nov 2026 · M8 · In force
The most recently changed items (up to 60, about 4,000 characters) are placed in front of the model each turn; a tool reaches the rest. There is a cap of 200 items of at most 500 characters each. With "Memory: use" set to Ask, nothing is shown to the model unless it asks through the tool.
The notes are shown inside a fence labelled as information, not instructions, and angle brackets in a note are replaced so no note can close the fence.

### D-075 · The assistant can hide a memory; only you can erase one
18 Nov 2026 · M8 · In force
When the assistant "forgets" something it is only hidden, so it can be restored. Erasing for good is done by you on the Memory screen. The remembered text is never written to the activity log, and a resolved inbox item drops its stored input, so erasing leaves no copy.
Not covered: if you told the assistant something in chat, your message stays in that conversation's stored history. Deleting conversations is not built yet.

### D-076 · Saving after outside content has been read needs your approval
18 Nov 2026 · M8 · In force
The approval shows the exact text, and an item saved that way stays marked. A scheduled task can never add to memory without you.

### D-077 · Secrets are refused by a word list
18 Nov 2026 · M8 · In force
Memory refuses text that mentions passwords, keys, tokens, PINs and the like. It is a safeguard against obvious mistakes, not a guarantee.

## Desktop shell and packaging

### D-105 · Only the SQLite library and the speech model sit outside the checksummed archive
23 Nov 2026 · In force
Replaces D-083. A native library has to be a real file, so the SQLite driver's binary stays outside the archive as before. Since 23 Nov 2026 the voice model (about 330 MB, D-107) sits beside it the same way as `Resources/voice-model`, with its own hashes and the same three checks. The speech model (about 520 MB) sits beside the archive as `Resources/speech-model`: it is data, read in pieces by the listening window, and inside the archive it would make the archive's checksum slow to check. It is guarded by its own hashes instead. `npm run speech:model` keeps a file only if it matches, `npm run package:verify` checks the shipped files and that there are no others, and the main process checks every file against its hash once per run before serving any of it. The speech runtime (a WebAssembly file and its loader) is inside the archive. Everything else bundled is still a development dependency, and Electron is still fixed to an exact version.

### D-078 · The window is treated as hostile
18 Nov 2026 · M0, M9 · Replaced by D-102 (the chat window is unchanged; a second window was added)
It shows model output and other untrusted text, so it runs sandboxed with no Node or Electron access. It can only send a request on the public list and listen for events, through one bridge, and a request is accepted only from the app's own top-level page. Its pages come from the app's own files under a strict content policy: scripts and styles only from those files, nothing inline, nothing from the network. It cannot navigate away, open windows or be granted camera, microphone or any other permission. What it stores does not survive a restart.
Detail: while developing, the policy is looser so that hot reload works. The strict one is what ships and what the app tests assert.

### D-079 · App settings are served by the app, not the core
18 Nov 2026 · M9 · In force
Start at login and the appearance belong to the Mac app, not to the assistant's logic. They travel over a separate, host-only list of requests that is as closed to the agent as the core's own.

### D-080 · Protections are fixed into the installed app
18 Nov 2026 · M9 · In force
Fixed into the packaged binary: no run-as-Node, no `NODE_OPTIONS`, no `--inspect`, load only `app.asar`, validate its checksum, encrypted cookies, no extra privileges for `file://`. Chromium's own debugging switches are not covered by these, so the app checks for them at startup and exits. Electron's default menu, which offered reload, developer tools and links that open a browser, is replaced. The scripted test engine can be selected only in builds run from source.

### D-081 · The build is signed ad hoc
18 Nov 2026 · M9 · In force until a Developer ID certificate is installed
There is no Developer ID certificate on this Mac, so the packaged app is signed for this Mac only, with the hardened runtime on.
Costs: the Keychain treats each rebuild as a new app and asks for the login password once, and the entitlement that lets an app load libraries without a team identity has to stay on. Both go away with a Developer ID certificate, which would also allow notarisation.

### D-082 · The Claude engine ships beside the code archive, untouched
18 Nov 2026 · M9 · In force
As `Resources/claude-engine/claude`, byte for byte as published and still carrying Anthropic's signature. It is about 350 MB of the app's 1.4 GB; since 23 Nov 2026 the speech model (about 520 MB, D-105) and the voice model (about 330 MB, D-107) are most of the rest.

### D-083 · Only the SQLite library sits outside the checksummed archive
18 Nov 2026 · M9 · Replaced by D-105
A native library has to be a real file. Everything else that is bundled was moved to development dependencies so that only the SQLite driver is packaged as a module. Electron is fixed to an exact version.

### D-084 · An installed build is checked from the outside
18 Nov 2026 · M9 · In force
Because it refuses a debugger, the test tools cannot drive it. `--self-test` runs a fixed list of checks inside the app against a throwaway data folder and a stand-in keychain, and `npm run package:verify` runs that under hostile conditions: test switches in the environment, debugger and sandbox switches, run-as-Node, `NODE_OPTIONS`, and a copy with altered code.

### D-085 · Start at login, and how a login launch is recognised
18 Nov 2026 · M9 · In force
The switch is offered in the installed app only. macOS no longer tells an app it was started at login, so a launch within three minutes of the Mac starting, with the switch on, is treated as that one and stays in the menu bar.

### D-086 · Development and installed copies keep their data apart
18 Nov 2026 · M0, M9 · In force
Runs from source use `PersonalAssistant-dev`; the installed app uses `PersonalAssistant`. One copy runs per data folder: a second launch hands over to the one already running.

### D-115 · The core's start waits for you to answer the Keychain
24 Nov 2026 · In force
At the first real launch of the installed app (24 Nov 2026) the core reported "did not start in time": it was waiting for its database key while macOS asked for your login password, which it does after every rebuild of an app signed for this Mac only. The main process allowed the core 20 seconds to start, and the core allowed 30 seconds for each secret.
Now the 20 seconds count only the core's own work. While the main process is reading or writing the Keychain for the core, the start-up clock stops, and it starts afresh once that is answered (`main/startup-clock.ts`, unit-tested). The core gives a request for a secret ten minutes, as it already gave the folder dialog. A start that is still not finished after ten minutes in all has failed, Keychain or not.
Nothing is loosened: the key is still read only through the Keychain, a refused or cancelled prompt still fails the start, and the core still has no secret of its own.

## Voice

### D-098 · Voice uses macOS Dictation and the Mac's own voices
20 Nov 2026 · Replaced: for listening by D-103, for reading replies by D-107 (the Mac's voices stay as the other choice) · a due reminder is read too (D-122)
You asked to speak to the assistant and hear it answer. You chose, when asked: macOS Dictation types what you say into the message box, the Mac's own on-device voices read replies, and you speak, then send. Replies are read by `speechSynthesis` in the window: the system makes the sound on this Mac, and the window is granted nothing for it. Only the reply's own words are read. Code, link addresses, pictures and the marks that shape the page are left out (`lib/speakable.ts`), and so are tool titles, approvals and everything else on screen.
Why: D-078 and D-011 stay in force. The window still cannot be granted the microphone, and nothing new was needed: no entitlement, dependency, outside address, capability or tool. Before building, both halves were tried in the locked-down window on 20 Nov 2026: 180 voices were listed and one was heard, and Dictation, started from the main process, typed spoken words into the message box.
Turned down: a speech model inside the app, cloud transcription and a cloud voice. Each would need the microphone or the network in the window. Ask you before reaching for any of them.
Costs: what is read aloud can be heard by anyone nearby. Where Dictation handles the sound is up to macOS and your Dictation settings, not this app.

### D-099 · Voice settings are app settings
20 Nov 2026 · In force
Speak replies (off at first), the voice and the speed are the app's own settings (D-079), under Settings, Voice. They travel over the host-only list as `host.settings.setSpeech`, which takes only those three, each checked, and the agent can reach none of it. Since 23 Nov 2026 the same request also carries Listen in the app (off at first) and the language you speak (D-102), checked and kept the same way. They are kept in `preferences.json` beside the chosen look. A change now merges into that file instead of rewriting it, and only settings that have been chosen are written. A setting in the file that cannot be understood counts as never chosen, and the others still count. A voice that is no longer on the Mac falls back to the system's default voice, without an error.

### D-100 · The app may start Dictation, but never holds the microphone
20 Nov 2026 · Replaced by D-106
For hands-free talk the window asks the main process to start macOS Dictation (`host.dictation.start`, a host-only request with no parameters). The main process does what Edit, Start Dictation does, and only while the app's window is visible and in front, so the words can only land in the app's own message box. macOS does the listening and types; the app receives text, never sound, and the window still cannot be granted the microphone (D-078). App tests use a stand-in that notes each start instead, honoured only when running from source.
Turned down: listening inside the app, which would need the microphone in the window.

### D-101 · Hands-free never answers an approval, and is never stored
20 Nov 2026 · Replaced by D-106
Hands-free, offered in the chat once you have sent a message, reads each reply aloud and then starts Dictation; what you said is sent when it has stood still for two seconds and a three-second countdown has run, and typing or Escape stops the send. It listens only when nothing is being read and no reply is under way, so it does not hear itself. Sending ends Dictation by taking the keyboard from the message box.
It ends on the switch, Escape, an approval being asked for, pausing, the window losing focus, a refused start and thirty seconds with no words. Approvals stay a click: Dictation only types into the message box, and while a reply is waiting on an approval nothing can be sent. It is off whenever the app starts and is not a setting.
Costs: a sentence that Dictation mis-heard is sent after the pause unless you stop it.

### D-102 · A hidden listening window may hear the microphone
23 Nov 2026 · In force · "Only while the app's window is visible and in front" and "never sent by itself" are replaced by D-112 for always listening
Replaces D-078. The chat window is exactly as D-078 describes and still cannot be granted the microphone; its app test is unchanged. A second window, the listening window, is the only thing in the app that can be granted the microphone, and only sound, only for its own page's top frame. Camera, screen, notifications, the clipboard and every other permission are refused to it.
It shows nothing. It loads one fixed page from the app's own files (`out/listen`, built on its own and never served by the development server) in an in-memory session of its own, at `app://listen`. Its content policy is the chat window's with only what the speech model needs added: `'wasm-unsafe-eval'` to compile its WebAssembly, and `connect-src 'self'` to read the model from the app's files. It cannot navigate or open windows, and its session cancels every request that is not for its own page. It has no Node or Electron access and a bridge of its own with three things on it: take start and stop, hand back text, say how listening is going. The main process takes text only from that window's top frame, only between a start and the page saying it has stopped, and only as a string of message size; a state message must have exactly the known fields. The chat window cannot reach the listening page or the model, and its bridge still has exactly `request` and `onEvent`.
The window does not exist until listening is first started with Listen in the app switched on. It is closed when that is switched off and after ten minutes unused, which also frees the 2 GB or so that the model takes. Listening starts only while the app's window is visible and in front, and stops when that window is left, hidden or minimised, when the assistant is paused, and on Escape. What is heard goes into the message box and is never sent by itself. The agent can neither start nor stop it: it is a host request (`host.listen.start`, `host.listen.stop`, no parameters) and a host setting.
Tests use a stand-in, honoured only when running from source, that "hears" lines from a file and passes them through the same checks, together with Chromium's stand-in microphone. An installed app refuses to start with the stand-in microphone switches.
Turned down: listening in the chat window itself (it shows untrusted text, so a page taken over would hold the microphone), and Whisper as a native program in a process of its own (faster, but it adds a native library and sound crosses a process boundary; not needed, see D-103).

### D-103 · Listening is Whisper medium, on this Mac
23 Nov 2026 · In force · Echo cancelling is on while listening for stop words only (D-124)
Replaces the listening half of D-098. You found that macOS Dictation mis-heard too much and chose a speech model running on this Mac inside the app, knowing that this replaced D-078 (D-102). Turned down: cloud transcription (your voice would leave the Mac) and a separate dictation app (another program on the microphone, and no hands-free).
It runs in the listening window through `@huggingface/transformers` on the Mac's graphics chip (WebGPU). Measured on an M2 Pro on 20 and 23 Nov 2026, in a locked-down hidden window like the one shipped:

| | Words wrong, your voice | Words wrong, Mac voices | Model time per sentence | On disk | Memory while on |
|---|---|---|---|---|---|
| macOS Dictation | about 15 | not measured | | | |
| whisper-small | 6 | 8 | 0.8 to 1.0 s | 401 MB | 2.2 GB |
| whisper-medium (q4f16) | 4 | 5 | 1.6 to 2.0 s | 513 MB | 2.3 GB |
| large-v3-turbo (q4f16) | 6 | 6 | 1.6 to 1.7 s | 564 MB | 2.1 GB |
| large-v3-turbo (fp16 and q4) | 3 | 6 | 1.5 to 1.6 s | 1.6 GB | 4.1 GB |

Your voice: four sentences with names, dates and times, about 97 words. Dictation also dropped whole words, which no model did. Times written as "945" were not counted and are left for later. You chose whisper-medium (q4f16).
End of speech: your pauses inside a sentence (up to about a second) were as long as those between sentences. A 0.7-second wait cut sentences in half and caused errors of its own, and a stretch longer than 30 seconds lost everything after its 30th second. So a stretch of speech ends after 1.2 seconds of quiet and is cut at 25 seconds (`src/listen/endpoint.ts`, unit-tested), and each stretch's text is added to the message box as it comes. The time from stopping speaking to text is therefore about 3 seconds, not the 2 hoped for.
The sound is taken raw, as it was measured, with the browser's echo and noise processing off, and it is never kept.
Since 25 Nov 2026 a larger set measures it, because you still found listening inaccurate and four sentences cannot tell one change from another: fifty sentences, about 620 words with names, dates and long sentences, read by you on each microphone into `voice/listen-set/` (ignored by git). `apps/desktop/tests/listen-trial/` reads each recording with the app's own cutting (`src/listen/cut.ts`) and the shipped model, and counts words wrong by kind: names, ordinary words, words not heard, and first or last words lost. Ways of writing the same thing ("9:45" and "nine forty five") are not counted. It is throwaway measuring code like the wake trial, local only. On a Mac voice reading the example set the shipped model had 22 of 618 words wrong: 9 of the 31 names, and "todo" heard as "toto" or "total" 12 times; your own voice is not yet measured on it.
Showing the model words first: Whisper leans towards words it is shown ahead of the sound. The fixed library has no way to do that, so `src/listen/read.ts` takes the library's two steps by hand when there is something to show (sound to features, then tokens from a start built in `src/listen/prompt.ts`), and keeps only what the model wrote. With nothing to show it reads exactly as before. On the Mac voice, with the set's names and "todo, todos" shown, 22 words wrong became none, names wrong 9 of 31 became none, and the model took no longer. Words at the end of the list weigh most: "todo" listed first was still heard as "toto" ten times, listed last never. This is the best case, a clear voice and names that match exactly; the app does not show the model anything yet.
Sound with no speech: five stretches of noise, hum and clicks were each written as the one word "you". A stretch read as only that word now counts as nothing heard (`nothingSaid`, unit-tested). With words shown, three of the five came back empty and none came back as a shown word.
Your voice on AirPods, 25 Nov 2026, the first run of the set: 94 of 618 words wrong, 28 of them a first or last word. The cause was mostly not the model. Each recording began with 0.4 to 1.2 seconds of pure silence, the AirPods giving nothing while Bluetooth switched to call mode, and the trial opened the microphone afresh for every sentence, as the chat's microphone button does. In 28 of the 50 recordings speech began inside that gap or within a quarter of a second of its end, and those held 73 of the 94 words wrong. So:
- The listening page says "listening" only once sound is arriving, and half a second after that where the microphone had to wake (`src/listen/warm.ts`, unit-tested). What is said before then is still read as far as it arrives; only the word on screen waits, so that it can be trusted as the moment to speak. A microphone that stays silent is waited for three seconds, no longer.
- The trial now holds the microphone open for the whole run and starts only when it is giving sound, so the set measures the model and the cutting, not the headset waking.
On the 22 recordings of that first run the gap did not reach (282 words): 21 wrong as shipped, and the first word of a command was often written as a statement ("Add a reminder" as "I have a reminder"). Showing the model the command words ("Add", "Remind") was tried and turned down: it mended some first words and turned "Remind me" into "Rename me".
Your voice on both microphones, 25 Nov 2026, the second run, with the microphone held open. Words wrong of 618, "to-do" counted as "todo":

| | Mac's microphone | AirPods |
|---|---|---|
| Nothing shown to the model | 10 (1.6%), names wrong 4 of 31 | 22 (3.6%), names wrong 7 of 31 |
| Names and "todo" shown (D-115), as the app now does | 5 (0.8%), names wrong 0 | 11 (1.8%), names wrong 1 |
| The same, with 12 or 16 frames kept either side in place of 6 | 5 | 11 |
| The same, a stretch opening at 12 dB above the room in place of 15 | 5 | 11 |

So the cutting stays as it is: a wider margin and a lower bar were each tried and neither changed the count. What is left is a first word here and there ("Add" as "At" or "I had", "Block" as "Vlog"), "quarter to seven" written "quarter 2 7", and one name of the 31 (Margazhi). AirPods are about twice as wrong as the Mac's microphone, which is the narrow sound a headset sends in call mode and nothing the app can widen.
Not switched on: showing the model the stretch before. It is built and the trial can try it (`earlier`), but every sentence of the set came out as one stretch, so the set cannot say whether it helps. Not tried: gain control and noise suppression, which need the set read again for each; at one or two words in a hundred it was not worth your time.
The model is OpenAI's Whisper medium, Apache-2.0, as converted by onnx-community, pinned by revision and hash (D-104).
Costs: about 2 GB of memory while the listening window is open, and a few seconds to start the first time after it opens.

### D-104 · The speech library and the model are fixed
23 Nov 2026 · In force
`@huggingface/transformers` 4.3.2, fixed exactly, Apache-2.0, as a development dependency: it is bundled into the listening page at build time. It brings `onnxruntime-web` (MIT), which it fixes to the pre-release `1.31.0-dev.20260914-8d85527a0`; that runtime's WebAssembly file ships inside the archive. It also installs `onnxruntime-node` and `sharp`, with their native parts, for development only; neither is bundled or shipped. Left alone, the library fetches its runtime from a CDN and keeps copies in browser storage. Both are switched off, and the two runtime files are copied into the page's own folder.
The model is fetched only by `npm run speech:model`, from the one address in `apps/desktop/speech-model.json` (`huggingface.co/onnx-community/whisper-medium-ONNX` at revision `d3978248a6b5de6df7ec29ddfbde3993845fa806`). Redirects are followed only to Hugging Face's own download hosts, and a file is kept only if its size and SHA-256 match the pinned ones. The app itself never downloads anything. Changing the model, its address or its hashes is a decision.
`npm run speech:check` plays a recording made with a Mac voice into the built app through Chromium's stand-in microphone and checks the words that arrive in the message box. It is local only, not on GitHub, since it needs the model, the Mac's voices and its graphics chip. Running from source with a recording named, the app lets Chromium's audio service read it.

### D-106 · Hands-free listens in the app; the end of speech is heard
23 Nov 2026 · Replaced by D-126: Hands-free is removed · Before that: what it says about approvals was extended by D-109; with always listening on, the voice session (D-113) took the place of hands-free; while the natural voice read a reply, stop words were heard (D-124)
Replaces D-100 and D-101. Hands-free now starts listening in the app (D-102) instead of Dictation, and is offered only while Listen in the app is on. `host.dictation.start` and the code behind it are gone, so the app no longer starts Dictation at all; the dictation key still works in the message box as a feature of macOS, with no help from the app.
The end of what you say is heard, not guessed: the listening window says when speech starts and when it has paused (D-103), and the words of each stretch arrive in the message box. The three-second countdown to sending starts once words have arrived and you have paused, and starting to speak again, typing or Escape stops it. The two-second wait for the message box to stand still is gone. Listening is stopped before sending, and starts again only after the reply has been read aloud, so the assistant does not hear itself.
Everything else in D-101 holds. Approvals stay a click: what is heard only goes into the message box, hands-free ends when an approval is asked for, and while one is waiting nothing can be sent. It also ends on the switch, Escape, pausing, the window losing focus or being hidden, listening stopping for any other reason, and thirty seconds with no words. It is off whenever the app starts and is not a setting.
Costs: a sentence the model mis-heard is sent after the countdown unless you stop it, and any voice the microphone picks up counts as yours.

### D-107 · A hidden speaking window reads replies with a voice model
23 Nov 2026 · In force · "Tool titles and approvals are never read" is replaced by D-114 for a spoken confirmation's title · a due reminder is read too (D-122) · the speaking window also says how many sentences it has finished (D-125)
Replaces the reading half of D-098. You found the Mac's voices mechanical and chose, when asked, a neural voice model shipped with the app and run on this Mac, the way listening runs Whisper. You accepted the costs below when step 1 of `features/natural-voice.md` reported.
A third window, the speaking window, does it. It is hidden and is given nothing: no microphone, no network, no permission of any kind. It loads one fixed page from the app's own files (`out/speak`, built on its own like the listening page) in an in-memory session of its own, at `app://speak`, under the listening window's content policy, unchanged. The phonemizer needs no more than that (D-108). Its session cancels every request not for its own page, and it cannot navigate. Its bridge has two things on it: take a command, say how speaking is going. Only a state crosses back, with exactly the known fields, from that window's top frame: speaking or not, and whether the model failed. Never text, never sound.
Reply text reaches it only from the main process, as a bounded list of bounded sentences (`host.speak.say`), and only while Natural voice is chosen. The chat window decides what is read exactly as before (`lib/speakable.ts`), so tool titles and approvals are never read. The chat window is unchanged: no new permission, no network, the same policy, and its bridge still has exactly `request` and `onEvent`. The agent cannot make the app speak, stop it, or change the voice: these are host requests and host settings.
The window does not exist until Natural voice is chosen and something is first said. It is closed when Natural voice is switched off, with the chat window, and after ten minutes unused. Speaking stops on everything that stopped the Mac voice, and pausing the assistant stops it from the main process too. Hands-free listens again only after the last sound has ended (D-106).
The Mac voices stay, as the other choice in Settings and the default, and they read the reply when the model cannot.
Measured on an M2 Pro on 23 Nov 2026 in a locked-down hidden window like the one shipped: only `model.onnx`, full precision, on the graphics chip (WebGPU) makes sound fast enough. It makes 5.3 seconds of speech in about 1.8 s, and the next sentence is made while one plays; in the app a reply's first sound came 1.4 s after sending. On WebAssembly every file was slower than speech. On WebGPU the half-precision files made only silence, which was missed at first because only their speed was measured; every check now also looks for sound. The figures are in the brief, and `npm run speech:check` has the listening model hear what the natural voice says.
Turned down: the Mac's Premium voices alone (no new power, but less natural), a cloud voice (every reply would leave the Mac), speaking from the chat window (it would need `'wasm-unsafe-eval'` and the model's files in the page that shows untrusted text), and speaking from the listening window (untrusted text in the page that holds the microphone).
Costs: the app grows by about 330 MB, English only at first (American and British voices; other languages keep the Mac voices), and the model takes memory while the window is open. A chat page that was taken over could make the app say words aloud, as it already could with the Mac voices.

### D-108 · The voice model and the phonemizer are fixed
23 Nov 2026 · In force
The model is Kokoro 82M v1.0, Apache-2.0, as converted by onnx-community: `huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX` at revision `1939ad2a8e416c0acfeecc08a694d14ef25f2231`, the files and SHA-256 pinned in `apps/desktop/voice-model.json`: `config.json`, the tokenizer, `onnx/model.onnx` (full precision, 326 MB; the smaller files were too slow or silent, D-107) and six voices you picked by ear (`af_heart`, the default, `af_bella`, `am_michael`, `am_fenrir`, `bf_emma`, `bm_george`). `npm run speech:model` fetches it with the speech model, under D-104's rules. It runs through `@huggingface/transformers` 4.3.2, already fixed (D-104).
The model takes phonemes, not letters. `phonemizer` 1.2.1, fixed exactly, a development dependency bundled into the speaking page: Apache-2.0 itself, with no dependencies and no install scripts, and it carries eSpeak NG compiled to plain JavaScript, with its English data built in. eSpeak NG is GPL-3.0. That does not matter while the app is built for this Mac only, but it would if the app were ever given to others: then the app as given would have to be offered under the GPL, or the phonemizer replaced. It never reaches the network; its only request code is an Emscripten file loader that is never used, and the page's policy would refuse it anyway.
Turned down: `kokoro-js` 1.2.1, the model's own library. Read on 23 Nov 2026, in a page it fetches each voice from `huggingface.co/.../resolve/main/voices/` and keeps it in browser storage, and it asks for the speech library at `^3.5.1` where the app fixes 4.3.2. Its glue is short (phonemes, the tokenizer, the voice's style row for the input's length, the model call) and is written in `src/speak/`, reading only the app's own files.
Packaging: the signing tool (`@electron/osx-sign`) looks at every file in the bundle to decide whether it is code, and the copy of `isbinaryfile` it asks for (4.0.10) crashes on `model.onnx`. An `overrides` entry in the root `package.json` gives it `isbinaryfile` 5.0.7, exactly, which reads the file correctly and was already installed for other build tools. It is a build tool only; nothing of it ships.

### D-109 · A spoken change is confirmed aloud; approvals stay a click
24 Nov 2026 · In force as written while approve by voice is off, which is how the app starts · With that switch on, a spoken yes may also approve what needs a click (D-137, your choice of 30 Nov 2026)
For always listening (`features/always-listening.md`) you chose, when asked on 23 Nov 2026, that a spoken yes confirms low-risk changes only. Every spoken change is read back first; anything riskier still needs a click. This is the core half. Listening in the background, the wake word and the voice session come with step 3, and their own entries.
The one rule: a spoken yes can only confirm a change that would have run without asking had it been typed. Voice adds a check and never removes one.
- `chat.send` takes an optional `spoken`, and the turn carries it. The rules (`policy.ts`) take it as an input. For a spoken, attended turn, a decision that would be "allow" for anything but a read becomes "ask", marked `spokenAnswer`. Every other decision is exactly the typed one, and no other ask is marked. A property test checks, for every input, that spoken is the same as typed or stricter. A spoken read is still allowed. An unattended run is never spoken.
- A change a saved "always allow" would have run also becomes a spoken confirmation, and it still gets the independent check it got before.
- `ApprovalRequest` has `spokenAnswer`. A spoken confirmation never offers "always", and it expires after 20 seconds where a click-only request waits five minutes. Expired is refused, as before.
- `approvals.resolveSpoken { id, decision: approve or deny }` answers it. The broker refuses it, and changes nothing, unless the pending request is marked `spokenAnswer`, so a spoken word can never answer a request that needs a click. The card's buttons still answer a spoken confirmation.
- `resolveSpoken` is not in the API a window can call. It is in a list of its own (`voiceApi`) that only the main process uses: the main process passes the window only `api` and `hostApi` methods, so the chat page cannot make it, and it is not a tool, so the model cannot either. An app test checks the page is refused.
- After a spoken yes, the rules are applied again as if the request were typed, and the change runs only if that is still "allow". If, while it waited, the capability was set to Ask, outside content was read or the assistant was paused, the change is refused.
- The activity log records each decision's `spoken` and `spokenAnswer`, and a spoken answer as an approval `via: voice`.
What is read aloud for a confirmation is the request's title, built by the tool from the checked input, never the model's words. Reading it, and deciding that a heard word is a yes, is step 3's.
Turned down: no confirmation at all with a read-back afterwards (faster, and how other assistants treat lists), and a spoken yes for every approval (a recording or a visitor could then approve a calendar delete or an invite).
Costs: several changes mean several confirmations. Any voice the microphone picks up can confirm a low-risk change.

### D-110 · A spoken confirmation is not sent to the independent check
24 Nov 2026 · In force
The independent check (D-030) runs where it would for the same request typed: before a change that asks, and before one a saved approval runs. A plain low-risk change ran without it when typed, so its spoken confirmation is not checked either. Nothing is loosened, and a model call before every "please confirm" would make each spoken change several seconds slower. If the check raises a doubt about a change that would otherwise be confirmed aloud, the request needs a click instead, as any doubt does.

### D-111 · The wake word is heard by Whisper base, inside the listening page
24 Nov 2026 · In force · The same model reads stop words during a reply (D-124) · A name heard in pieces counts when the pieces spell it, and said alone as words that sound like it (D-136)
For always listening you asked for a spoken name that wakes the assistant, the name to be chosen later. Step 1 of `features/always-listening.md` measured two small Whisper models through the speech library already fixed (D-104), on Mac voices and on fifty of your own tries close by, and you accepted the results on 24 Nov 2026 without the hour-long runs.
- The wake model is OpenAI's Whisper base, Apache-2.0, as converted by onnx-community: `huggingface.co/onnx-community/whisper-base-ONNX` at revision `e2227b9835949f10a62424b0a84b5ed5b62e1267`, q4f16, its seven files and SHA-256 pinned in `apps/desktop/wake-model.json` (about 83 MB). `npm run speech:model` fetches it under D-104's rules, it ships beside the speech model, `npm run package:verify` requires exactly its pinned files, and the listening session serves it only once every file has matched. It has a manifest and folder of its own, like the voice model, rather than sharing the speech model's.
- In wake mode the listening page reads every stretch of speech with it and compares the start of the text with the wake phrase (`src/listen/wake.ts`, unit-tested). Each word may differ from the phrase's by a quarter of its letters, so "hey" must be heard exactly, and one filler may come first. A phrase that starts with "hey" also counts when Whisper writes it "hay", "he", "he is", "here", "here is" or "here you", the ways it wrote your "hey" in step 1 (56 of 60 tries with them, 50 without, no false wake added on the measured talk). The model gives at most 24 tokens a stretch, since tiny once repeated a word for 3.4 seconds.
- A stretch that does not begin with the phrase is dropped inside the page. One that does is read again by Whisper medium and only the words after the phrase are handed out; the phrase alone hands out an empty string. The main process takes text from the page in wake mode only for the voice session, and the bridge is unchanged: start and stop, a string, a state.
- The wake phrase is a setting: two to four words of letters, "Hey Assistant" until you rename it. It is checked by its shape, never run as a pattern.
Turned down: tiny (woken five times as often by near misses, and it could not hear a rare name across a room), the English-only exports (they do not run with the fixed library), openWakeWord (a new dependency, its ready-made models are non-commercial, and a name needs a trained model).
Costs: about 1.2 GB of memory while always listening is on, and about 3.9 GB while medium is loaded too. False wakes from real talk and television, and waking across a room, are not yet measured.

### D-112 · Always listening runs in the background, switched on only through a native dialog
24 Nov 2026 · In force
Replaces, for always listening only, D-102's "listening starts only while the app's window is visible and in front" and "what is heard is never sent by itself". With always listening off, D-102 and D-106 hold exactly as before.
- `alwaysListen` (off at first) and `wakePhrase` are host settings beside the others (D-099). Always listening needs Listen in the app; switching that off switches it off too.
- Switching it on shows a native macOS dialog from the main process, saying that the microphone stays open and that any voice that says the phrase counts as yours. Only "Listen Always" switches it on; anything else leaves it off. A page cannot answer the dialog, so a page that had been taken over cannot keep the microphone open for good. Switching it off needs no dialog. Changing the wake phrase while it is on asks the same way, since the phrase decides what heard in the background may leave the listening page: a page taken over could otherwise set two common words and hear far more. App tests answer the dialog through a stand-in file, honoured only when running from source.
- While it is on, the listening window belongs to the voice session (D-113): it listens whether the app's window is open, hidden or behind other apps, and leaving the window does not stop it. The chat cannot start its own listening meanwhile. What is heard goes to the session in the main process, never straight to the chat.
- The menu bar says "listening" while it waits and "awake" while it takes words, and has Stop Listening, which switches always listening off. Pause stops it at once.
- With the app opened by macOS at login and always listening on, the chat window is loaded hidden, so a request has somewhere to go. Voice never shows or focuses the window.
Costs: the microphone is open whenever the app runs, and macOS shows its orange dot all the time.

### D-113 · The voice session lives in the main process, and only fixed words answer a confirmation
24 Nov 2026 · In force · The wait for a request ends on a closing word, waits for a sentence under way, and drops what is still being read at its end (D-134) · The words that count as yes gained "yup", "approve" and "approved" on 29 Nov 2026 (D-132) · "Keeps it off while anything is read aloud" is replaced by D-124 for a reply read by the natural voice · Hands-free, which it says is hidden while always listening is on, is removed (D-126)
A small state machine in the main process (`src/main/voice-session.ts`, unit-tested with its own clock) runs always listening, because the chat page's timers cannot be trusted while its window is hidden. Its states: waiting for the phrase, taking a request (8 seconds after the phrase alone, with a beep), replying, the follow-up (8 seconds after a reply has been read, without the phrase), confirming, and needs-click.
- It owns the microphone and keeps it off while anything is read aloud: the chat says when it starts and stops reading (`host.voice.speaking`), and the natural voice's own state counts too. If the chat never says it stopped, the microphone comes back after two minutes. Getting this wrong opens the microphone early or late; it approves nothing.
- A request heard after the phrase is handed to the chat as `host.listen.heard` with `send: true`, after selecting the chat section (`host.navigate` now takes `chat`). A request that is only "cancel" or "never mind" is dropped.
- It follows the core's `approval.requested` only while replying to its own request. For one marked `spokenAnswer` (D-109) it waits until the request has been read out, then takes one utterance. The whole utterance, lower case and without punctuation, must equal "yes", "yes please", "confirm" or "confirmed" to approve, or "no", "cancel" or "stop" to deny. Anything else is asked once more, and then is a no. Silence for 8 seconds is a no. Only then does it call `approvals.resolveSpoken`, which the core refuses for anything not marked for a spoken answer. The page never decides what counts as yes. A request that needs a click is never answered: the session waits with the microphone off.
- Confirmation words are English only, so in another listening language a spoken confirmation is treated as needing a click.
- After ten minutes without a request, the session closes the listening window and opens it again in wake mode, which is the only way the speech model's memory is let go: step 1 found that disposing of it inside the page freed nothing. The wake word is not heard for the two seconds or so this takes.
Reading the confirmation and the fixed sentence for a click aloud, and sending at once, are the chat's part (step 4 of the brief).
Turned down: the session in the chat page (its timers stop while it is hidden), Whisper medium in a window of its own (sound would cross from one window to another), matching yes and no in the listening page (a page would then decide an answer).

### D-114 · The chat sends a spoken request at once and reads a spoken confirmation's title
24 Nov 2026 · In force
The chat's part in always listening (step 4 of `features/always-listening.md`). Replaces, for spoken confirmations only, D-098's and D-107's "approvals are never read".
- A request the voice session heard after the wake phrase arrives as `host.listen.heard` with `send: true`. The chat puts it in the message box and sends it at once, marked spoken, with no countdown: the wake phrase is the intent, and the 1.2-second pause is the gap. The core then asks before any change (D-109).
- While the session is on, every reply is read aloud whatever Speak replies says, as hands-free does, and the chat tells the session when it starts and stops reading (`host.voice.speaking`).
- For a spoken confirmation the chat reads the request's own title, built by the core from the checked input, followed by "Please confirm", and "Please say yes or no" the second time. It reads only a request the core marked `spokenAnswer`. For a request that needs a click it reads one fixed sentence, "This needs your approval in the app", and nothing of the request. Whether a heard word is a yes is still the session's to decide, never the chat's.
- The approval card says when a request can be answered aloud. Its buttons still work.
- While always listening is on, the chat's own microphone button and Hands-free are hidden, since the session is listening already; a status line says what it is doing. With it off, both are as before.
- Settings, Voice gains Always listen, the wake name and a plain account of what it costs: the microphone stays open, macOS shows its dot, and any voice that says the name counts as yours.
Turned down: making Hands-free a client of the session, as the brief suggested; with always listening on it would do nothing the session does not.

### D-124 · A stop word interrupts a reply; nothing else is heard while it speaks
25 Nov 2026 · In force · Replaces "it listens again only after the reply has been read aloud" in D-106 and "keeps it off while anything is read aloud" in D-113, for a reply read by the natural voice · "A stop does what the Stop button does" is replaced by D-125: the reading stops and can be read on · What it says of hands-free is replaced by D-126: only the voice session listens for stop words
You asked to be able to interrupt the assistant while it speaks, and chose a fixed list of words ("no", "wait" and the like) over any speech, in both always listening and hands-free. Until now the microphone was off whenever the app spoke, and `features/always-listening.md` left interrupting out because it "needs echo cancelling".
What: while a reply is under way and the natural voice is the one that reads, the listening window listens in a third way, interrupt mode. It can do one thing: stop the reply.
- The words are fixed, in `src/listen/interrupt.ts` (unit-tested): stop, wait, no, hold on, hang on, pause, quiet, enough, that's enough, never mind, cancel, one moment, one second, excuse me, and the wake phrase, in hands-free too. What was heard must begin with one, after at most one filler ("okay, stop"). Two or three words that end with the phrase's last word also count ("Dear assistant"), because the first word is the one that gets clipped. English only, like the confirmation words; in another language only the wake phrase interrupts. "Okay", "yes" and "you" are left out, since the model writes them for noise, and no word on the list can approve a confirmation (tested).
- The listening page reads each stretch with the wake model and drops anything that does not match, as in wake mode (D-111). A stretch of at most 1.4 seconds that did not match is read once more with the stop words and the phrase shown to the model (`src/listen/interrupt-read.ts`; added 28 Nov, see the second measurement). The main process matches again and passes on only that a stop was heard, never the words. So whatever follows the stop word is thrown away: "wait, make it Tuesday" stops the reply, and you say "make it Tuesday" after the beep.
- A stop does what the Stop button does: the natural voice is stopped by the main process, and the chat is told (`host.voice.interrupted`, which carries nothing) and stops the turn with `chat.cancel`. With always listening the session then beeps and takes what you say next without the phrase, once the voice is silent; hands-free listens again as it does after any reply.
- In interrupt mode the sound is taken with the browser's echo cancelling on, and cut short and quickly (400 ms of quiet ends a stretch, 3 seconds at most). Requests are still taken raw, as measured in D-103.
- The setting is "Say stop to interrupt" (`interruptByVoice`, on at first, a host setting like the others, D-099).
Why this is safe: nothing heard while the app speaks is ever a request or an answer. A stop word resolves no approval (a request waiting in the stopped turn ends as cancelled, like any stopped turn). So the worst the app's own voice, a visitor or a recording can do during a reply is silence it.
What stays off: the microphone is still off while a confirmation is read out ("Please confirm" holds a yes word), for a request that needs a click, and for a reminder's chime and words (D-122), in every mode. And it is still off while a Mac voice reads a reply, because of what was measured.
Measured on 25 Nov 2026 on an M2 Pro's own speakers at volume 81, with `apps/desktop/tests/interrupt-trial/` (throwaway, like the other trials): one hidden window played ten seconds of speech, another in its own process held the microphone, and frames were counted as the endpointer counts speech (15 dB above the room). Nobody spoke, so every such frame is the app hearing itself.

| Played by | Echo cancelling | While speaking | Heard as speech | Longest quiet |
|---|---|---|---|---|
| Web Audio in another window, as the natural voice is | off | -36 dB | 59% | 1.0 s |
| the same | on | -61 dB (the room was -58) | 0% | all 10.8 s |
| A Mac voice (`speechSynthesis`) | off | -31 dB | 77% | 0.4 s |
| the same | on | -31 dB | 75% | 0.4 s |

So Chromium cancels what the app's own windows play and nothing of what macOS plays for it. With a Mac voice the microphone would hear the reply three quarters of the time, could never find the end of your word, and could stop itself on a sentence beginning "No"; so a Mac voice cannot be interrupted, the setting says so, and the main process refuses to listen for stop words then.
Measured again on 28 Nov 2026, after you tried it and found it stopped only some of the time, though quickly when it did, and that the phrase was missed too. `interrupt-trial/run.cjs` plays a reply as the speaking window does and listens exactly as the app does, while a Mac voice outside Chromium, which the canceller knows nothing of, says a stop word every few seconds: 79 words in four voices over five minutes, at volume 50.

| Reading of each stretch | Stopped | Stops nobody asked for |
|---|---|---|
| The wake model, shown no words (as first built) | 41 of 79 | 0 |
| Shown the stop words, every stretch | 63 of 79 | 0, but 2 in 28 seconds of a run with other sound in the room |
| Whisper medium, shown no words | 51 of 79, 0.7 s slower | 0 |
| As now: plainly, then a short stretch again with the words shown, and the clipped phrase | 66 of 79 | 0 in both |

The canceller takes the reply out (the room stayed at -62 dB) but also clips the start of what is said over it, so the model wrote "stop" as "strong" or "John", "wait" as "wing", and "Hey Assistant" as "Dear assistant". Eight of the thirteen still missed were in one robotic voice that the canceller removed almost whole. From the end of the word to the stop took 0.5 to 0.7 seconds. As a worst case the reply was played for two minutes with echo cancelling off and nobody speaking: of 49 stretches of the app hearing itself, one ("past nine") was read as a stop. A second voice from the same speakers is not a person in the room, so this is a stand-in for your voice, not a measure of it.
Not yet measured: how often it stops itself over a long run of real replies, and AirPods. These are in the roadmap.
Once the page has been told to stop listening for stop words it hands back nothing more, so a stop word finished late cannot arrive after the host has begun listening for a request (found in the security review of this change).
Also in this change: the listening module and its page now count starts and stops, so one overtaken while it waited for a model or for the page does nothing. Listening changes its way more often now (words, then stop words, then words), and before this a stop that arrived while a model loaded could be followed by the microphone opening.
Turned down: stopping on any speech (any voice in the room, or leaked echo, would cut every reply, and the words would have to become a request); keeping what follows the stop word as the request (a reply that says "Wait. Add milk" and leaks past the canceller would then be a request from the app to itself); matching only in the page (a page would then decide, D-113); echo cancelling for requests too (it would change the sound the speech model was measured on, D-103).
Costs: shown the stop words, the model will now and then write one for a short sound that was not one, so a reply can stop that nobody stopped; that is why only short stretches are read that way. The microphone is open during a reply, in hands-free too, though only stop words leave the page. Anyone's "stop" stops the reply. What you say after the stop word in the same breath is lost. A stop is acted on after you finish the word and the model has read it, not at your first sound. Switching between ways of listening reopens the microphone, so a Bluetooth headset can lose the first moment after the beep (see the known limits).

### D-125 · "Continue" reads a stopped reply on; a stopped turn may only finish its words
28 Nov 2026 · In force · Replaces "a stop does what the Stop button does" in D-124, for a stop by voice · "In hands-free the chat matches the word itself" is replaced by D-126: only the main process matches it
You found that after stopping a reply by voice, saying "continue" was sent as a new message, and the model looked everything up again and answered from the start: it is replayed only the words of earlier messages, never what the tools returned. You chose that "continue" reads the same reply on with no model involved, and that a reply still being written when you say stop finishes writing in silence but takes no further action.
What, in the core: a new client request, `chat.settle`, beside `chat.cancel`. It is never a tool, and it can only take powers away.
- A settled turn goes on writing. From that moment the gateway refuses every tool it asks for, before anything is looked at, and logs each as rejected with "The user said stop." The model is told to finish in words.
- A request waiting for approval when the turn is settled ends as cancelled, exactly as when the turn is stopped. A call that was being checked when stop was said is refused before it runs.
- A settled turn is not handed to another model (no escalation, hand-over or fail-over), since that would start the answer again.
- It cannot be undone for that turn. A turn that is not running is left alone.
What, in the app:
- A stop word no longer ends the reply. The chat stops the voice and keeps the sentences not yet read, beginning with the one it was in (`Speaker.pause`, `ChatPage.tsx`). If the turn is still writing it is settled, and what it still writes is added to what is kept instead of being read. A turn that has written nothing yet is cancelled as before: there is nothing to read on.
- To know which sentence it was in, the speaking window now also says how many of the sentences it was given it has read to the end: a whole number beside "speaking", checked for its exact shape by the main process and passed on in `host.speak.state`. It still passes out no text and no sound. This changes one of the rules in `CLAUDE.md`, which is why it is written here.
- The resume words are fixed, in `src/listen/resume.ts`: continue, please continue, continue please, go on, carry on, resume, keep going. They must be all that was said, like a confirmation's words, and exist in English only. "Go ahead", "okay" and "yes" are left out because they sound like approval, and no resume word answers a confirmation (tested).
- With always listening, the voice session matches the word in the main process and tells the chat with `host.voice.resumed`, which carries nothing; the page cannot send it. The session goes back to "replying", so a stop word can stop the reading again. The stopped reply can be read on until a new request is sent or the app is paused, so the phrase and "continue" still work after the eight seconds of listening have passed.
- In hands-free the chat matches the word itself, before what was heard goes into the message box: hands-free already puts everything heard there and sends it, so the page gains nothing by this.
- Only a reply's own sentences are kept to be read on. A confirmation that was being read out, or the sentence for a request that needs a click, is never among them (found in the security review of this change, which reported nothing else to fix for safety).
- A resume word reads what is already written. It is no message: nothing is sent to the core or to a model, so nothing is looked up again.
- Anything else said after a stop is a request as before. If the stopped turn is still writing, the chat ends it first and then sends.
Why not let the stopped turn carry on as it was: "stop" said aloud can mean "stop reading" or "stop what you are doing", and the app cannot tell which. Finishing the words costs nothing and loses nothing; a change made after you said stop could not be taken back.
Turned down: keeping what the tools returned so the model could continue (slower, a model call, and it may still repeat itself); cancelling as before and reading on only what had been written (a reply cut off part-way would stay cut off).
Costs: a turn stopped while it was still looking things up will say it was stopped rather than answer. The Stop button and Escape still end the reply outright. The sentence you stopped in is read again from its start. A reply read by a Mac voice cannot be stopped by voice (D-124), so there is nothing to read on. In another language than English a stopped reply cannot be read on by voice.
You tried it by ear from source on 28 Nov 2026, in always listening, and reported it working: stopping early then continuing, stopping several times in one reply, and stopping then asking something else. What is left to try is in the roadmap, item 12. In the app tests only a reply that had finished writing is stopped and read on; a reply stopped while still writing is covered in the core's tests and the voice session's.

### D-126 · Hands-free is removed; always listening is the one way to talk without Send
28 Nov 2026 · In force · Replaces D-106, and what D-124 and D-125 say of hands-free
You could not find the Hands-free button, because it is hidden while always listening is on (D-113), and asked whether it was still needed. Told what each does that the other does not, you chose to remove it.

- The button, its countdown and its status line are gone from the chat, with `useHandsFree.ts`. What the microphone button hears is put in the message box and waits for Send, as before.
- The page can no longer ask the host to listen for stop words. `host.listen.start` takes no parameters at all, and one that carries any is refused. Listening while a reply is read is started only by the voice session in the main process.
- A resume word is matched only in the main process. The chat page no longer reads the list.
- Reading every reply aloud whatever Speak replies says is now the voice session's alone.

Why: always listening does the same job through the main process, which owns the microphone and decides what a heard word may do. Hands-free was a second path by which heard words became a sent message, decided in the page, and every change to voice had to be built and tested twice. Removing it takes a power from the page and leaves one path.

Costs: with always listening off, nothing is sent by voice, and a reply cannot be stopped or read on by voice; both need always listening. Talking without the wake phrase, with the microphone open only while the window is in front and for at most thirty quiet seconds, is gone: always listening keeps the microphone open whenever the app runs, and asks for the phrase except in the few seconds after a reply.

The app tests of a stop word and of reading on, which ran through Hands-free, now run with always listening on and the natural voice, with the same checks. The test that a Mac voice cannot be listened over now shows two things: the page's request is refused whatever it carries, and with always listening on nothing is heard while a Mac voice reads.

Found in the reviews of this change, older than it, and closed the same day in `listening.ts`: where the microphone button and always listening meet. A start from the button that was still waiting when always listening was switched on is refused once its waits are over. And when the session takes listening over from the button, whatever the page hands back before it says "off" is dropped: it is the tail of what the button heard, and in wake mode it would have counted as following the wake phrase. Neither is believed reachable, since always listening is switched on through a macOS dialog that stops the button's listening first. For that the page says "off" only after it has handed back everything a stop left it reading, however many stops it was sent; a first attempt was undone by a second stop that made it say "off" early, which the review caught. The second has no test: the listening stand-in is off at once, so it never has a tail. It holds by review.

Turned down: keeping it and saying in Settings when it is offered (two paths stay); making it a client of the voice session (D-113 turned this down already: it would do nothing the session does not).

### D-134 · A closing word ends the wait for a request, and nothing heard at its end counts as following the phrase
29 Nov 2026 · In force · Extends D-113 · Measured on your recording the same night: the cutter's unbroken-run option does not tell typing from a voice and is removed, and a filler alone after a reply is ignored instead
You said "Nothing, thank you" after a reply. It was sent as a request, the assistant answered, the eight seconds opened again, typing was heard and written as "Okay", that was sent too, and so on.
Three causes, found by reading.
- There was no way to say "that is all": in the eight seconds after a reply, or after the phrase alone, every stretch but "cancel" and "never mind" was sent.
- When the eight seconds ended with a stretch of sound still open, the microphone was restarted for the wake phrase, the listening page finished reading that stretch, and the main process labelled what came back by the mode it was in by then. So sound heard without the phrase arrived as if it had followed it and was sent, and since D-132 could even open a new chat. Typing across the eight-second mark is this case. A sentence of yours across the mark was cut in half the same way.
- A stretch counts as speech when 300 ms of it is loud in all, not in a row. Key clicks less than 1.2 s apart add up, pass, and the speech model writes a word for them. Only "you" was known as its word for a noise (D-103).

What changed.
- Closing words. A fixed list, matched in the main process like the others (`CLOSING_WORDS` in `voice-session.ts`): nothing, nothing else, nothing thank you, nothing thanks, no thank you, no thanks, leave it, leaving it, that's all, that is all, that's it, that is it, that's all thank you, that's all thanks, thank you, thanks, I'm good, I am good, bye, goodbye. When one is all that was said where a request is waited for, the wait ends and nothing is sent; said in one breath with the phrase, it is dropped. Like the other fixed words they are never among the words the speech model is told to expect. Not "no" alone, which can answer a question the assistant asked; a bare "okay" is a filler, below. "Thank you" and "bye" are also what the speech model tends to write for a noise, which now ends the wait instead of starting a turn.
- The end of the wait. Whenever the session leaves the wait for a request to listen for the phrase again, what the page is still reading is dropped, the way the end of dictation already did it (D-130). Nothing heard without the phrase can arrive as having followed it.
- A sentence under way is waited for. The listening page already said when speech starts and stops; the session now takes that (`hearing`), and it moves nothing but the end of this wait. If you are mid-sentence when the eight seconds end, or a stretch has just ended and is still being read (five seconds are allowed, since the speech model may first have to load), the wait is held for that one sentence, at most thirty seconds, and its words are taken as what they are: a follow-up, or the request after the phrase alone. Sound that goes on, or starts again, is not waited for a second time, and a second stretch that ends in those five seconds does not lengthen them; its words are taken only if they arrive before the five seconds are up.
- The same drop when the microphone is turned off. Whenever the session turns the microphone off (a reply, a reminder, a confirmation being read, pause), what the page is still reading is dropped until the page says it has stopped. Before, if listening started again within the second or two that reading takes, those words arrived in the new mode, and in wake mode that was as if they had followed the phrase. Found in the review of this change, older than it, in `listening.ts`; by review, since the listening stand-in hands over whole lines and has no tail.
- The closing words, measured. On your second recording of 29 Nov 2026 you said "Nothing, thank you", "No, thank you" and "Leaving it" three times each. The speech model wrote all nine as words on the list.
- Typing, measured, on the minute of typing that ends the same recording (`voice/`). Heard by a microphone that had been open for a minute, it made no stretch at all. Heard as it is when the microphone has just opened, which is how it is after every reply, it made one from nearly every starting second. The cutter takes the room's quiet as -60 dB at first and lets it creep up by about 0.6 dB a second; your key clicks sit at -35 to -44 dB, your voice at -18 to -30; so for the first eight seconds or so clicks count as loud, and the wait is eight seconds. The speech model wrote those stretches as "Okay." eleven times in twelve and "Thank you." once. That is the loop you reported, reproduced.
- The unbroken-run check is removed. The first version of this entry built it switched off (`minRunMs` in `endpoint.ts`), on the thought that a click is loud for an instant and a syllable lasts. Measured, it does not hold: in the typing stretches the longest unbroken loud run was 64 to 256 ms, and in your speech it was as short as 160 ms ("Nothing. Thank you."), 128 ms on the first AirPods set. No length keeps the one and drops the other.
- A filler alone after a reply is ignored (`FILLER_WORDS` in `voice-session.ts`): okay, ok, hmm, oh. In the follow-up only, the words of a stretch that is only one of these change nothing: they are not sent, the wait is not ended, and no timer is moved. The sound of typing is still a stretch under way, so at the end of the eight seconds it can hold the wait as a sentence does, once. This is the step the plan held back until the recording asked for it. After the wake phrase, alone or in the same breath, it is still sent: that was said on purpose.

Costs: after a cough, a knock or typing near the end of the eight seconds the wait stays open about six seconds longer (typing that never pauses, up to the thirty), and whatever is said in them is a follow-up. A sentence that ends more than five seconds before its words arrive is lost; none has been seen to take that long. A bare "thanks" can no longer be sent to the assistant by voice in those eight seconds; typed, it still can. A bare "okay" said after a reply no longer answers a question the assistant asked: say "yes", or more than the one word ("okay, do it"); typed, it still does. Typing is still heard as speech; only what it is written as is now harmless there. After the phrase alone (the name, the tone, then keys and no words) it is still written "Okay" and sent. While dictating it lands in the draft as "Okay." lines, yours to delete: fifteen such stretches were read as the app reads dictation, thirteen came back "Okay." and two "Thank you.", and none was taken as "save" (D-135). A noise the speech model writes as some other word is sent as before.
Not done: keeping typing out of the cutter. Two more things were measured for it. How sharp each frame is (its largest sample over its average) does not separate typing from a voice. Loudness does on this recording: the fifth loudest frame of a spoken stretch was never under -29 dB on the Mac's microphone and of a typing stretch never over -38. But that is nine decibels, on one keyboard, one microphone and one sitting, and a gate there would silently drop a soft or distant voice, which is worse than a word that is ignored. Also not done: ignoring a filler after the phrase alone. Asked the same night, you chose to leave it, so after the name alone a bare "okay" is still sent, whether said or typed on the keys.
Guard: `voice-session.test.ts`: "the voice session: ending a conversation", "the voice session: the end of the wait for a request"; "sends nothing for a filler heard alone after a reply, as typing is written, and lets the wait run on", "takes a filler as a request when it followed the wake phrase", "sends nothing when typing runs across the end of the wait and is written as a filler"; `listen-words.test.ts`: "never leans the model towards a word that ends a conversation"; app test: "ends the follow-up on "nothing, thank you" and sends nothing…".

### D-136 · A wake name counts in pieces that spell it, and alone as words that sound like it
29 Nov 2026 · In force · Extends D-111 · Measured on your voice the same day: 57 of 62
You renamed the assistant "Hey, Alfred" and it often did not wake, even close by. You asked whether to change the name or fix something.
First, before any recording: the match (D-111) compares word with word, so a name the wake model writes in two pieces, "Al Fred", never matched. Up to three words heard, run together, count as one word of the phrase when they spell it exactly. Why exactly: the quarter-of-the-letters allowance stays for a name heard as one word. Given to pieces as well, "Hey, assist a friend" and "Hey, assist and tell" would wake "Hey Assistant"; both are tests.
Then measured, on 62 tries of "Hey, Alfred" into the Mac's microphone (the recording is in `voice/`): 50 woke, 81 in 100. None of the 12 misses was the name in pieces that spell it. Seven were "Hey, I'll fret" (one of them "Here, I'll fret"), two "Hey, I'll friend", and one each "Hey, our friend", "Hey, old friend" and "Here you are, Fred".
You chose to keep the name and take the sound match ("Take the sound match").
How (`soundOf` in `src/listen/wake.ts`): a word of the phrase may also be taken by its sound, as one to three words heard run together. Every vowel counts as the same vowel, d as t, and a doubled letter as one, so "I'll fret" and "Alfred" are alike; nothing else is folded. Only a word of five letters or more whose sound holds four letters besides the folded vowel is taken this way ("Alfred" has four), so "Eddie" is not woken by "idea". Letters outside a to z are never folded and count among the four, so for such a name the sound match is little more than its spelling. And this counts only when the phrase is the whole of one stretch of speech: if anything follows without a pause, the name must be spelled, as before. So "Hey, I'll fret." wakes and "Hey, I'll fry it up for you" does not. On the recording 57 of 62 now wake, 92 in 100. The two "I'll friend" and the other three are left as misses: taking them would need a letter of allowance on top of the sound, and then "Hey, I fried" and "Hey, afraid" would count too.
What this replaces: this afternoon's test had "Hey Al Frid" never waking. Said alone it now wakes, since it sounds like the name; with anything after it, it still does not. That test changed with your yes, not to get the change through.
Checked for false wakes, in the manner of D-111, with the recordings made again by `tests/wake-trial/synth.ts`: an hour of Mac voices reading the documents (187 stretches) woke neither "Hey Alfred" nor "Hey Assistant", before or after. Sixty sentences built to sound like "Hey Assistant" woke it twice before and twice after, and "Hey Alfred" never. The earlier recording of your "Hey Assistant" is unchanged at 56 of 64 stretches. A sweep of the Mac's word list for what else sounds like "Alfred" after "hey" found only pairs such as "all fruit", "ill fraud" and "all fried" (three words such as "I'll fry it" count the same way); for "Assistant", nothing anyone says.
Costs: a stretch that is only "hey" and words that sound like the name now wakes, and what is said after a pause is then taken as the request, as after any wake. The same match is the one that lets the wake phrase stop a reply being read (D-124), so such a stretch can stop one too; it can do nothing else there. With a request in the same breath ("Hey Alfred, add milk") the name still has to be spelled, and how the wake model writes yours then has not been recorded: say the name, wait for the tone, then ask, until it has. A name with fewer than four consonants in its sound ("Robin", "Eddie") gets no help from this. Other voices, other names and another language's vowels are unmeasured; the folding is English-minded.
Recorded again the same night, eight more tries of the name alone: six woke, and the wake model wrote the other two "Hey, I was afraid.", which does not sound like the name by this rule and is left as a miss. That makes 63 of 70 in all. The name with a request in the same breath was not on that recording either.
Not done: a rename. If a later recording with requests shows the name still missed, the choice is between loosening this to talk that goes on, or a name the model spells one way: three syllables, a hard consonant first, not an ordinary word.
Guard: `wake.test.ts`: "takes a name heard in pieces when they spell it exactly…", "does not wake on a near miss because its words can be run together", "takes a name written as other words that sound the same, when the phrase is all that was said", "never wakes by sound when anything was said after it", "takes by sound only what sounds the same, and never a word with few consonants".

### D-137 · Approve by voice: with its switch on, a request that needs a click is read out in full and a spoken yes approves it
30 Nov 2026 · In force · Your choice · Off until you switch it on · Replaces what D-109 turned down ("a spoken yes for every approval") · Tried by ear from source the same day: "Working fine now"
You said "Hey Alfred, is there coffee in the grocery list", then "Add it then". The app said "This needs your approval in the app", your "yes" did nothing, and the menu bar said "listening". The yes was heard and refused on purpose: the chat had read a note, so the change needed a click (D-127, D-032), which no word could give (D-109), and a follow-up stays in its chat (D-132). You said: "The whole point is I do not want to click anything. Everything should be hands-free."
You chose: one switch, Settings, Voice, "Approve by voice", off until you turn it on. With it on, a request from a spoken turn that would need a click is read out in full and answered with the same fixed words as a small confirmation. With it off, which is how the app starts, everything is as D-109 has it, and every test of that still holds unchanged.
- The rules (`policy.ts`) take `voiceApproval`. For a spoken, attended turn whose typed decision is "ask", the decision is the same ask, marked `spokenApproval`. Nothing else changes: a deny is a deny, the small confirmation (`spokenAnswer`) is as it was, an unattended run is never marked. A property test holds, for every input, that the decision, risk and reasons are the typed ones.
- The independent check runs as before. A request it calls dangerous loses the mark and needs a click; you were offered to take that floor out and have not. One it calls suspicious keeps the mark, and the read-out says "A second check found this suspicious." in those fixed words, never the check's own.
- `approvals.resolveSpoken` answers a request marked either way, and still nothing else. A request marked `spokenApproval` keeps its buttons and its five minutes. A spoken yes never saves a standing approval; where the card offers "always allow", that is still a click.
- After the spoken yes the rules are applied again. The change is refused if it is now denied (paused, capability switched off), if the switch has gone off, or if it now carries a higher risk than was read out. The switch is asked for by itself there: a doubted change that a saved approval covers comes back from the rules as a small confirmation, which must not stand in for it (found by the security review of the first commit).
- The switch reaches the core as `voice.approval { on }`, in the list only the main process can call (`voiceApi`). The core keeps it in memory, off until told, so a core that has just started, or could not be told, has it off. It is not a tool and not in the window's API; each change is in the activity log. The main process also checks its own copy before it lets the voice session take such a request.
- It is saved with the other voice settings (`approveByVoice`), switched on only after a yes in a native macOS dialog, only while always listening is on, and goes off with it: switching always listening on again does not bring it back.
- What is read (`renderer/src/lib/approval-lines.ts`): the title, up to six fields as "label: value" with a long value cut at 200 characters and how much more is on screen, the rules' fixed reasons, the fixed sentence about the second check, then "Say yes to approve, or no." All of it comes from the request the core built from the checked input.
- The voice session goes to confirming for such a request. The microphone opens for the answer only when the chat has said it read this request to its last word (`host.voice.readOut`, sent from the last sentence's own end, never after a stop or a cut) and nothing is sounding. That some reading stopped is not enough: it may have been the reply before it, a reminder, or the read-out cut short. The second review found a reminder's end taken for the read-out's, which is what led to this. The chat's word answers nothing, and counts only for the request the core marked and the session is confirming. A reminder that sounds while such a request is read out or waits for its yes sends it to a click, and so does one already sounding when it arrives: the reminder's words run in among the request's and its end can cut the read-out (the third review). For the same reason the natural voice no longer tells the chat how far a stretch has got once it holds a reminder's sentences, since the count took them for the chat's; a reply stopped in such a stretch is read on from its start (D-125). With a Mac voice, one sentence that could not be said means the read-out is not told as read. The eight seconds for an answer count only while the microphone is on. A read-out still going after two minutes falls back to a click, so the microphone never opens on the app's own voice. So does one the chat has not said it read within fifteen seconds of silence: it was never read, was cut, could not be read by the natural voice, or the session had stopped following a reply read for more than two minutes and could no longer tell (the first security review's finding; a small confirmation is still listened for in that case, as D-113 has it). Anything read while a confirmation waits is listened through, never over. Switching the switch off sends a request being read, or waiting for its yes, back to a click. Silence, or two answers that are not on the list, is a no.
- Found on the way and fixed: a request that needs a click went back to "listening" in the menu bar a few seconds after its sentence was read. It now says "needs a click" until the request is answered or its turn ends.
Costs, which you accepted: with the switch on, any voice that says the name and then "yes" can approve what used to need a click, such as removing something or changing your calendar: a visitor, a call on speaker, a recording. A planted instruction in a note or file that gets the model to ask for a change is still read out to you, but the yes that follows is now a word and not a click. What stays in the way: the read-out, the second check's floor, the check after the yes, no standing approval by voice.
Not done: the natural voice skips a sentence it cannot make a sound for and counts it as read, so a request read by it could have a gap in it and still be answered aloud. At worst, if the voice fails on every sentence after it has loaded, nothing is heard and the microphone still opens for the answer; you would hear silence and have no reason to say yes. The card on screen is whole. The fix, not built: the speaking window says when it skipped a sentence, and such a stretch is not told as read. The inbox of unattended work stays a click. A personal approval word, so that only you can approve, is in the roadmap. Languages other than English have no confirmation words, so there such a request still needs a click.
Guard: `policy.test.ts`: "policy: approve by voice (D-137)"; `gateway.test.ts`: "with approve by voice switched on (D-137)"; `agent.test.ts`: "cannot switch on approve by voice, or give the yes for a request it marks"; `rpc.test.ts`: "takes the approve-by-voice switch only as on or off, and only from the main process"; `conformance.test.ts`: "a spoken turn with approve by voice on…"; `notes.test.ts`: "with approve by voice on, the follow-up that adds to the note it read is answered aloud"; `voice-session.test.ts`: "never cuts a long read-out short…", "leaves a read-out that outlasts the longest reading to a click…", "never listens for a yes to a request it has not known to be read out…", "never takes the end of some other reading for the end of a read-out", "leaves a read-out that was cut short to a click", "leaves a request read out in full to a click when a reminder…", "leaves it to a click when a reminder sounds between the read-out and the answer", "waits for silence after the read-out, and takes the chat's word only for the request being confirmed", "takes no answer while anything is read after the request…", "leaves a request being read out, or waiting for its yes, to a click once approve by voice is switched off", "goes on saying a request needs a click until it is answered…"; `approval-lines.test.ts`; app tests: "approve by voice (D-137)", "reads a due reminder in the natural voice when that is the saved one" (a reminder's sentences are not counted as the chat's).

## The look


### D-115 · The speech model is told which names and words to expect
25 Nov 2026 · In force · While it listens for a stop word the wake model is shown the stop words (D-124); in wake mode it is still shown nothing
You found listening still mis-heard names and ordinary words, and asked how Claude's own microphone button does better. It sends your voice to Anthropic's servers and gives the model there words to expect. You chose to stay on this Mac (D-103 stands), so only the second idea is taken.
- `listenWords` is a host setting beside the others (D-099): up to 50 names or words, each two to forty letters with spaces, hyphens and apostrophes inside and nothing else (`ListenWord` in the protocol). It is edited under Settings, Voice and saved through `host.settings.setSpeech`. The agent can neither read nor change it.
- Each time listening starts, the main process builds the list (`src/main/listen-words.ts`, unit-tested): the names on your birthdays list, then your words, then the app's own ("todo", "todos", in English only). Every word passes the same shape check whatever its source, a word given twice is kept once, and at most 60 go. The model leans most on the words listed last (D-103), so when there are too many, birthday names are the ones left out. If the core does not answer within a second, listening starts without the birthday names.
- The words that answer a spoken confirmation ("yes", "confirm", "no", "cancel" and the others in `voice-session.ts`) are never on the list, wherever they come from, so the model is not leaned towards writing one. The security review of this change found nothing to report and suggested this; it also caught that a long list would have lost its last words rather than its first, which is put right.
- The list goes to the listening page with the start command and nowhere else. The page takes it only as a short list of short strings and shows it to Whisper medium ahead of the sound (`src/listen/read.ts`). The bridge still has its three things, and what the page hands back is still only text.
- The wake model is shown nothing. What may leave the listening page in wake mode is decided by the wake phrase alone, exactly as before (D-111). So changing the words needs no native dialog, unlike the phrase; with always listening on, a change starts the listening page over so the new words apply.
- Calendar and file text never becomes a word to expect. It is other people's text, and a planted event title could otherwise lean what the app hears towards words of its choosing. Birthday names are yours: they are added from the Birthdays screen, or by the assistant when you ask it to, and a turn that has read other people's text must ask you before it adds one. Each still has to pass the shape check.
Why it is safe to lean the model: the words only change how sound is spelled. What is heard still goes into the message box or to the voice session as before, every change it leads to is checked by the gateway like a typed one, and a spoken yes is still matched against fixed words in the main process (D-113).
Measured on a Mac voice (D-103): 22 of 618 words wrong became none with the set's names shown. In the built app `npm run speech:check` heard "todo" as "Toto" before and hears it right now. On your own voice (25 Nov 2026) names wrong went from 4 of 31 to none on the Mac's microphone and from 7 to 1 on AirPods, and words wrong were halved on both; the table is in D-103.
Turned down: taking words from the calendar or from todos (other people's text can be in both), letting the agent add words (it would then steer what is heard), and showing the wake model the words.
Costs: a word on the list can be written when something like it was said; a short list of real names keeps that rare. Names are shown to the model in the listening page, which holds the microphone; they stay on this Mac.
### D-087 · Whiteboard in light mode, Chalkboard in dark
20 Nov 2026 · In force
You asked for the app to be "interesting and captivating" with "fonts like in excalidraw". Four directions were drawn: A Whiteboard, B Chalkboard, C Notebook, D Poster. You chose "A, with B for dark": ink outlines and pastel fills on a dotted canvas in light mode, chalk lines on a green board in dark mode, both with A's sidebar on the left. C and D were not chosen.
The four drawings are on a design canvas that only your own Claude account can open: https://claude.ai/artifact/FBbNTb5qshCQuZDt2mTYmT
The wireframes in [PLAN.md](PLAN.md) still show how each screen is arranged, not how it looks.

### D-088 · Lettering is Excalifont, with Comic Shanns for times, model names and code
20 Nov 2026 · In force
Both are the typefaces Excalidraw uses and both are bundled, with their licences (Open Font License 1.1 and MIT), which also travel beside the packaged app. Excalifont has one weight, so nothing is bold: emphasis comes from size, colour and a highlighter stroke. A test checks that both typefaces load from the app's own files.
Costs: it needs about 17px to read comfortably, against 13px before, so each screen holds less and scrolls sooner.

### D-089 · Everything visual is in one stylesheet
20 Nov 2026 · In force
The content policy forbids inline styles and remote files, and that was kept. Hand-drawn boxes are ordinary borders with uneven corners; hatching, the dotted canvas and the highlighter are gradients; ticks and arrows are small drawings, because the typeface has no such characters.

### D-090 · Colour carries risk and state
20 Nov 2026 · In force
Approval cards are coloured by risk: low is plain, medium is yellow, high is red, in both looks. Risk levels on Permissions and outcomes in Activity are coloured tags. "Off" and "No" are drawn greyed, so what is switched off can be seen at a glance.

### D-091 · You can choose the look yourself
20 Nov 2026 · In force
The app follows the macOS appearance unless one is chosen under Settings, App, Appearance (Match macOS, Whiteboard, Chalkboard). You asked for this switch ("Add the switch").
How: the choice is the app's own setting (D-079), kept as `preferences.json` in the app's data folder (plain text: a preference, not a secret), and put on before the window opens so the other look never flashes. It is handed to Electron, and the page's light and dark styles answer to that, so the stylesheet needed no change.

### D-092 · Every screen can be photographed in both looks
20 Nov 2026 · In force
`npm run screens` saves a picture of every screen, light and dark, from throwaway sample data, optionally at a given window size. The pictures go to `test-results/` and are not kept in the repository.

## Process

### D-093 · Commit as the work goes
18 Nov 2026 · In force
You wrote "Make sure the code base is committed." Every milestone and every working step is committed, with its checks passing.

### D-094 · Push after each commit, straight to main, with checks on GitHub
20 Nov 2026 · In force
The repository is on a private GitHub repository. You chose to have each commit pushed once its checks pass, to keep committing straight to main without pull requests, and to have GitHub run the type check, unit tests, headless core check and a dependency audit on every push.
Consequence: with no pull request to look over, the security review of a risky change happens after it is committed here and before it is pushed.

### D-095 · Decisions are kept in the repository
20 Nov 2026 · In force
You asked for the design decisions to be stored somewhere lasting. They are here, versioned beside the code they explain.
Instead of: Claude's private memory folder, which lives on one Mac, outside the repository, and is for how you like the work done.

### D-138 · A linter, kept in its own folder
30 Nov 2026 · In force
You approved a linter after the maintainability review ([REVIEW.md](../REVIEW.md), T1). ESLint 10.16.0 with typescript-eslint 8.74.0, `@eslint/js` 10.0.1 and `eslint-plugin-react-hooks` 7.1.1, all fixed exactly, all MIT. `npm run lint` runs it; GitHub runs it on every push to main.
Why its own folder: typescript-eslint reads code through TypeScript's JavaScript API, which TypeScript 7 no longer has, so it needs TypeScript 6.0.3 beside it, and npm refuses to hold that and the project's TypeScript 7 in one tree. `tools/lint` is not a workspace. It has its own `package.json` and lockfile, installed with `npm run lint:install`, so nothing about the app's own dependencies or lockfile changes and nothing here can ship.
The rules are few (`tools/lint/eslint.config.mjs`): the standard JavaScript and TypeScript sets; on the shipped source, the rules that need types (a promise nobody waits for, a `switch` that misses a case); the two React hook rules on the screens. Complexity over 25 and a hook's missing dependency are warnings: a list of where to look, not a failure.
Left off: `no-useless-assignment` (an initial value that is always written over is the habit here and harmless), and `prefer-const` in tests (a harness declared first and set once is read by the script it is handed).
Not tried: Biome and oxlint, which need no second TypeScript; ESLint is what the review proposed and what you approved. Turned down: adding TypeScript 6 to the main tree under `overrides` (it would sit in the lockfile the app is built from). Prettier is not added: it would rewrite about 124 files.
Cost: one more install step, a second lockfile to keep, and the linter reads the code with TypeScript 6 while the compiler is TypeScript 7. If the two ever disagree about syntax, the compiler is right and the linter waits.

### D-139 · Coverage of the unit tests can be measured
30 Nov 2026 · In force
You approved a coverage tool after the maintainability review (T1, X3). `@vitest/coverage-v8` 5.1.1, fixed exactly, MIT, a development dependency; it must be the same version as vitest, so the two move together. `npm run coverage` runs the unit tests and writes a summary and `coverage/index.html`, which is not committed.
What it counts: lines of shipped source the unit tests reach. The app tests drive a built app in another process and are not counted, so a low number for the screens or the main process means "covered by the app tests only", not "untested".
First reading, 30 Nov 2026: core 91% of lines, protocol 99%, the listening page 62%, the speaking page 42%, the main process 28%, the screens 7%.
No threshold is set and GitHub does not run it: the number is for choosing what to test next, and a pass mark would be a decision of its own.

### D-096 · The order the milestones were built in
18 to 20 Nov 2026 · For the record
M0, M1, M2, then M5 to M9, then M3, which needed a Google sign-in client, and last M4, which was built against stand-ins because no provider API keys were at hand. M10 is on hold (D-010).
What the names stand for: M0 repository and shell · M1 agent core (gateway, rules, log, first tools, chat) · M2 permissions and files · M3 Google Calendar · M4 other model providers by key · M5 model and effort routing · M6 independent check and outside content · M7 background work · M8 memory · M9 hardening and packaging · M10 cloud host.
A few things the plan described within those milestones were not built; they are listed in [ROADMAP.md](ROADMAP.md).
