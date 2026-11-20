import { useState, type ReactNode } from 'react';
import type { Reminder, Todo, TodaySummary } from '@assistant/protocol';
import { Markdown } from '../components/Markdown';
import { Icon, Sun } from '../components/Sketch';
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
    <div className="page">
      <div className="flex items-center gap-4">
        <Sun />
        <h1 className="page-title">Today</h1>
        {summary && <p className="ml-1 text-lg text-soft">{formatDay(summary.date)}</p>}
      </div>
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
              className="callout mt-5 flex w-full cursor-pointer items-center justify-between gap-4 text-left"
              data-testid="inbox-banner"
            >
              <span className="flex items-center gap-2.5">
                <Icon name="warning" />
                {summary.inboxCount} {summary.inboxCount === 1 ? 'action is' : 'actions are'} waiting for your
                approval
              </span>
              <span className="border-b-2 border-accent text-accent-ink">Review</span>
            </button>
          )}

          {/* Two columns when the window is wide enough, one when it is not. */}
          <div className="mt-6 flex flex-wrap items-start gap-x-8 gap-y-6">
            <div className="flex min-w-0 flex-1 basis-[340px] flex-col gap-6">
              <Section title="Briefing" tone="note">
                {summary.briefing ? (
                  <div className="hachure">
                    <div className="sheet px-5 py-3.5" data-testid="briefing">
                      <Markdown text={summary.briefing.output || 'Nothing to report.'} />
                      <p className="meta mt-2">Prepared at {formatClock(summary.briefing.startedAt)}</p>
                    </div>
                  </div>
                ) : (
                  <Empty>No briefing yet today. It is prepared at the time set under Automations.</Empty>
                )}
              </Section>

              <Section title={`Due or overdue (${summary.todos.length})`}>
                {summary.todos.length === 0 ? (
                  <Empty>Nothing is due.</Empty>
                ) : (
                  <ul className="sheet" data-testid="today-todos">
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
            </div>

            <div className="flex min-w-0 flex-1 basis-[340px] flex-col gap-6">
              {summary.events !== null && (
                <Section title={`Calendar (${summary.events.length})`} tone="sky">
                  {summary.calendarProblem ? (
                    <p className="text-warn" role="status">
                      {summary.calendarProblem}
                    </p>
                  ) : summary.events.length === 0 ? (
                    <Empty>Nothing on your calendar today.</Empty>
                  ) : (
                    <ul className="sheet timed" data-testid="today-events">
                      {summary.events.map((event) => (
                        <EventRow key={`${event.calendarId}/${event.id}`} event={event} />
                      ))}
                    </ul>
                  )}
                </Section>
              )}

              <Section title={`Reminders (${summary.reminders.length})`} tone="mint">
                {summary.reminders.length === 0 ? (
                  <Empty>No reminders today.</Empty>
                ) : (
                  <ul className="sheet timed" data-testid="today-reminders">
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

              <Section title="Birthdays this week" tone="rose">
                {summary.birthdays.length === 0 ? (
                  <Empty>None in the next seven days.</Empty>
                ) : (
                  <ul className="sheet" data-testid="today-birthdays">
                    {summary.birthdays.map((birthday) => (
                      <li key={birthday.id} className="row flex items-baseline gap-4">
                        <span className="selectable min-w-0 flex-1">{birthday.name}</span>
                        <span className="shrink-0 text-soft">
                          {birthday.daysUntil === 0 ? 'today' : formatDay(birthday.nextOccurrence)}
                          {birthday.turning !== null && ` · turning ${birthday.turning}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** A titled block. The tone tints its panel on the whiteboard and colours its heading on the chalkboard. */
function Section({ title, tone, children }: { title: string; tone?: string; children: ReactNode }) {
  return (
    <section aria-label={title} data-tone={tone}>
      <h2 className="section-title mb-2">{title}</h2>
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
    <li className="row flex items-start gap-3">
      <input
        type="checkbox"
        checked={false}
        onChange={onDone}
        aria-label={`Mark "${todo.title}" as done`}
        className="mt-px"
      />
      <div className="min-w-0 flex-1">
        <p className="selectable">{todo.title}</p>
        {todo.dueAt && (
          <p className={`text-xs ${overdue ? 'text-bad' : 'text-muted'}`}>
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
    <li className="row" data-status={reminder.status}>
      <span className="time">{formatClock(reminder.fireAt)}</span>
      <div className="min-w-0">
        <p className="selectable">{reminder.message}</p>
        <p className="meta">
          {fired ? 'You were notified' : 'Scheduled'}
          {reminder.recurrence && ' · repeats'}
        </p>
        <div className="mt-1.5 flex flex-wrap gap-2">
          <SmallButton onClick={() => props.onSnooze(10)}>Snooze 10 min</SmallButton>
          <SmallButton onClick={() => props.onSnooze(60)}>1 hour</SmallButton>
          {!fired && <SmallButton onClick={props.onCancel}>Cancel</SmallButton>}
        </div>
      </div>
    </li>
  );
}

function SmallButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="btn btn-sm">
      {children}
    </button>
  );
}
