import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  api,
  voiceApi,
  createClient,
  createTransportPair,
  RpcPeer,
  type ApprovalRequest,
  type ChatEvent,
  type ChatMessage,
  type Client,
} from '@assistant/protocol';
import {
  createCore,
  FakeEngine,
  MemorySecretStore,
  type Clock,
  type CoreOptions,
  type FakeScript,
  type Notice,
} from '../src';
import { openDatabase, type SqliteDatabase } from '../src/db/client';
import { createDb, type Db } from '../src/db/drizzle';
import { migrate } from '../src/db/migrate';
import { migrations } from '../src/db/migrations.generated';

/** A clock that only moves when told to. */
export function fixedClock(start = '2026-03-10T12:00:00Z'): Clock & { advance(ms: number): void } {
  let now = new Date(start).getTime();
  return {
    now: () => new Date(now),
    advance: (ms) => {
      now += ms;
    },
  };
}

export interface TestDb {
  db: Db;
  sqlite: SqliteDatabase;
  cleanup(): void;
}

/** A migrated, encrypted database in a temporary directory. */
export function createTestDb(clock: Clock = fixedClock()): TestDb {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-test-'));
  const sqlite = openDatabase({ path: join(dir, 'test.db'), keyHex: randomBytes(32).toString('hex') });
  // A throwaway database need not survive a power cut. Without this, every
  // commit waits for the disk, and a test that makes hundreds of them can run
  // out of time when the disk is busy.
  sqlite.pragma('synchronous = OFF');
  migrate(sqlite, migrations, () => clock.now());
  return {
    db: createDb(sqlite),
    sqlite,
    cleanup: () => {
      sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

type Emitted = [topic: string, payload: unknown];

export interface Harness {
  client: Client<typeof api>;
  /** What the app's main process may also call: the voice session's requests (D-109). */
  voice: Client<typeof voiceApi>;
  /** Raw peer, for calling methods the typed client would refuse to send. */
  peer: RpcPeer;
  events: Emitted[];
  /** Every notification the core asked the host to show. */
  notices: Notice[];
  /** Runs the scheduler once and waits for any task it started. */
  tick(): Promise<void>;
  /** Sends a message and resolves with the assistant's reply once the turn ends. */
  runTurn(text: string): Promise<ChatMessage>;
  waitFor(predicate: (event: Emitted) => boolean, timeoutMs?: number): Promise<Emitted>;
  /** Answers every approval request the same way, as the user would by clicking. */
  answerApprovals(decision: 'approve' | 'always' | 'deny'): ApprovalRequest[];
  /**
   * Answers aloud, as the voice session would: requests marked for a spoken
   * answer, either way (D-109, D-137), get `spoken`; every other one is
   * clicked with `others`.
   */
  answerAloud(spoken: 'approve' | 'deny', others: 'approve' | 'deny'): ApprovalRequest[];
  stop(): void;
}

/** A complete core driven by a scripted engine, reached through the public API only. */
export async function startHarness(
  script: FakeScript,
  options: { approvalTimeoutMs?: number; core?: Partial<CoreOptions> } = {},
): Promise<Harness> {
  const dataDir = mkdtempSync(join(tmpdir(), 'assistant-harness-'));
  const events: Emitted[] = [];
  const notices: Notice[] = [];
  const listeners = new Set<(event: Emitted) => void>();

  const core = await createCore({
    dataDir,
    appVersion: 'test',
    secrets: new MemorySecretStore(),
    engine: new FakeEngine(script),
    // Tests drive the clockwork by hand, so nothing happens behind their back.
    schedulerIntervalMs: null,
    notifier: {
      show: async (notice) => {
        notices.push(notice);
      },
    },
    emit: (topic, payload) => {
      const event: Emitted = [topic, payload];
      events.push(event);
      for (const listener of [...listeners]) listener(event);
    },
    ...(options.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: options.approvalTimeoutMs }),
    ...options.core,
  });

  const [clientSide, coreSide] = createTransportPair();
  new RpcPeer(coreSide, core.handleRequest);
  const peer = new RpcPeer(clientSide, async () => null);
  const client = createClient(api, peer);
  const voice = createClient(voiceApi, peer);

  const waitFor: Harness['waitFor'] = (predicate, timeoutMs = 3000) =>
    new Promise((resolve, reject) => {
      const existing = events.find(predicate);
      if (existing) return resolve(existing);
      const timer = setTimeout(() => {
        listeners.delete(listener);
        reject(new Error('Timed out waiting for an event'));
      }, timeoutMs);
      const listener = (event: Emitted): void => {
        if (!predicate(event)) return;
        clearTimeout(timer);
        listeners.delete(listener);
        resolve(event);
      };
      listeners.add(listener);
    });

  return {
    client,
    voice,
    peer,
    events,
    notices,
    tick: () => core.tick(),
    waitFor,
    async runTurn(text) {
      const { turnId } = await client.call('chat.send', { text });
      const [, payload] = await waitFor(([topic, data]) => {
        const event = data as ChatEvent;
        return topic === 'chat.event' && event.type === 'turn_finished' && event.turnId === turnId;
      });
      return (payload as Extract<ChatEvent, { type: 'turn_finished' }>).message;
    },
    answerAloud(spoken, others) {
      const seen: ApprovalRequest[] = [];
      listeners.add(([topic, payload]) => {
        if (topic !== 'approval.requested') return;
        const request = payload as ApprovalRequest;
        seen.push(request);
        if (request.spokenAnswer || request.spokenApproval) {
          void voice.call('approvals.resolveSpoken', { id: request.id, decision: spoken });
        }
        else void client.call('approvals.resolve', { id: request.id, decision: others });
      });
      return seen;
    },
    answerApprovals(decision: 'approve' | 'always' | 'deny') {
      const seen: ApprovalRequest[] = [];
      listeners.add(([topic, payload]) => {
        if (topic !== 'approval.requested') return;
        const request = payload as ApprovalRequest;
        seen.push(request);
        void client.call('approvals.resolve', { id: request.id, decision });
      });
      return seen;
    },
    stop() {
      core.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
