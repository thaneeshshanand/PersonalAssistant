import { useEffect, useState } from 'react';
import type { PendingAction } from '@assistant/protocol';
import { Sidebar } from './components/Sidebar';
import { core as coreClient, host } from './lib/core';
import { useCoreEvent } from './lib/events';
import { noteEditor } from './lib/noteEditor';
import { useCoreStatus } from './lib/useCoreStatus';
import { useList } from './lib/useList';
import { ActivityPage } from './pages/ActivityPage';
import { AutomationsPage } from './pages/AutomationsPage';
import { BirthdaysPage } from './pages/BirthdaysPage';
import { CalendarPage } from './pages/CalendarPage';
import { ChatPage } from './pages/ChatPage';
import { ComingSoon } from './pages/ComingSoon';
import { MemoryPage } from './pages/MemoryPage';
import { NotesPage } from './pages/NotesPage';
import { PermissionsPage } from './pages/PermissionsPage';
import { RemindersPage } from './pages/RemindersPage';
import { SettingsPage } from './pages/SettingsPage';
import { TodayPage } from './pages/TodayPage';
import { TodosPage } from './pages/TodosPage';
import { sections, type SectionId } from './sections';

export function App() {
  const [active, setActive] = useState<SectionId>('chat');
  // The note a todo's link asked for; choosing a screen yourself clears it.
  const [noteToOpen, setNoteToOpen] = useState<string | null>(null);
  const select = (section: SectionId): void => {
    setNoteToOpen(null);
    setActive(section);
  };
  const openNote = (id: string): void => {
    setNoteToOpen(id);
    setActive('notes');
  };
  const core = useCoreStatus();
  const section = sections.find((candidate) => candidate.id === active) ?? sections[0]!;
  const ready = core.phase === 'running';
  const paused = ready && core.status.agent.paused;
  const inboxCount = useInboxCount(ready);

  // Clicking a notification brings the window to the screen it is about.
  useCoreEvent('host.navigate', ({ section: target }) => setActive(target));
  // The assistant was asked to open a note (D-131). It names the note; the screen is still yours to leave.
  // It never replaces a note you are in the middle of writing.
  useCoreEvent('notes.show', ({ id }) => {
    if (!noteEditor.hasUnsaved()) openNote(id);
  });
  // Dictation is for the note that is open (D-130). With none open there is nowhere for it to go.
  useCoreEvent('host.dictate.started', () => {
    if (!noteEditor.isOpen()) void host.call('host.dictate.stop', {}).catch(() => undefined);
  });

  return (
    <div className="flex h-full">
      <Sidebar active={active} onSelect={select} core={core} inboxCount={inboxCount} />
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="drag-region h-11 shrink-0" />
        {/* Chat stays mounted so a reply in progress survives a visit to another screen. */}
        <div className={`min-h-0 flex-1 ${active === 'chat' ? '' : 'hidden'}`}>
          {ready ? <ChatPage paused={paused} /> : <ComingUp core={core.phase} />}
        </div>
        {active !== 'chat' && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            {section.id === 'settings' ? (
              <SettingsPage core={core} />
            ) : !ready ? (
              <ComingUp core={core.phase} />
            ) : section.id === 'today' ? (
              <TodayPage onOpen={setActive} />
            ) : section.id === 'todos' ? (
              <TodosPage onOpenNote={openNote} />
            ) : section.id === 'notes' ? (
              <NotesPage key={noteToOpen ?? 'list'} open={noteToOpen} />
            ) : section.id === 'reminders' ? (
              <RemindersPage />
            ) : section.id === 'calendar' ? (
              <CalendarPage onOpen={setActive} />
            ) : section.id === 'birthdays' ? (
              <BirthdaysPage />
            ) : section.id === 'automations' ? (
              <AutomationsPage paused={paused} />
            ) : section.id === 'activity' ? (
              <ActivityPage />
            ) : section.id === 'memory' ? (
              <MemoryPage />
            ) : section.id === 'permissions' ? (
              <PermissionsPage paused={paused} />
            ) : (
              <ComingSoon section={section} />
            )}
          </div>
        )}
      </main>
    </div>
  );
}

/** How many actions are waiting for approval, for the badge in the sidebar. */
function useInboxCount(ready: boolean): number {
  const inbox = useList<PendingAction>('inbox', async () =>
    ready ? (await coreClient.call('inbox.list', {})).actions : [],
  );
  // The first load happens before the core is up; ask again once it is.
  const { reload } = inbox;
  useEffect(() => {
    if (ready) reload();
  }, [ready, reload]);
  return inbox.items.length;
}

function ComingUp({ core }: { core: 'starting' | 'failed' | 'running' }) {
  return (
    <p className="px-11 py-6 text-muted">
      {core === 'failed' ? 'The assistant core is not running. See Settings for details.' : 'Starting…'}
    </p>
  );
}
