import { useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { useCoreStatus } from './lib/useCoreStatus';
import { ActivityPage } from './pages/ActivityPage';
import { BirthdaysPage } from './pages/BirthdaysPage';
import { ChatPage } from './pages/ChatPage';
import { ComingSoon } from './pages/ComingSoon';
import { PermissionsPage } from './pages/PermissionsPage';
import { SettingsPage } from './pages/SettingsPage';
import { TodosPage } from './pages/TodosPage';
import { sections, type SectionId } from './sections';

export function App() {
  const [active, setActive] = useState<SectionId>('chat');
  const core = useCoreStatus();
  const section = sections.find((candidate) => candidate.id === active) ?? sections[0]!;
  const ready = core.phase === 'running';
  const paused = ready && core.status.agent.paused;

  return (
    <div className="flex h-full">
      <Sidebar active={active} onSelect={setActive} core={core} />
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
            ) : section.id === 'todos' ? (
              <TodosPage />
            ) : section.id === 'birthdays' ? (
              <BirthdaysPage />
            ) : section.id === 'activity' ? (
              <ActivityPage />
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

function ComingUp({ core }: { core: 'starting' | 'failed' | 'running' }) {
  return (
    <p className="p-10 text-muted">
      {core === 'failed' ? 'The assistant core is not running. See Settings for details.' : 'Starting…'}
    </p>
  );
}
