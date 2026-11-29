# Notes: a small scratchpad, and a todo that links to a note

Status: built on 28 Nov 2026 (D-127, D-128), ahead of the "Not yet proven" list at the owner's choice. Not yet tried with a real model; see the roadmap.

## What the owner asked for

"I think it will be nice if there was a small notes or docs or scratchpad feature, where I can add a few notes or list of items. For example, it will be easy to add a grocery list in a scratchpad, name it as something like grocery list, then I can just add it to my todo."

Asked how, the owner chose:

- Build it now, before the roadmap's "Not yet proven" list is worked down.
- Adding a note to the todos makes one todo, and "the todo should only hold a link to the note": no copy of the text.
- The assistant reads and writes notes, and a note's text is data: fenced, never obeyed, and reading one makes later changes in that conversation ask.

The owner was told that notes are not private content, so they go to whichever provider answers, and that replacing a note's text asks while adding a line does not, and approved the plan as it stood.

## What was built

1. A `notes` table (title and plain text, up to 10,000 characters, soft delete) and a `note_id` on todos. A todo read back carries the note's id and its title as it is now; a removed note reads as no link.
2. Six tools under two capabilities, `notes.read` and `notes.write`: `note_list` (titles only), `note_read` (the text, as outside content), `note_add`, `note_append`, `note_update` (replacing the text asks, and is never offered "always allow") and `note_delete`. `todo_add` and `todo_update` take a `noteId`, named on the request from the store.
3. Client requests for the screen: `notes.list`, `notes.get`, `notes.add`, `notes.update`, `notes.remove`, logged as the user's with the note's name and never its text.
4. A Notes screen: name a note, open it to write, "Add to todos", Remove. On Todos, a linked todo shows "Note: " and the note's name as a button that opens it.

## Left out

- One todo per line of a note, and ticking lines off inside a note.
- Bringing back a removed note (in the roadmap with todos and birthdays).
- Notes on the Today screen and in the morning briefing.
- Searching notes, and formatting: a note is plain text.
- Counting notes as private content. If notes come to hold sensitive pasted text, that is a decision to revisit (D-127, D-097).
