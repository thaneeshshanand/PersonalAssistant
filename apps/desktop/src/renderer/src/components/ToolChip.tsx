import type { ToolCallRecord } from '@assistant/protocol';
import { Icon, type IconName } from './Sketch';

export type ToolChipState =
  | { phase: 'running'; callId: string; title: string }
  | { phase: 'finished'; call: ToolCallRecord };

/** One line per action the assistant took or was refused. */
export function ToolChip({ state }: { state: ToolChipState }) {
  if (state.phase === 'running') {
    return (
      <div className="chip" data-testid="tool-chip" data-outcome="running">
        <Icon name="dots" className="icon-sm icon-bold text-warn" />
        <span>{state.title}</span>
      </div>
    );
  }

  const { call } = state;
  const view: { mark: IconName; tone: string; suffix: string } =
    call.outcome === 'executed'
      ? { mark: 'check', tone: 'text-ok', suffix: '' }
      : call.outcome === 'denied'
        ? { mark: 'cross', tone: 'text-bad', suffix: 'not done' }
        : call.outcome === 'queued'
          ? { mark: 'clock', tone: 'text-warn', suffix: 'waiting for your approval' }
          : { mark: 'bang', tone: 'text-warn', suffix: 'failed' };

  return (
    <div className="chip" data-testid="tool-chip" data-outcome={call.outcome}>
      <Icon name={view.mark} className={`icon-sm icon-bold ${view.tone}`} />
      <span className="selectable min-w-0">
        {call.title}
        {view.suffix && <span className={view.tone}> · {view.suffix}</span>}
        {call.detail && <span> — {call.detail}</span>}
      </span>
    </div>
  );
}
