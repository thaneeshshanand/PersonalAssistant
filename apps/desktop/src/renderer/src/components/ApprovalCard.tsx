import { useState } from 'react';
import type { ApprovalRequest } from '@assistant/protocol';
import { core } from '../lib/core';
import { engineLabel, riskLabel, riskLevel } from '../lib/format';
import { Icon } from './Sketch';

/** What a separate model, shown only the request and the action, made of it. */
export function SecondOpinionLine({ opinion }: { opinion: NonNullable<ApprovalRequest['secondOpinion']> }) {
  const view =
    opinion.verdict === 'ok'
      ? ({ tone: 'text-ok', mark: 'check', lead: 'Independent check: looks consistent with your request.' } as const)
      : opinion.verdict === 'suspicious'
        ? ({ tone: 'text-warn', mark: 'bang', lead: 'Independent check has doubts.' } as const)
        : ({ tone: 'text-bad', mark: 'cross', lead: 'Independent check advises against this.' } as const);
  return (
    <p className="flex items-start gap-2" data-testid="second-opinion" data-verdict={opinion.verdict}>
      <Icon name={view.mark} className={`icon-sm icon-bold mt-0.5 ${view.tone}`} />
      <span className="min-w-0">
        <span className={view.tone}>{view.lead}</span> <span className="selectable text-muted">{opinion.reason}</span>
        {opinion.provider && <span className="text-muted"> · checked by {engineLabel(opinion.provider)}</span>}
      </span>
    </p>
  );
}

/** The name and value pairs that say exactly what an action would do. */
export function ActionFields({ fields }: { fields: ApprovalRequest['fields'] }) {
  if (fields.length === 0) return null;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5">
      {fields.map((field) => (
        <div key={field.label} className="contents">
          <dt className="text-muted">{field.label}</dt>
          <dd className="selectable min-w-0 break-words">{field.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Asks the user whether the assistant may do one specific thing. Everything
 * shown here was built by the core from the validated tool call; none of it is
 * text written by the model. The card is coloured by how risky the action is.
 */
export function ApprovalCard({ request }: { request: ApprovalRequest }) {
  const [busy, setBusy] = useState(false);

  const answer = (decision: 'approve' | 'always' | 'deny'): void => {
    setBusy(true);
    // The card disappears when the core confirms the request is resolved.
    core.call('approvals.resolve', { id: request.id, decision }).catch(() => setBusy(false));
  };

  return (
    <div className="hachure my-4">
      <section
        className="ask flex flex-col gap-2.5"
        data-risk={riskLevel(request.risk)}
        data-testid="approval-card"
        aria-label="Approval needed"
      >
        <div className="flex items-center justify-between gap-4">
          <h3 className="ask-kicker">
            <Icon name="warning" />
            Approval needed
          </h3>
          <span className="tag tag-tilt" data-tone={riskLevel(request.risk)}>
            {riskLabel(request.risk)}
          </span>
        </div>
        <p className="ask-title selectable">{request.title}</p>

        <ActionFields fields={request.fields} />

        {request.reasons.length > 0 && (
          <p>
            Why you are being asked: <span className="text-muted">{request.reasons.join(' ')}</span>
          </p>
        )}

        {request.secondOpinion && <SecondOpinionLine opinion={request.secondOpinion} />}

        {(request.spokenAnswer || request.spokenApproval) && (
          <p className="text-muted" data-testid="spoken-answer">
            {request.spokenApproval
              ? 'Approve by voice is on, so this is read out in full and you can answer aloud: say yes or no. The buttons work too.'
              : 'You asked aloud, so you can answer aloud: say yes or no. The buttons work too.'}
          </p>
        )}

        <div className="mt-1 flex flex-wrap gap-3">
          <button type="button" disabled={busy} onClick={() => answer('approve')} className="btn btn-primary">
            Approve once
          </button>
          {request.alwaysAllowLabel && (
            <button
              type="button"
              disabled={busy}
              onClick={() => answer('always')}
              title="Saved under Permissions, where you can revoke it"
              className="btn"
            >
              Always allow: {request.alwaysAllowLabel}
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => answer('deny')} className="btn btn-danger">
            Deny
          </button>
        </div>
      </section>
    </div>
  );
}
