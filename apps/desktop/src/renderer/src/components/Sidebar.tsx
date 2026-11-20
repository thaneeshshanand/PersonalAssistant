import { core as coreClient } from '../lib/core';
import type { CoreState } from '../lib/useCoreStatus';
import { sections, type SectionId } from '../sections';
import { Blob, Icon, VerticalRule } from './Sketch';

interface SidebarProps {
  active: SectionId;
  onSelect: (id: SectionId) => void;
  core: CoreState;
  /** Actions waiting in the approval inbox. */
  inboxCount: number;
}

export function Sidebar({ active, onSelect, core, inboxCount }: SidebarProps) {
  return (
    <aside className="relative flex w-57 shrink-0 flex-col">
      <VerticalRule />
      {/* Room for the window's traffic-light buttons. */}
      <div className="drag-region h-11 shrink-0" />
      <p className="shrink-0 px-6 pb-3 text-2xl">Assistant</p>
      <nav className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3" aria-label="Sections">
        {sections.map((section) => {
          const selected = section.id === active;
          return (
            <button
              key={section.id}
              type="button"
              onClick={() => onSelect(section.id)}
              data-section={section.id}
              aria-current={selected ? 'page' : undefined}
              className="nav-item shrink-0"
            >
              <Icon name={section.id} />
              <span className="min-w-0 flex-1 truncate">{section.label}</span>
              {section.id === 'automations' && inboxCount > 0 && (
                <span className="count" aria-label={`${inboxCount} waiting for approval`} data-testid="inbox-badge">
                  {inboxCount}
                </span>
              )}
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
    ? ({ state: 'warn', text: 'Paused' } as const)
    : core.phase === 'running'
      ? ({ state: 'ok', text: 'Running · encrypted' } as const)
      : core.phase === 'failed'
        ? ({ state: 'bad', text: 'Core unavailable' } as const)
        : ({ state: 'warn', text: 'Core starting…' } as const);
  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 py-3 pl-6 pr-4 text-xs text-soft"
      data-testid="core-status"
      data-phase={core.phase}
      data-paused={paused}
    >
      <Blob state={view.state} />
      <span className="whitespace-nowrap">{view.text}</span>
      {/* The lettering is too wide for both on one line, so the button sits under the status. */}
      {core.phase === 'running' && (
        <button
          type="button"
          onClick={() => void coreClient.call('agent.setPaused', { paused: !paused })}
          className="btn btn-sm ml-4.5"
        >
          {paused ? 'Resume' : 'Pause'}
        </button>
      )}
    </div>
  );
}
