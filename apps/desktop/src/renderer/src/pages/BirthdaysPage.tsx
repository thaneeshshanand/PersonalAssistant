import type { Birthday } from '@assistant/protocol';
import { core } from '../lib/core';
import { formatDay } from '../lib/format';
import { useList } from '../lib/useList';
import { PageFrame } from './PageFrame';

export function BirthdaysPage() {
  const list = useList<Birthday>('birthdays', async () => (await core.call('birthdays.list', {})).birthdays);

  return (
    <PageFrame
      title="Birthdays"
      loading={list.loading}
      error={list.error}
      empty={list.items.length === 0 ? 'No birthdays saved. Tell the assistant whose to remember.' : null}
    >
      <ul className="rounded-lg border border-line" data-testid="birthday-list">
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
