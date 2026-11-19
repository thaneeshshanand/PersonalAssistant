import { core as coreClient } from '../lib/core';
import type { CoreState } from '../lib/useCoreStatus';
import { sections, type SectionId } from '../sections';

interface SidebarProps {
  active: SectionId;
  onSelect: (id: SectionId) => void;
  core: CoreState;
  /** Actions waiting in the approval inbox. */
  inboxCount: number;
}

export function Sidebar({ active, onSelect, core, inboxCount }: SidebarProps) {
  return (
    <aside className="flex w-52 shrink-0 flex-col border-r border-line bg-panel">
      {/* Room for the window's traffic-light buttons. */}
      <div className="drag-region h-11 shrink-0" />
      <nav className="flex-1 overflow-y-auto px-2" aria-label="Sections">
        {sections.map((section) => {
          const selected = section.id === active;
          return (
            <button
              key={section.id}
              type="button"
              onClick={() => onSelect(section.id)}
              data-section={section.id}
              aria-current={selected ? 'page' : undefined}
              className={`mb-0.5 block w-full rounded-md px-2.5 py-1.5 text-left ${
                selected ? 'bg-accent/15 font-medium text-ink' : 'text-muted hover:bg-line/60 hover:text-ink'
              }`}
            >
              <span className="flex items-center justify-between gap-2">
                {section.label}
                {section.id === 'automations' && inboxCount > 0 && (
                  <span
                    className="rounded-full bg-warn px-1.5 text-[10px] font-semibold text-white"
                    aria-label={`${inboxCount} waiting for approval`}
                    data-testid="inbox-badge"
                  >
                    {inboxCount}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </nav>
      <CoreStatusLine core={core} />
    </aside>
  );
}

function CoreStatusLine({ core }: { core: CoreState }) {
  const paused = core.phase === 'running' && core.status.agent.paused;
  const view = paused
    ? { dot: 'bg-warn', text: 'Paused' }
    : core.phase === 'running'
      ? { dot: 'bg-ok', text: 'Running · encrypted' }
      : core.phase === 'failed'
        ? { dot: 'bg-bad', text: 'Core unavailable' }
        : { dot: 'bg-warn', text: 'Core starting…' };
  return (
    <div
      className="flex items-center gap-2 border-t border-line px-3 py-2.5 text-[11px] text-muted"
      data-testid="core-status"
      data-phase={core.phase}
      data-paused={paused}
    >
      <span className={`h-2 w-2 rounded-full ${view.dot}`} aria-hidden="true" />
      <span className="flex-1">{view.text}</span>
      {core.phase === 'running' && (
        <button
          type="button"
          onClick={() => void coreClient.call('agent.setPaused', { paused: !paused })}
          className="rounded px-1.5 py-0.5 hover:bg-line/60 hover:text-ink"
        >
          {paused ? 'Resume' : 'Pause'}
        </button>
      )}
    </div>
  );
}
