# Notes by voice: open a note, dictate into it, ask about it

Status: built on 29 Nov 2026 (D-129, D-130, D-131). Run only with the scripted engine and with lines read from a file in place of the microphone; not yet tried with a real model or by ear. See the roadmap.

## What the owner asked for

"I should be able to tell the assistant to open the notes and as I dictate it should be able to add the details to the notes. The dictation has to be intelligent like how Claude's own dictation works. For example, if I tell it 'Add these items as a list', it should know it instead of blindly adding whatever I say to it. Also when I ask the chat about the list like 'tell me what do we have in the grocery list', the chat agent should be able to intelligently read the notes and tell me. These are just examples of how the assistant should work."

Asked how, the owner chose:

- What dictation writes is saved on "save" or the Save button. Until then it changes only the text on screen.
- It works from a Dictate button on an open note and hands-free in always listening.
- In always listening, a fixed word the owner says starts dictation. The assistant may show a note but never switches the microphone.

## What was built

- **Dictation is not a chat turn.** A spoken turn confirms every change aloud, and reading a note makes every later change ask, so dictating through the assistant would have meant a yes per line. Instead the text on screen and each stretch of speech go to a model that has no tools and can only answer with new text for that draft: lines to add, the text reworked, the last change taken back, or nothing. The core checks the answer and stores nothing.
- **The draft is yours to save.** Save, or the fixed word "save" in always listening, stores it. Tried by ear, "save" was missed once and written as "safe" once; D-133 keeps short words while dictating and takes "safe" alone as "save", and tried again by ear it worked. "Keep as it was", or "cancel", drops it.
- **Starting.** The Dictate button on an open note, or the wake phrase and "dictate". With no note open, nothing is taken.
- **Opening a note.** `note_show` lets the assistant put one of your notes on the Notes screen. It returns no text and cannot be used by work run on a schedule. A note with unsaved words is never replaced.
- **Starting a new note.** Added on 29 Nov 2026 when the owner asked "What about creating a note? Like create a grocery list": the assistant adds the note empty, named from your words, and shows it, so the flow by voice is create, yes, "dictate", "save".
- **Asking about a note.** The assistant is told to find a note by its title, read it and answer from it. Reading still makes later changes in that conversation ask, as chosen for notes.
- **An open note follows changes made elsewhere**, and a save can no longer overwrite a line added meanwhile.

- **A spoken yes after a read.** Added on 29 Nov 2026 when the owner found "yes" did nothing for "add milk to my todo list": a request after the wake phrase starts a new chat when the open one has read outside content (D-132), and "yup", "approve" and "approved" also count as yes.

## Limits

- Speech arrives a stretch at a time, after a pause, and each stretch is a model call: expect a few seconds before words land.
- While dictating there is no wake phrase: everything the microphone hears goes to the model provider until an end word or a minute of quiet.
- The fixed words are English only. In another language the buttons start and end dictation.
- Two steps by voice: "open my grocery list", then "dictate".
- Leaving the Notes screen drops an unsaved draft.
