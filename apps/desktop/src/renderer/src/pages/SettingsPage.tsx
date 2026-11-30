import type { ReactNode } from 'react';
import { AppSettings } from '../components/AppSettings';
import { ClaudeAccountSettings } from '../components/ClaudeAccountSettings';
import { CalendarSettings } from '../components/CalendarSettings';
import { ProviderSettings } from '../components/ProviderSettings';
import { RoutingSettings } from '../components/RoutingSettings';
import type { CoreState } from '../lib/useCoreStatus';

export function SettingsPage({ core }: { core: CoreState }) {
  return (
    <div className="page">
      <h1 className="page-title">Settings</h1>
      <section className="mt-7" aria-labelledby="system-heading">
        <h2 id="system-heading" className="section-title">
          System
        </h2>
        <div className="sheet mt-2 py-0.5" data-testid="system-card">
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
      {core.phase === 'running' && <CalendarSettings />}
      <AppSettings />
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="row flex items-baseline gap-4">
      <div className="w-32 shrink-0 text-muted">{label}</div>
      <div className="selectable min-w-0 flex-1">{children}</div>
    </div>
  );
}
