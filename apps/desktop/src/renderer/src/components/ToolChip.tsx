import type { ToolCallRecord } from '@assistant/protocol';

export type ToolChipState =
  | { phase: 'running'; callId: string; title: string }
  | { phase: 'finished'; call: ToolCallRecord };

/** One line per action the assistant took or was refused. */
export function ToolChip({ state }: { state: ToolChipState }) {
  if (state.phase === 'running') {
    return (
      <div className="flex items-baseline gap-2 text-muted" data-testid="tool-chip" data-outcome="running">
        <span aria-hidden="true">…</span>
        <span>{state.title}</span>
      </div>
    );
  }

  const { call } = state;
  const view =
    call.outcome === 'executed'
      ? { mark: '✓', tone: 'text-ok', suffix: '' }
      : call.outcome === 'denied'
        ? { mark: '✕', tone: 'text-bad', suffix: 'not done' }
        : call.outcome === 'queued'
          ? { mark: '◷', tone: 'text-warn', suffix: 'waiting for your approval' }
          : { mark: '!', tone: 'text-warn', suffix: 'failed' };

  return (
    <div className="flex items-baseline gap-2 text-muted" data-testid="tool-chip" data-outcome={call.outcome}>
      <span className={view.tone} aria-hidden="true">
        {view.mark}
      </span>
      <span className="selectable">
        {call.title}
        {view.suffix && <span className={view.tone}> · {view.suffix}</span>}
        {call.detail && <span> — {call.detail}</span>}
      </span>
    </div>
  );
}
