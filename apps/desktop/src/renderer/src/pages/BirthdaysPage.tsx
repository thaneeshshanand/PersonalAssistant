import { useState } from 'react';
import type { Birthday } from '@assistant/protocol';
import { core } from '../lib/core';
import { errorMessage, formatDay } from '../lib/format';
import { useGoogle } from '../lib/useGoogle';
import { useList } from '../lib/useList';
import { PageFrame } from './PageFrame';

export function BirthdaysPage() {
  const list = useList<Birthday>('birthdays', async () => (await core.call('birthdays.list', {})).birthdays);
  const google = useGoogle();
  const [note, setNote] = useState<string | null>(null);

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
      empty={list.items.length === 0 && note === null ? 'No birthdays saved. Tell the assistant whose to remember.' : null}
      actions={
        google.status?.connected ? (
          <button type="button" onClick={importFromGoogle} className="rounded-md border border-line px-2.5 py-1 hover:bg-line/50">
            Import from Google Calendar
          </button>
        ) : undefined
      }
    >
      {note && (
        <p className="mb-3 text-muted" role="status" data-testid="birthday-import-note">
          {note}
        </p>
      )}
      <ul className={list.items.length === 0 ? 'hidden' : 'rounded-lg border border-line'} data-testid="birthday-list">
        {list.items.map((birthday) => (
          <li key={birthday.id} className="flex items-baseline gap-4 border-b border-line px-4 py-2.5 last:border-b-0">
            <div className="min-w-0 flex-1">
              <p className="selectable">{birthday.name}</p>
              {birthday.notes && <p className="selectable mt-0.5 text-muted">{birthday.notes}</p>}
            </div>
            <div className="shrink-0 text-right">
              <p>{formatDay(birthday.nextOccurrence)}</p>
              <p className="text-[11px] text-muted">
                {describeDistance(birthday.daysUntil)}
                {birthday.turning !== null && ` · turning ${birthday.turning}`}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </PageFrame>
  );
}

function describeDistance(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  return `in ${days} days`;
}
