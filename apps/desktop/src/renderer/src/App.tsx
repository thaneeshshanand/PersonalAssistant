import { useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { useCoreStatus } from './lib/useCoreStatus';
import { ComingSoon } from './pages/ComingSoon';
import { SettingsPage } from './pages/SettingsPage';
import { sections, type SectionId } from './sections';

export function App() {
  const [active, setActive] = useState<SectionId>('settings');
  const core = useCoreStatus();
  const section = sections.find((candidate) => candidate.id === active) ?? sections[0]!;

  return (
    <div className="flex h-full">
      <Sidebar active={active} onSelect={setActive} core={core} />
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="drag-region h-11 shrink-0" />
        <div className="min-h-0 flex-1 overflow-y-auto">
          {section.id === 'settings' ? <SettingsPage core={core} /> : <ComingSoon section={section} />}
        </div>
      </main>
    </div>
  );
}
