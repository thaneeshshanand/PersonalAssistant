import type { ProviderInfo } from '@assistant/protocol';
import { Icon } from './Sketch';
import { core } from '../lib/core';
import { useProviders } from '../lib/useProviders';
import { ErrorNote } from './ErrorNote';

/**
 * Which companies' models may answer, in what order, and what each may be
 * sent. Everything typed into a chat goes to the provider that answers it, so
 * each one is a switch here.
 */
export function ModelProvidersSection(props: { onError: (cause: unknown) => void; clearError: () => void }) {
  const { providers, checkElsewhere, error } = useProviders();
  const run = (action: () => Promise<unknown>): void => {
    props.clearError();
    action().catch(props.onError);
  };
  const describe = (provider: ProviderInfo): string => {
    if (provider.kind === 'subscription') return 'Your Claude subscription, signed in on this Mac.';
    if (provider.kind === 'test') return 'A scripted stand-in for a model, used for testing.';
    if (!provider.hasKey) return 'No key saved. Add one in Settings to use it.';
    return provider.problem ?? 'Reached with the API key saved in Settings.';
  };

  return (
    <section className="mt-7" aria-label="Model providers">
      <h2 className="section-title">Model providers</h2>
      <ErrorNote error={error} className="mt-2" />
      <ul className="sheet mt-2" data-testid="provider-list">
        {providers.map((provider, index) => {
          const usable = provider.kind !== 'api-key' || provider.hasKey;
          return (
            <li
              key={provider.id}
              className="row flex items-center gap-3"
              data-testid={`provider-${provider.id}`}
            >
              <div className="flex shrink-0 flex-col">
                <button
                  type="button"
                  aria-label={`Try ${provider.label} earlier`}
                  disabled={index === 0}
                  onClick={() => run(() => core.call('providers.move', { id: provider.id, direction: 'up' }))}
                  className="btn-icon"
                >
                  <Icon name="up" className="icon-sm icon-bold" />
                </button>
                <button
                  type="button"
                  aria-label={`Try ${provider.label} later`}
                  disabled={index === providers.length - 1}
                  onClick={() => run(() => core.call('providers.move', { id: provider.id, direction: 'down' }))}
                  className="btn-icon"
                >
                  <Icon name="down" className="icon-sm icon-bold" />
                </button>
              </div>
              <div className="min-w-0 flex-1">
                <p>{provider.label}</p>
                <p className="meta">{describe(provider)}</p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5">
                <TwoWaySwitch
                  label={`${provider.label}: in use`}
                  options={['Off', 'On']}
                  value={provider.enabled}
                  disabled={!usable}
                  onChange={(enabled) => run(() => core.call('providers.update', { id: provider.id, enabled }))}
                />
                <div className="flex items-center gap-2">
                  <span className="meta">Calendar and files</span>
                  <TwoWaySwitch
                    label={`${provider.label}: calendar and file content`}
                    options={['No', 'Yes']}
                    value={provider.privateContent}
                    disabled={!usable}
                    onChange={(privateContent) =>
                      run(() => core.call('providers.update', { id: provider.id, privateContent }))
                    }
                  />
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <label className="mt-4 flex items-start gap-3">
        <input
          type="checkbox"
          className="mt-px"
          checked={checkElsewhere}
          onChange={(event) =>
            run(() => core.call('providers.setCheckElsewhere', { enabled: event.target.checked }))
          }
        />
        <span>
          Have a different provider double-check risky actions
          <span className="meta block">
            When more than one provider is in use, the independent check on a risky action is made by a model from
            a different company than the one proposing it. It is sent your request and a description of the action.
          </span>
        </span>
      </label>
      <p className="meta mt-3">
        Providers are tried from the top; the next one takes over if one cannot answer. Whatever you type goes to
        the provider that answers. A provider set to No is never sent what the assistant reads from your calendar
        or files: such a request is passed to the next provider that is allowed, or declined.
      </p>
    </section>
  );
}

function TwoWaySwitch(props: {
  label: string;
  options: [off: string, on: string];
  value: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={props.label}
      className={`seg ${props.disabled ? 'opacity-40' : ''}`}
    >
      {[false, true].map((value) => {
        const selected = props.value === value;
        return (
          <button
            key={String(value)}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={props.disabled}
            data-off={value ? undefined : ''}
            onClick={() => !selected && props.onChange(value)}
          >
            {props.options[value ? 1 : 0]}
          </button>
        );
      })}
    </div>
  );
}
