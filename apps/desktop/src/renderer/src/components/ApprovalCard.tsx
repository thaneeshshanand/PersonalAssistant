import { useState } from 'react';
import type { ApprovalRequest } from '@assistant/protocol';
import { core } from '../lib/core';
import { engineLabel, riskLabel, riskTone } from '../lib/format';

/** What a separate model, shown only the request and the action, made of it. */
export function SecondOpinionLine({ opinion }: { opinion: NonNullable<ApprovalRequest['secondOpinion']> }) {
  const view =
    opinion.verdict === 'ok'
      ? { tone: 'text-ok', lead: 'Independent check: looks consistent with your request.' }
      : opinion.verdict === 'suspicious'
        ? { tone: 'text-warn', lead: 'Independent check has doubts.' }
        : { tone: 'text-bad', lead: 'Independent check advises against this.' };
  return (
    <p className="mt-2" data-testid="second-opinion" data-verdict={opinion.verdict}>
      <span className={`font-medium ${view.tone}`}>{view.lead}</span>{' '}
      <span className="selectable text-muted">{opinion.reason}</span>
      {opinion.provider && <span className="text-muted"> · checked by {engineLabel(opinion.provider)}</span>}
    </p>
  );
}

/**
 * Asks the user whether the assistant may do one specific thing. Everything
 * shown here was built by the core from the validated tool call; none of it is
 * text written by the model.
 */
export function ApprovalCard({ request }: { request: ApprovalRequest }) {
  const [busy, setBusy] = useState(false);

  const answer = (decision: 'approve' | 'always' | 'deny'): void => {
    setBusy(true);
    // The card disappears when the core confirms the request is resolved.
    core.call('approvals.resolve', { id: request.id, decision }).catch(() => setBusy(false));
  };

  return (
    <section
      className="my-3 rounded-lg border border-warn/50 bg-warn/5 p-4"
      data-testid="approval-card"
      aria-label="Approval needed"
    >
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Approval needed</h3>
        <span className={`text-xs font-medium ${riskTone(request.risk)}`}>{riskLabel(request.risk)}</span>
      </div>
      <p className="selectable mt-2 font-medium">{request.title}</p>

      {request.fields.length > 0 && (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          {request.fields.map((field) => (
            <div key={field.label} className="contents">
              <dt className="text-muted">{field.label}</dt>
              <dd className="selectable min-w-0 break-words">{field.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {request.reasons.length > 0 && (
        <p className="mt-3 text-muted">
          <span className="font-medium text-ink">Why you are being asked: </span>
          {request.reasons.join(' ')}
        </p>
      )}

      {request.secondOpinion && <SecondOpinionLine opinion={request.secondOpinion} />}

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => answer('approve')}
          className="rounded-md bg-accent px-3 py-1.5 font-medium text-white disabled:opacity-50"
        >
          Approve once
        </button>
        {request.alwaysAllowLabel && (
          <button
            type="button"
            disabled={busy}
            onClick={() => answer('always')}
            title="Saved under Permissions, where you can revoke it"
            className="rounded-md border border-line px-3 py-1.5 font-medium hover:bg-line/50 disabled:opacity-50"
          >
            Always allow: {request.alwaysAllowLabel}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => answer('deny')}
          className="rounded-md border border-line px-3 py-1.5 font-medium hover:bg-line/50 disabled:opacity-50"
        >
          Deny
        </button>
      </div>
    </section>
  );
}
