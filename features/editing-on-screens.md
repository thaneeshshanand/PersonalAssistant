# Your own edits: reminders on their own screen, and changing things without the assistant

Status: built on 24 Nov 2026 (D-116 to D-119).

## What the owner asked for

"I don't see the reminders in a separate section. Also I should be able to edit the existing todos and reminders." When asked what else, the owner added:

- Reminders in their own sidebar screen, not inside Todos.
- Add, edit and remove for todos, and adding new ones on the screens.
- "Add, edit and delete for Birthdays as well."
- "Delete is missing in automations": the daily briefing should be deletable, with a way to bring it back.
- "Calendar section can go under Settings": only the connection moves; the Calendar screen keeps the list of events.

## What was built

1. Client requests in the core for adding, changing and removing todos, reminders and birthdays. They are not tools and do not pass through the gateway; each is logged as the user's own action (D-116).
2. A Reminders screen: upcoming, with Edit and Cancel, a form for a new one, and the ones that have been and gone (D-118).
3. Forms and Edit and Remove buttons on Todos and Birthdays.
4. Delete on the daily briefing, and "Restore daily briefing" (D-117).
5. A Google Calendar block in Settings for connecting, allowing changes and disconnecting (D-119).

## Left out

Bringing back a removed todo or birthday, and editing from the Today screen. The first is in the roadmap.
