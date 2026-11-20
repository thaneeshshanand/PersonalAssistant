import type { ReactNode } from 'react';
import { AppSettings, ClaudeAccountSettings } from '../components/AccountSettings';
import { ProviderSettings } from '../components/ProviderSettings';
import { RoutingSettings } from '../components/RoutingSettings';
import type { CoreState } from '../lib/useCoreStatus';

export function SettingsPage({ core }: { core: CoreState }) {
  return (
    <div className="mx-auto max-w-2xl px-10 py-8">
      <h1 className="text-lg font-semibold">Settings</h1>
      <section className="mt-6" aria-labelledby="system-heading">
        <h2 id="system-heading" className="text-xs font-medium uppercase tracking-wide text-muted">
          System
        </h2>
        <div className="mt-2 rounded-lg border border-line" data-testid="system-card">
          {core.phase === 'starting' && <Row label="Core">Starting…</Row>}
          {core.phase === 'failed' && (
            <Row label="Core">
              <span className="text-bad">Not running: {core.message}</span>
            </Row>
          )}
          {core.phase === 'running' && (
            <>
              <Row label="Core">Running · version {core.status.coreVersion}</Row>
              <Row label="Database">
                {core.status.database.encrypted ? 'Encrypted' : 'Not encrypted'} ·{' '}
                {core.status.database.cipher} · schema version {core.status.database.schemaVersion}
              </Row>
              <Row label="Engine">{core.status.agent.engine}</Row>
              <Row label="App version">{core.status.appVersion}</Row>
              <Row label="Runtime">
                Node {core.status.runtime.node} · {core.status.runtime.platform}
              </Row>
              <Row label="Started">{new Date(core.status.startedAt).toLocaleString()}</Row>
            </>
          )}
        </div>
      </section>
      {core.phase === 'running' && <ClaudeAccountSettings />}
      {core.phase === 'running' && <ProviderSettings />}
      {core.phase === 'running' && <RoutingSettings />}
      <AppSettings />
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-4 border-b border-line px-4 py-2.5 last:border-b-0">
      <div className="w-28 shrink-0 text-muted">{label}</div>
      <div className="selectable min-w-0 flex-1">{children}</div>
    </div>
  );
}
