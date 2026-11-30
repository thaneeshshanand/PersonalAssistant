import { useState, type FormEvent } from 'react';
import { BIRTHDAY_NAME_LIMIT, BIRTHDAY_NOTES_LIMIT, type Birthday } from '@assistant/protocol';
import { core } from '../lib/core';
import { errorMessage, formatDay } from '../lib/format';
import { useGoogle } from '../lib/useGoogle';
import { useList } from '../lib/useList';
import { PageFrame } from './PageFrame';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

interface BirthdayValues {
  name: string;
  month: number;
  day: number;
  year: number | null;
  notes: string | null;
}

export function BirthdaysPage() {
  const list = useList<Birthday>('birthdays', async () => (await core.call('birthdays.list', {})).birthdays);
  const google = useGoogle();
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  // Adding, changing and removing are your own actions, sent straight to the core.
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

  // Copies the birthdays Google keeps from your contacts. It only reads from Google.
  const importFromGoogle = (): void => {
    setNote('Looking…');
    core
      .call('google.importBirthdays', {})
      .then(({ added, alreadyThere }) =>
        setNote(
          added === 0
            ? alreadyThere === 0
              ? 'Google Calendar has no birthdays to copy.'
              : 'Nothing new: they were all here already.'
            : `Added ${added} ${added === 1 ? 'birthday' : 'birthdays'} from Google Calendar.`,
        ),
      )
      .catch((cause: unknown) => setNote(errorMessage(cause)));
  };

  return (
    <PageFrame
      title="Birthdays"
      loading={list.loading}
      error={list.error}
      empty={null}
      actions={
        google.status?.connected ? (
          <button type="button" onClick={importFromGoogle} className="btn">
            Import from Google Calendar
          </button>
        ) : undefined
      }
    >
      {error && (
        <p className="mb-3 text-bad" role="alert">
          {error}
        </p>
      )}
      {note && (
        <p className="mb-3 text-muted" role="status" data-testid="birthday-import-note">
          {note}
        </p>
      )}
      <BirthdayForm
        label="New birthday"
        submit="Add"
        onSubmit={({ name, month, day, year, notes }) =>
          act(core.call('birthdays.add', { name, month, day, ...(year === null ? {} : { year }), ...(notes === null ? {} : { notes }) }))
        }
      />
      {list.items.length === 0 ? (
        <p className="mt-6 text-muted">No birthdays saved. Add one above, or tell the assistant whose to remember.</p>
      ) : (
        <ul className="sheet mt-6" data-tone="rose" data-testid="birthday-list">
          {list.items.map((birthday) =>
            editing === birthday.id ? (
              <li key={birthday.id} className="row">
                <BirthdayForm
                  label={`Change ${birthday.name}`}
                  submit="Save"
                  birthday={birthday}
                  onSubmit={async (values) => {
                    if (await act(core.call('birthdays.update', { id: birthday.id, ...values }))) setEditing(null);
                    return false;
                  }}
                  onCancel={() => setEditing(null)}
                />
              </li>
            ) : (
              <li key={birthday.id} className="row flex items-baseline gap-4">
                <div className="min-w-0 flex-1">
                  <p className="selectable">{birthday.name}</p>
                  {birthday.notes && <p className="selectable mt-0.5 text-muted">{birthday.notes}</p>}
                </div>
                <div className="shrink-0 text-right">
                  <p>{formatDay(birthday.nextOccurrence)}</p>
                  <p className="meta">
                    {describeDistance(birthday.daysUntil)}
                    {birthday.turning !== null && ` · turning ${birthday.turning}`}
                  </p>
                </div>
                <div className="flex shrink-0 gap-2 self-center">
                  <button type="button" onClick={() => setEditing(birthday.id)} className="btn btn-sm">
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void act(core.call('birthdays.remove', { id: birthday.id }))}
                    className="btn btn-sm"
                  >
                    Remove
                  </button>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
    </PageFrame>
  );
}

/** The fields of one birthday, for a new one or for changing one. `onSubmit` says whether to empty the fields. */
function BirthdayForm(props: {
  label: string;
  submit: string;
  birthday?: Birthday;
  onSubmit: (values: BirthdayValues) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const { birthday } = props;
  const [name, setName] = useState(birthday?.name ?? '');
  const [day, setDay] = useState(birthday ? String(birthday.day) : '');
  const [month, setMonth] = useState(birthday?.month ?? 1);
  const [year, setYear] = useState(birthday?.year ? String(birthday.year) : '');
  const [notes, setNotes] = useState(birthday?.notes ?? '');
  const ready = name.trim() !== '' && /^\d{1,2}$/.test(day) && (year === '' || /^\d{4}$/.test(year));

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!ready) return;
    const note = notes.trim();
    void props
      .onSubmit({
        name: name.trim(),
        month,
        day: Number(day),
        year: year === '' ? null : Number(year),
        notes: note === '' ? null : note,
      })
      .then((clear) => {
        if (!clear) return;
        setName('');
        setDay('');
        setMonth(1);
        setYear('');
        setNotes('');
      });
  };

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2.5" aria-label={props.label}>
      <input
        value={name}
        onChange={(event) => setName(event.target.value)}
        maxLength={BIRTHDAY_NAME_LIMIT}
        placeholder="Whose birthday…"
        aria-label="Name"
        autoFocus={birthday !== undefined}
        className="field selectable min-w-0 flex-1 basis-48"
      />
      <input
        value={day}
        onChange={(event) => setDay(event.target.value)}
        inputMode="numeric"
        maxLength={2}
        placeholder="Day"
        aria-label="Day"
        className="field w-20"
      />
      <select value={month} onChange={(event) => setMonth(Number(event.target.value))} aria-label="Month" className="field">
        {MONTHS.map((label, index) => (
          <option key={label} value={index + 1}>
            {label}
          </option>
        ))}
      </select>
      <input
        value={year}
        onChange={(event) => setYear(event.target.value)}
        inputMode="numeric"
        maxLength={4}
        placeholder="Year, if known"
        aria-label="Year"
        className="field w-36"
      />
      <input
        value={notes}
        onChange={(event) => setNotes(event.target.value)}
        maxLength={BIRTHDAY_NOTES_LIMIT}
        placeholder="Notes"
        aria-label="Notes"
        className="field selectable min-w-0 flex-1 basis-48"
      />
      <button type="submit" disabled={!ready} className="btn btn-primary">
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

function describeDistance(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  return `in ${days} days`;
}
