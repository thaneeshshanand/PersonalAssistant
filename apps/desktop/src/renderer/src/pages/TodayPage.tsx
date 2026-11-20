import { useState, type ReactNode } from 'react';
import type { Reminder, Todo, TodaySummary } from '@assistant/protocol';
import { Markdown } from '../components/Markdown';
import { core } from '../lib/core';
import { errorMessage, formatClock, formatDay, formatDue } from '../lib/format';
import { useList } from '../lib/useList';
import type { SectionId } from '../sections';
import { EventRow } from './CalendarPage';

/** What needs your attention today: due todos, reminders, birthdays and the briefing. */
export function TodayPage({ onOpen }: { onOpen: (section: SectionId) => void }) {
  const today = useList<TodaySummary>(['todos', 'reminders', 'birthdays', 'tasks', 'inbox', 'calendar', 'google'], async () => [
    await core.call('today.get', {}),
  ]);
  const [error, setError] = useState<string | null>(null);
  const summary = today.items[0];

  // These are your own actions, sent straight to the core rather than through the assistant.
  const act = (action: Promise<unknown>): void => {
    setError(null);
    action.catch((cause: unknown) => setError(errorMessage(cause)));
  };

  return (
    <div className="mx-auto max-w-2xl px-10 py-8">
      <h1 className="text-lg font-semibold">Today</h1>
      {summary && <p className="mt-0.5 text-muted">{formatDay(summary.date)}</p>}
      {(error ?? today.error) && (
        <p className="mt-3 text-bad" role="alert">
          {error ?? today.error}
        </p>
      )}
      {!summary && !today.error && <p className="mt-6 text-muted">Loading…</p>}

      {summary && (
        <>
          {summary.inboxCount > 0 && (
            <button
              type="button"
              onClick={() => onOpen('automations')}
              className="mt-4 flex w-full items-center justify-between rounded-lg border border-warn/50 bg-warn/5 px-4 py-2.5 text-left"
              data-testid="inbox-banner"
            >
              <span>
                {summary.inboxCount} {summary.inboxCount === 1 ? 'action is' : 'actions are'} waiting for your
                approval
              </span>
              <span className="font-medium text-accent">Review</span>
            </button>
          )}

          <Section title="Briefing">
            {summary.briefing ? (
              <div className="rounded-lg border border-line px-4 py-3" data-testid="briefing">
                <Markdown text={summary.briefing.output || 'Nothing to report.'} />
                <p className="mt-2 text-[11px] text-muted">Prepared at {formatClock(summary.briefing.startedAt)}</p>
              </div>
            ) : (
              <Empty>No briefing yet today. It is prepared at the time set under Automations.</Empty>
            )}
          </Section>

          {summary.events !== null && (
            <Section title={`Calendar (${summary.events.length})`}>
              {summary.calendarProblem ? (
                <p className="text-warn" role="status">
                  {summary.calendarProblem}
                </p>
              ) : summary.events.length === 0 ? (
                <Empty>Nothing on your calendar today.</Empty>
              ) : (
                <ul className="rounded-lg border border-line" data-testid="today-events">
                  {summary.events.map((event) => (
                    <EventRow key={`${event.calendarId}/${event.id}`} event={event} />
                  ))}
                </ul>
              )}
            </Section>
          )}

          <Section title={`Due or overdue (${summary.todos.length})`}>
            {summary.todos.length === 0 ? (
              <Empty>Nothing is due.</Empty>
            ) : (
              <ul className="rounded-lg border border-line" data-testid="today-todos">
                {summary.todos.map((todo) => (
                  <TodoRow
                    key={todo.id}
                    todo={todo}
                    today={summary.date}
                    onDone={() => act(core.call('todos.setDone', { id: todo.id, done: true }))}
                  />
                ))}
              </ul>
            )}
          </Section>

          <Section title={`Reminders (${summary.reminders.length})`}>
            {summary.reminders.length === 0 ? (
              <Empty>No reminders today.</Empty>
            ) : (
              <ul className="rounded-lg border border-line" data-testid="today-reminders">
                {summary.reminders.map((reminder) => (
                  <ReminderRow
                    key={reminder.id}
                    reminder={reminder}
                    onSnooze={(minutes) => act(core.call('reminders.snooze', { id: reminder.id, minutes }))}
                    onCancel={() => act(core.call('reminders.cancel', { id: reminder.id }))}
                  />
                ))}
              </ul>
            )}
          </Section>

          <Section title="Birthdays this week">
            {summary.birthdays.length === 0 ? (
              <Empty>None in the next seven days.</Empty>
            ) : (
              <ul className="rounded-lg border border-line" data-testid="today-birthdays">
                {summary.birthdays.map((birthday) => (
                  <li key={birthday.id} className="flex items-baseline gap-4 border-b border-line px-4 py-2.5 last:border-b-0">
                    <span className="selectable min-w-0 flex-1">{birthday.name}</span>
                    <span className="shrink-0 text-muted">
                      {birthday.daysUntil === 0 ? 'today' : formatDay(birthday.nextOccurrence)}
                      {birthday.turning !== null && ` · turning ${birthday.turning}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6" aria-label={title}>
      <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">{title}</h2>
      {children}
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-muted">{children}</p>;
}

function TodoRow({ todo, today, onDone }: { todo: Todo; today: string; onDone: () => void }) {
  const overdue = todo.dueAt !== null && todo.dueAt.slice(0, 10) < today;
  return (
    <li className="flex items-start gap-3 border-b border-line px-4 py-2.5 last:border-b-0">
      <input
        type="checkbox"
        checked={false}
        onChange={onDone}
        aria-label={`Mark "${todo.title}" as done`}
        className="mt-0.5 h-4 w-4 accent-accent"
      />
      <div className="min-w-0 flex-1">
        <p className="selectable">{todo.title}</p>
        {todo.dueAt && (
          <p className={`mt-0.5 text-[11px] ${overdue ? 'text-bad' : 'text-muted'}`}>
            {overdue ? 'Overdue since' : 'Due'} {formatDue(todo.dueAt)}
          </p>
        )}
      </div>
    </li>
  );
}

function ReminderRow(props: { reminder: Reminder; onSnooze: (minutes: number) => void; onCancel: () => void }) {
  const { reminder } = props;
  const fired = reminder.status === 'fired';
  return (
    <li
      className="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-b-0"
      data-status={reminder.status}
    >
      <span className="w-16 shrink-0 tabular-nums text-muted">{formatClock(reminder.fireAt)}</span>
      <div className="min-w-0 flex-1">
        <p className="selectable">{reminder.message}</p>
        <p className="mt-0.5 text-[11px] text-muted">
          {fired ? 'You were notified' : 'Scheduled'}
          {reminder.recurrence && ' · repeats'}
        </p>
      </div>
      <div className="flex shrink-0 gap-1.5">
        <SmallButton onClick={() => props.onSnooze(10)}>Snooze 10 min</SmallButton>
        <SmallButton onClick={() => props.onSnooze(60)}>1 hour</SmallButton>
        {!fired && <SmallButton onClick={props.onCancel}>Cancel</SmallButton>}
      </div>
    </li>
  );
}

function SmallButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-md border border-line px-2 py-1 text-[12px] hover:bg-line/50"
    >
      {children}
    </button>
  );
}
