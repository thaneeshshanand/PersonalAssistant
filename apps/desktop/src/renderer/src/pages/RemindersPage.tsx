import { useState, type FormEvent } from 'react';
import { REMINDER_MESSAGE_LIMIT, type Reminder } from '@assistant/protocol';
import { core } from '../lib/core';
import { errorMessage, formatWhen, fromLocalInput, REPEATS, repeatText, toLocalInput } from '../lib/format';
import { useList } from '../lib/useList';
import { PageFrame } from './PageFrame';

/** How many finished reminders are worth showing. */
const EARLIER_SHOWN = 30;

interface ReminderValues {
  message: string;
  fireAt: string;
  recurrence: string | null;
}

/** Every reminder, not only today's: what is coming, and what has been and gone. */
export function RemindersPage() {
  const list = useList<Reminder>('reminders', async () => (await core.call('reminders.list', {})).reminders);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const upcoming = list.items.filter((reminder) => reminder.status === 'scheduled');
  const earlier = list.items
    .filter((reminder) => reminder.status !== 'scheduled')
    .sort((a, b) => (b.lastFiredAt ?? b.fireAt).localeCompare(a.lastFiredAt ?? a.fireAt))
    .slice(0, EARLIER_SHOWN);

  // These are your own actions, sent straight to the core rather than through the assistant.
  const act = (action: Promise<unknown>): Promise<boolean> => {
    setError(null);
    return action.then(
      () => true,
      (cause: unknown) => {
        setError(errorMessage(cause));
        return false;
      },
    );
  };

  const save = (reminder: Reminder, values: ReminderValues): void => {
    // Only what changed is sent, so that new wording alone never trips over a time that has just passed.
    const change = {
      ...(values.message !== reminder.message ? { message: values.message } : {}),
      ...(toLocalInput(values.fireAt) !== toLocalInput(reminder.fireAt) ? { fireAt: values.fireAt } : {}),
      ...(values.recurrence !== reminder.recurrence ? { recurrence: values.recurrence } : {}),
    };
    if (Object.keys(change).length === 0) return setEditing(null);
    void act(core.call('reminders.update', { id: reminder.id, ...change })).then((done) => done && setEditing(null));
  };

  return (
    <PageFrame title="Reminders" loading={list.loading} error={list.error} empty={null}>
      {error && (
        <p className="mb-3 text-bad" role="alert">
          {error}
        </p>
      )}
      <ReminderForm
        label="New reminder"
        submit="Add"
        onSubmit={({ message, fireAt, recurrence }) =>
          act(core.call('reminders.add', { message, fireAt, ...(recurrence ? { recurrence } : {}) }))
        }
      />

      <section className="mt-7" aria-label="Upcoming" data-tone="mint">
        <h2 className="section-title">Upcoming ({upcoming.length})</h2>
        {upcoming.length === 0 ? (
          <p className="mt-2 text-muted">Nothing is scheduled.</p>
        ) : (
          <ul className="sheet mt-2" data-testid="reminder-list">
            {upcoming.map((reminder) => (
              <li key={reminder.id} className="row">
                {editing === reminder.id ? (
                  <ReminderForm
                    label={`Change "${reminder.message}"`}
                    submit="Save"
                    reminder={reminder}
                    onSubmit={async (values) => {
                      save(reminder, values);
                      return false;
                    }}
                    onCancel={() => setEditing(null)}
                  />
                ) : (
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="selectable">{reminder.message}</p>
                      <p className="meta">
                        {formatWhen(reminder.fireAt)}
                        {reminder.recurrence && ` · ${repeatText(reminder.recurrence)}`}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <button type="button" onClick={() => setEditing(reminder.id)} className="btn btn-sm">
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void act(core.call('reminders.cancel', { id: reminder.id }))}
                        className="btn btn-sm"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {earlier.length > 0 && (
        <section className="mt-7" aria-label="Earlier">
          <h2 className="section-title">Earlier</h2>
          <ul className="sheet mt-2" data-testid="reminder-earlier">
            {earlier.map((reminder) => (
              <li key={reminder.id} className="row" data-status={reminder.status}>
                <p className="selectable text-muted">{reminder.message}</p>
                <p className="meta">
                  {reminder.status === 'cancelled'
                    ? `Cancelled · was set for ${formatWhen(reminder.fireAt)}`
                    : `You were notified ${formatWhen(reminder.lastFiredAt ?? reminder.fireAt)}`}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </PageFrame>
  );
}

/** The fields of one reminder, for a new one or for changing one. `onSubmit` says whether to empty the fields. */
function ReminderForm(props: {
  label: string;
  submit: string;
  reminder?: Reminder;
  onSubmit: (values: ReminderValues) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const { reminder } = props;
  const [message, setMessage] = useState(reminder?.message ?? '');
  const [when, setWhen] = useState(reminder ? toLocalInput(reminder.fireAt) : '');
  const [repeat, setRepeat] = useState(reminder?.recurrence ?? '');
  // A rule the list cannot express, such as "every other Monday", stays on offer so saving does not lose it.
  const custom = reminder?.recurrence && !REPEATS.some((option) => option.rule === reminder.recurrence) ? reminder.recurrence : null;
  const fireAt = fromLocalInput(when);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const text = message.trim();
    if (!text || fireAt === null) return;
    void props.onSubmit({ message: text, fireAt, recurrence: repeat === '' ? null : repeat }).then((clear) => {
      if (!clear) return;
      setMessage('');
      setWhen('');
      setRepeat('');
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2.5" aria-label={props.label}>
      <input
        value={message}
        onChange={(event) => setMessage(event.target.value)}
        maxLength={REMINDER_MESSAGE_LIMIT}
        placeholder="Remind me to…"
        aria-label="Reminder"
        autoFocus={reminder !== undefined}
        className="field selectable min-w-0 flex-1 basis-60"
      />
      <input
        type="datetime-local"
        value={when}
        onChange={(event) => setWhen(event.target.value)}
        aria-label="When"
        className="field"
      />
      <select value={repeat} onChange={(event) => setRepeat(event.target.value)} aria-label="Repeats" className="field">
        <option value="">Does not repeat</option>
        {REPEATS.map((option) => (
          <option key={option.rule} value={option.rule}>
            {option.label}
          </option>
        ))}
        {custom && <option value={custom}>Repeats as set</option>}
      </select>
      <button type="submit" disabled={message.trim() === '' || fireAt === null} className="btn btn-primary">
        {props.submit}
      </button>
      {props.onCancel && (
        <button type="button" onClick={props.onCancel} className="btn">
          Keep as it was
        </button>
      )}
    </form>
  );
}
