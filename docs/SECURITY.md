# Security

What the Personal Assistant defends against, what it guarantees, and where the guarantees stop. Security is the first requirement of this project, so this page is updated in the same commit as any change that touches it.

The reasons behind each mechanism are in [DECISIONS.md](DECISIONS.md). How a request is checked, step by step, is in [ARCHITECTURE.md](ARCHITECTURE.md).

## Who it defends against

- **Text planted in what the assistant reads.** Anyone can put words on your calendar by sending an invitation, and a file in a shared folder can come from anywhere. Such text may try to give the assistant instructions. It is treated as data, and reading it makes the assistant ask before every later change.
- **A model that misbehaves, or is talked into it.** No model can do anything by itself. It can only ask for one of the assistant's own narrow tools, and every request is checked against your permissions before it runs.
- **A model provider seeing more than you meant it to.** You choose which providers are switched on and which of them may be sent what the assistant reads from your calendar and files.
- **A hostile page in the window.** The window shows text written by models and by other people, so it is given nothing: no access to the computer, no network, and one narrow way to send requests.
- **Other software reaching in.** The core listens on no network port. The one address that ever opens, for Google's answer during sign-in, exists only for that moment and can be reached from this computer only.
- **Someone holding a copy of the data files.** The database is encrypted and the secrets file is ciphertext; the keys are held by the macOS login Keychain.
- **Someone altering the installed app or starting it with debugging switched on.** The installed app refuses both, within the limits of how it is signed (see below).
- **Someone editing the record afterwards.** The activity log shows when an entry was changed or removed.

## Who it does not defend against

- **Software already running as you on this Mac.** It can read your files without the assistant's help, and something able to run code as the app itself can rewrite both the activity log and the record that guards it.
- **Your own approval.** An approval card shows exactly what will happen and how risky it is. If you approve something harmful, it happens.
- **What a provider does with what it is sent.** Once a conversation goes to a model provider or a request goes to Google, their handling of it is theirs.
- **Someone at your unlocked Mac.** The app has no lock of its own.

## What is guaranteed

Each of these is a property the code has today. Most are held in place by a test; [CLAUDE.md](../CLAUDE.md) lists the main rules beside the tests that guard them.


### The assistant can only ask

- The model has no built-in tools. It can only request the narrow tools the core defines, and each request is validated, checked against your permissions, and logged before anything runs.
- The agent cannot change permissions, answer its own approval requests, or pause and resume itself; those are client-only actions.
- What you change yourself on the Todos, Reminders, Birthdays and Notes screens does not pass through the assistant at all. It is checked against the same limits, goes straight to the store and is logged as your action. The assistant has no way to make such a request.

### Approvals

- Changes beyond five in one request, any action under a capability set to "ask", replacing or moving a file, replacing the text of a note, and any change made after reading a file's or a note's contents all need your approval.
- "Always allow" covers one kind of action in one folder at its ordinary risk. It does not apply once a request has read outside content, and it is never offered for high-risk actions.
- Any change that needs approval, or would run on a saved approval, first gets an independent check: a separate model call, shown only your request and the proposed action, judges whether one follows from the other. Its opinion appears on the approval card. It can make a decision stricter and never looser, and a failed or unreadable check counts as doubt.
- A spoken message is never looser than the same message typed (D-109). A change that would have run without asking is asked about first, and only that kind of request may be confirmed aloud. Everything that asks when typed still needs a click, and a heard word can never answer it: the core refuses a spoken answer unless the request is marked for one. A spoken confirmation never offers "always", is refused after 20 seconds unanswered, and after a spoken yes the rules are applied again as if it were typed, so a change that now needs a click is refused. Only the app's main process can give a spoken answer: the request for it is not in the API the window may call, and it is not a tool. The activity log records which answers were spoken.
- A request that follows the wake phrase does not go on in a chat that has read outside content: the core starts a new chat for it, with none of the old one's history (D-132). What was read cannot steer the new chat, so its small changes can be confirmed aloud again. A follow-up to a reply stays in the same chat and still needs a click. The mark that a request followed the phrase can only leave history behind, never bring any along.

### Content from outside

- Once a conversation has read a file, later changes in that conversation ask first, because the file's text may still be steering the model. A new chat starts clean.
- Everything written on a calendar event is treated as outside content, because anyone can put text on your calendar by sending an invitation. It reaches the model fenced as data, and once it has been read, every change in that conversation asks first.

### Files

- File paths are resolved to where they really point before they are checked, so `..`, absolute paths and symbolic links cannot reach outside the folders you shared. Hidden files, key and password files, your Library, and this app's own data and code are off limits even inside a shared folder.
- A folder path only ever comes from the macOS folder dialog. Neither the window nor the model can supply one. The assistant may ask you to share a folder and name the one it has in mind; that name is shown on the approval and only sets where the dialog opens. What is shared is the folder you pick there.
- The assistant writes documents only (`.md`, `.txt`, `.csv`, `.json` and similar), never scripts or programs, and never marks a file executable.

### Memory

- Memory is shown to the model as fenced notes labelled as information, not instructions, and a note cannot close the fence. Passwords, keys and similar secrets are refused.
- Saving to memory after outside content has been read needs your approval, which shows the exact text; an item saved that way stays marked. A scheduled task can never add to memory without you.
- When the assistant "forgets" something it is only hidden, so a mistaken or manipulated removal can be undone. Erasing for good is done by you on the Memory screen, and the remembered text is never written to the activity log, so no copy survives there.

### Notes

- The text of a note is treated as outside content, because a scratchpad is where pasted text ends up. Only reading a note returns its text; it reaches the model fenced as data, and once one has been read, every change in that conversation asks first. Listing notes returns titles only, and a change hands back which note it touched, never its text.
- Adding a line to a note needs no read and does not ask. Replacing the whole text of a note always asks and cannot be saved as "always allow", because the old text is gone afterwards.
- A todo that links to a note holds only the link. The request names the note from the store, and a link to a note that does not exist is refused.
- The text of a note is never written to the activity log, whether you or the assistant wrote it.
- Dictation into a note does not go through the assistant. The text on screen and what was heard go to a model that has no tools and can only answer with new text for that same draft. The core checks the answer's shape and size and stores nothing; the draft is saved only when you save it. A planted line in a note can at most change the draft you are looking at. What was said is never logged.
- Asked to open a note, the assistant can put that note on the Notes screen. This is the only way it moves the screen. It names one of your own notes by id, gets none of the text back, and cannot do it from work run on a schedule. A save from an open note is refused if the note changed since the screen loaded it.

### Unattended work

- Scheduled tasks are created and changed only in the Automations screen. The assistant has no tool for it, so nothing it reads can make it schedule work for itself.
- A scheduled task may use only the capabilities ticked for it, and never more than Permissions allows. It is stopped after three minutes, does not run while the assistant is paused, and is skipped rather than run late if it was missed by more than six hours.
- A change wanted by an unattended run is stored exactly as validated and not carried out. Approving it from the inbox runs that stored action without consulting the model again, after checking it against the permissions in force at that moment. One run can queue at most ten actions, and queued actions lapse after a week.

### Model providers

- Every model provider is held to the same rules, because the rules live below them: a provider's model can only ask the gateway for one of our tools. One scenario, hostile requests included, is run through each provider's wire format and must produce the same decisions and the same log.
- No tool built into a provider (web search, code execution and the like) is ever switched on, and OpenAI is asked not to keep a copy of responses.
- A provider's key is sent only to that provider's own address, in a header. Addresses and keys left in environment variables are ignored, a request to any other address is refused, and a redirect is treated as an error rather than followed.
- A key can be saved, replaced or removed but never read back; the log records that it changed, not what it is. A key the provider does not accept is not stored.
- A provider is sent calendar and file content only if you allowed it. One that is not allowed is refused the calendar and file tools before anything is looked up; the request is passed to the next provider that is allowed, or declined. A conversation that already holds such content stays away from that provider.
- A reply moves to another provider (because the first failed, or may not see what is needed) only while nothing has been changed, so no change is ever made twice.
- The independent check on a risky action can come from a different company's model than the one proposing it. It is never shown calendar or file details by a provider that may not see them.
- A Claude token saved in Settings can be replaced or removed but never read back, and the log records that it changed, not what it is.

### Google Calendar

- Google sign-in happens in your own browser, on Google's page. The app never sees your Google password, asks only for calendar access (read-only unless you choose otherwise), and keeps what Google issues in the encrypted secret store, out of the model's sight and out of the log.
- The address that receives Google's answer exists only while a sign-in is under way, can be reached from this computer only, and acts on the one answer that carries a random value made for that attempt.
- Before asking you about a change to an event, the app fetches the event from Google itself, so the approval shows the real title, time and guests rather than what the model says they are. The change is refused if the event has been altered in the meantime.
- Changing an event that other people are on, or that someone else created, is treated as high risk. Changes never email anyone; only inviting someone does, and that is a separate permission.
- The only address the app will ever open in your browser is Google's sign-in page.

### The record

- The Activity log is hash-chained, so an edited or removed entry is detected by "Verify log". The point the log has reached is also recorded outside the database, so removing its newest entries, or putting back an older copy of the database, is detected too; the log then notes the loss in itself.

### The app itself

- The core runs in a separate process with a minimal environment and no network port.
- If the core process ever stops unexpectedly it is started again (at most three times a minute). Work in progress ends with it, and anything that was waiting for approval is not run.
- The window runs sandboxed with no Node access; it can only call the core's public API through one validated bridge.
- The window cannot navigate away, open other windows, or make network requests to anything but the app's own files.
- Pages may not contain inline scripts or styles; both come only from the app's own files.
- The installed app has its protections fixed into the binary: it cannot be run as plain Node.js, takes no code from `NODE_OPTIONS`, accepts no debugger, and loads only its own code archive, whose checksum must match. It also refuses to start with switches that would open a debugging port, load an extension, weaken the sandbox or put a stand-in in place of the microphone.
- The database is encrypted at rest; its key is generated on first start and kept in the Keychain.
- Internal error details never cross a process boundary.
- Replies can be read aloud by the Mac's own voices, made in the window without any permission and without the network. Only the reply's own words are read, never code, link addresses, tool titles or approvals; the one exception is a spoken confirmation, whose title, built by the core from the checked request, is read so you can answer it (D-114). A request that needs a click is never read: only "This needs your approval in the app". The chat window still cannot be granted the microphone, which an app test checks.
- Listening in the app (off until you switch it on) happens in a second, hidden window that shows nothing. It is the only part of the app that can be granted the microphone, and only sound: camera, screen and every other permission are refused to it. It loads one fixed page from the app's own files in a session of its own, cannot navigate or reach anything outside that page, and has no Node or Electron access. Sound never leaves it; it hands back text, which the main process accepts only from that window, only while listening, and only as a string the size of a message. What is heard goes into the message box and is never sent by itself, and never answers an approval. Listening starts only while the app's window is in front and stops when you leave it, pause the assistant or press Escape. The agent can neither start it nor change its settings. The installed app carries the macOS microphone entitlement for this and no other new one, and macOS asks you once before any sound is heard.
- The speech model ships with the app and is checked against pinned hashes before each run uses it. The app never downloads anything.
- The natural voice (off until you choose it under Settings, Voice) reads replies in a third, hidden window, the speaking window. It is given nothing: no microphone, no network, no permission of any kind; every permission request and check is refused. It loads one fixed page from the app's own files in an in-memory session of its own under the listening window's content policy, cannot navigate or reach anything outside that page, and has no Node or Electron access. It is not the listening window on purpose: reply text is untrusted, and it never enters the page that holds the microphone. Sentences reach it only from the main process, as a bounded list of bounded strings, and only while the natural voice is chosen; the voice is the one saved in Settings, never the page's choice. What it passes back is only whether it is speaking, whether its model failed, and how many of the sentences it was given it has read to the end (a whole number, so a stopped reply can be read on, D-125), with exactly the known fields, from its own top frame. The agent can neither make it speak nor stop it nor change its voice. The voice model ships with the app and is checked against its own pinned hashes, like the speech model.
- A due reminder or birthday notice shows in a fourth window, the reminder card, on top of other apps (D-121). What it shows was written by a model, so its page is held like the chat window: one fixed page from the app's own files in an in-memory session of its own under the chat window's content policy, no Node or Electron access, no network, every permission refused, no navigation. Text is shown as text. It can pass back only which button was pressed on which card and that a sound has ended, with exactly the known fields, from its own top frame; a card is known to it by a number the main process made up, never a reminder's id, and a button counts only for a card on show. Snooze is the request Today's button makes and Done only closes the card: it can approve nothing and reach no other request. It cannot take the keyboard.
- A due reminder is read aloud after a chime (D-122): the fixed word "Reminder", then its own text, cut down like a reply and to a few short sentences, in the saved voice. The main process runs it, one at a time, never over a reply, a request being taken or a waiting confirmation, and the microphone is off from the chime to the last word, so a reminder is never heard by the app and can never answer a confirmation. Nothing is read while paused. The agent cannot make the app speak except by setting a reminder, which is a change under your rules.
- Always listening (off until you switch it on, D-112) needs a yes in a native macOS dialog that a page cannot answer, and so does changing the wake phrase while it is on; switching it off needs nothing. While it is on, the listening window listens with its window closed or behind other apps, and the menu bar says so and can stop it. In wake mode the listening page reads each stretch with a small wake model and drops anything that does not begin with the wake phrase, so nothing else heard in the background leaves the page (D-111). What follows the phrase goes to the voice session in the main process, which hands it to the chat to send, marked spoken. The session keeps the microphone off while the assistant is paused and while a confirmation, a request that needs a click, a reminder or a Mac voice is read aloud. While a reply is under way and the natural voice reads, it listens for stop words only, with echo cancelling on: the page drops everything else, the main process matches the fixed list again, and a match can only stop the reply, never send or answer anything (D-124). It answers a spoken confirmation only with a fixed list of words, matched in the main process, and never touches a request that needs a click (D-113). The agent can neither switch it on nor change the phrase. The wake model ships with the app and is checked against its own pinned hashes.
- After a reply has been stopped by voice, one of a fixed list of resume words ("continue", "go on" and the like, all that was said, English only) reads the rest of the same reply. The main process matches it and tells the chat only that it was heard; the page cannot say so itself. It is no request and no answer: nothing is sent to the core or a model, and no approval is resolved (D-125).
- Dictation into a note (D-129, D-130) is started only by you: the Dictate button on an open note or, in always listening, a fixed word matched in the main process. The assistant cannot start it. The page can ask for it to start or stop and nothing more: where what is heard goes, and whether a draft is saved or dropped, is said by the main process. While it lasts, what is heard is text for the open note's draft and is never a request or an answer to an approval. Fixed words end it, telling the Notes screen to save its draft or drop it; a minute of quiet, a pause or a request that needs you ends it with the draft unsaved. Saving is the screen's own request, the one the Save button makes.
- A reply stopped by voice may finish writing, so it can be read on, but its turn is told "words only" by the client (`chat.settle`, D-125): the gateway then refuses every tool it asks for, a request that was waiting ends as cancelled, and it is not handed to another model. The agent has no tool for this and cannot undo it.
- What the microphone button hears is only put in the message box: the page sends nothing by itself, and a heard "yes" answers no approval. The page can ask the host to listen only that one way; it cannot ask for stop-word listening, which belongs to the voice session in the main process (D-126). Hands-free, which sent what it heard after a countdown, was removed (D-126). The app no longer starts macOS Dictation.

## Known limits

- **The build is signed for this Mac only.** There is no Developer ID certificate, so the app is signed ad hoc. The Keychain treats each rebuild as a new app and asks for your login password once, and the entitlement that lets an app load libraries without a team identity has to stay on.
- **The SQLite library sits outside the checksummed code archive.** A native library has to be a real file. In an ad hoc build nothing stops a changed copy of it from loading; with a Developer ID signature, library validation would.
- **What the log's guard record covers.** The point the log has reached is recorded outside the database. That catches entries removed from the end and an older database put back, as long as the secret store was not rewritten to match. Someone able to run code as the app itself can change both. The record is written up to 300 ms after an entry, so the last moments before a crash are not covered.
- **Chromium's debugging switches are caught at startup, not at build time.** The switches fixed into the binary do not cover them, so the app checks for them when it starts and exits.
- **Secret detection in memory is a word list.** Memory refuses text that mentions passwords, keys, tokens, PINs and the like. It guards against obvious mistakes, not against every way of writing a secret down.
- **Erasing a memory does not erase the conversation it came from.** If you told the assistant something in chat, your message stays in that conversation's stored history until conversations can be deleted, which is not built yet.
- **Some things go to whichever provider answers.** The switch for "calendar and file content" covers what the calendar and file tools return. Your own messages, your todos, reminders, birthdays, notes and what the assistant remembers about you go to whichever provider answers. A memory saved from something read in a file travels with the rest of memory.
- **Sharing a folder shares what is in it.** Hidden files, key and password files and protected locations are refused even inside a shared folder, by their names and places. An ordinary-looking file that happens to hold something private is readable once its folder is shared.
- **Whether a capability counts as private is declared by whoever adds it.** Every capability has to say whether what it returns is kept from providers you have not allowed, and a test pins the present list. The code makes the declaration compulsory; it cannot make it right.
- **The independent check is a model's opinion.** It can be wrong in either direction, which is why it can only make a decision stricter and never decides by itself.
- **The window's content policy is looser while developing.** Hot reload needs inline scripts and a local connection. The strict policy is what the built app serves and what the app tests assert.
- **A reply read aloud is heard by anyone nearby.** That includes whatever it says about your calendar and files. Speak replies is off until you switch it on.
- **Where Dictation handles the sound is decided by macOS**, and by your Dictation settings, not by this app, if you use the dictation key. What it types arrives in the message box like anything you type.
- **Any voice the microphone picks up is taken as yours.** While listening, a recording or another person nearby can put words in the message box. With the microphone button they are not sent by themselves. With always listening, what follows the wake phrase is sent at once, and a change it asks for is read back and waits for a yes (D-109).
- **A page that had been taken over could start listening.** The chat window may ask the main process to start listening while it is in front, without a click. A page running someone else's script could then receive what you say as text while macOS shows its orange microphone dot. No way to put a script in the page is known: the content policy refuses inline and outside scripts, and replies are shown as text.
- **The listening window's content policy allows one thing the chat window's does not.** It may compile WebAssembly, which the speech model's runtime needs, and read the app's own files. It still takes scripts only from the app's files, nothing inline and nothing from the network, and it never shows text from outside.
- **A page that had been taken over could make the app say words aloud**, with the natural voice as it already could with the Mac voices. It could not make the speaking window do anything else, and it could not hear anything.
- **A reminder's words are spoken aloud and shown on top of other apps.** A reminder the assistant set after reading outside content could carry words from it. They are shown as text and spoken; nothing acts on them. Anyone nearby can see and hear them.
- **The speaking window's content policy is the listening window's.** It may compile WebAssembly and read the app's own files. It shows nothing, and the text it is given is only spoken.
- **The voice model is a large file trusted by its hash**, like the speech model: about 330 MB from Hugging Face, parsed inside the sandboxed speaking window. The phonemizer it uses carries eSpeak NG, which is GPL-3.0; that matters only if the app is ever given to others (D-108).
- **The speech model is a large file trusted by its hash.** It is about 520 MB of data from Hugging Face, checked against hashes pinned in the repository. A hash proves it is the file that was pinned, not that the file is free of faults, and the runtime that reads it parses it inside the sandboxed listening window.
- **A spoken yes is anyone's yes.** With always listening on, a recording, a video call or a visitor who says the wake phrase could ask for a low-risk change and confirm it aloud. Nothing that needs a click can be reached that way.
- **While dictating, everything heard goes to the model provider.** There is no wake phrase during dictation, so talk in the room is sent to the provider that takes the dictation, and lands in the draft, until an end word or a minute of quiet. Nothing is stored until the draft is saved, and "save" said by anyone nearby saves it. Short sounds are kept while dictating and while a confirmation waits (D-133), so a cough is more likely to be read then: in a draft it is yours to drop, and as an answer it is never a yes.
- **The speech model is told words to expect, and can then write one when something like it was said.** The words are the names on your birthdays list, the names and words you typed under Settings, Voice, and "todo" (D-115). Each is letters only, checked by its shape, and none comes from the calendar, from files or from the agent. They go only to the listening page, and only the main speech model sees them; the wake model does not, so they cannot widen what leaves that page in the background. What is heard is still checked like typed text before anything changes.
- **A Bluetooth headset loses the first moment of speech each time the microphone is opened.** AirPods give silence for about half a second, sometimes more than a second, while they switch to call mode, and what is said then never reaches the app. The chat says "Listening" only once sound is arriving, so wait for it. With always listening on the microphone is closed while a reply is read aloud and opened again after it, so the first word of a follow-up said at once can be lost the same way.
- **The microphone is open whenever the app runs, with always listening on.** What it hears stays in the listening page unless it follows the wake phrase. macOS shows its orange dot all the time.
- **False wakes.** Talk or television that sounds like the wake phrase wakes the assistant. Step 1 measured none in an hour of synthetic talk, and two in sixty sentences built to sound like "Hey Assistant"; real talk and television have not been measured.
- **A reply read by a Mac voice cannot be interrupted by voice.** macOS plays those voices, the app cannot take them out of what the microphone hears, and so the microphone stays off while one reads (D-124). The natural voice can be interrupted.
- **The microphone is open while the natural voice reads a reply**, with always listening on and "Say stop to interrupt" switched on. Only a stretch that begins with a stop word or the wake phrase leaves the listening page, and the main process passes on only that a stop was heard.
- **Anyone's "stop" stops a reply**, and so can the app's own voice or a recording if it gets past the echo cancelling. That is all it can do: nothing heard during a reply is a request or answers a confirmation, and what follows the stop word is thrown away.
- **A stop word is not always heard, and a reply can stop itself.** Echo cancelling takes the natural voice out of the microphone but clips the start of what is said over it. With a second voice standing in for yours, 66 of 79 stop words stopped the reply (D-124). To get there the model is shown the stop words for short stretches, so now and then it writes one for a sound that was not one; how often over a long run of real replies is not yet known.
- **The wake phrase is not heard for a moment every ten minutes or so**, while the listening window is reopened to let the speech model's memory go (D-113).
- **A spoken confirmation of a small change gets no independent check**, just as the same change typed would run without one (D-110).
- **Much of this has been tested against stand-ins.** What has not yet run against the real Google, real provider keys or a real installed launch is listed in [ROADMAP.md](ROADMAP.md).
- **Build tools carry known advisories**, none in anything that ships. See [ROADMAP.md](ROADMAP.md).
