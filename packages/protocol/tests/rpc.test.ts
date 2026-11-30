import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  api,
  ApprovalRequest,
  createClient,
  createDispatcher,
  createTransportPair,
  events,
  hostApi,
  isMethodOf,
  MODEL_VOICES,
  RpcError,
  RpcPeer,
  SPEAK_DONE_LIMIT,
  SPEAK_SENTENCE_LIMIT,
  SPEAK_SENTENCES_LIMIT,
  SpeakPageState,
  SpeechSettings,
  voiceApi,
  type Contract,
} from '../src';

const NoParams = z.object({}).strict();

const contract = {
  'math.add': { params: z.object({ a: z.number(), b: z.number() }).strict(), result: z.number() },
  'fail.safe': { params: NoParams, result: z.null() },
  'fail.internal': { params: NoParams, result: z.null() },
  'fail.shape': { params: NoParams, result: z.number() },
  'never.returns': { params: NoParams, result: z.null() },
} satisfies Contract;

function connect(timeoutMs?: number) {
  const [clientSide, serverSide] = createTransportPair();
  const internalErrors: unknown[] = [];
  const server = new RpcPeer(
    serverSide,
    createDispatcher(contract, {
      'math.add': ({ a, b }) => a + b,
      'fail.safe': () => {
        throw new RpcError('denied', 'Not allowed');
      },
      'fail.internal': () => {
        throw new Error('could not read /Users/someone/.ssh/id_rsa');
      },
      'fail.shape': () => 'not a number' as unknown as number,
      'never.returns': () => new Promise<null>(() => {}),
    }),
    { onInternalError: (error) => internalErrors.push(error) },
  );
  const peer = new RpcPeer(
    clientSide,
    async () => {
      throw new RpcError('unknown_method', 'This side serves nothing');
    },
    { timeoutMs },
  );
  return { client: createClient(contract, peer), peer, server, clientSide, internalErrors };
}

describe('RpcPeer', () => {
  it('returns the result of a valid call', async () => {
    const { client } = connect();
    await expect(client.call('math.add', { a: 2, b: 3 })).resolves.toBe(5);
  });

  it('rejects methods that are not in the contract', async () => {
    const { peer } = connect();
    await expect(peer.request('secrets.get', { name: 'db.key' })).rejects.toMatchObject({
      code: 'unknown_method',
    });
  });

  it('rejects inherited property names as methods', async () => {
    const { peer } = connect();
    await expect(peer.request('constructor', {})).rejects.toMatchObject({ code: 'unknown_method' });
    await expect(peer.request('__proto__', {})).rejects.toMatchObject({ code: 'unknown_method' });
  });

  it('rejects parameters of the wrong type', async () => {
    const { peer } = connect();
    await expect(peer.request('math.add', { a: 1, b: '2' })).rejects.toMatchObject({
      code: 'invalid_params',
    });
  });

  it('rejects unexpected extra parameters', async () => {
    const { peer } = connect();
    await expect(peer.request('math.add', { a: 1, b: 2, c: 3 })).rejects.toMatchObject({
      code: 'invalid_params',
    });
  });

  it('passes deliberate errors through with their code', async () => {
    const { client } = connect();
    await expect(client.call('fail.safe', {})).rejects.toMatchObject({
      code: 'denied',
      message: 'Not allowed',
    });
  });

  it('never sends internal error details over the wire', async () => {
    const { client, internalErrors } = connect();
    const error = await client.call('fail.internal', {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RpcError);
    expect((error as RpcError).code).toBe('internal');
    expect((error as RpcError).message).toBe('Internal error');
    expect((error as RpcError).message).not.toContain('.ssh');
    expect(internalErrors).toHaveLength(1);
  });

  it('treats a result that breaks the contract as an internal error', async () => {
    const { peer } = connect();
    await expect(peer.request('fail.shape', {})).rejects.toMatchObject({ code: 'internal' });
  });

  it('times out when no response arrives', async () => {
    const { peer } = connect(25);
    await expect(peer.request('never.returns', {})).rejects.toMatchObject({ code: 'timeout' });
  });

  it('drops malformed messages and keeps serving', async () => {
    const { client, clientSide, internalErrors } = connect();
    clientSide.send({ kind: 'req', method: 'math.add' });
    clientSide.send('not even an object');
    clientSide.send({ kind: 'req', id: -1, method: 'math.add', params: {} });
    await expect(client.call('math.add', { a: 1, b: 1 })).resolves.toBe(2);
    expect(internalErrors).toHaveLength(3);
  });

  it('delivers events to listeners', async () => {
    const { peer, server } = connect();
    const received: Array<[string, unknown]> = [];
    peer.onEvent((topic, payload) => received.push([topic, payload]));
    server.emit('core.ready', { ok: true });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(received).toEqual([['core.ready', { ok: true }]]);
  });

  it('rejects pending requests when closed', async () => {
    const { peer } = connect();
    const pending = peer.request('never.returns', {});
    peer.close();
    await expect(pending).rejects.toMatchObject({ code: 'closed' });
    await expect(peer.request('math.add', { a: 1, b: 1 })).rejects.toMatchObject({ code: 'closed' });
  });
});

describe('the natural voice on the wire', () => {
  const say = hostApi['host.speak.say'].params;
  const state = events['host.speak.state'];

  it('takes a bounded list of bounded sentences and a speed, and nothing else', () => {
    expect(say.safeParse({ sentences: ['Hello there.'], rate: 1 }).success).toBe(true);
    expect(say.safeParse({ sentences: Array.from({ length: SPEAK_SENTENCES_LIMIT }, () => 'Hi.'), rate: 1.5 }).success).toBe(true);
    for (const wrong of [
      {},
      { sentences: [], rate: 1 },
      { sentences: [''], rate: 1 },
      { sentences: ['x'.repeat(SPEAK_SENTENCE_LIMIT + 1)], rate: 1 },
      { sentences: Array.from({ length: SPEAK_SENTENCES_LIMIT + 1 }, () => 'Hi.'), rate: 1 },
      { sentences: ['Hi.'], rate: 0.1 },
      { sentences: ['Hi.'], rate: 1, voice: 'af_heart' },
      { sentences: ['Hi.'], rate: 1, extra: true },
    ]) {
      expect(say.safeParse(wrong).success, JSON.stringify(wrong).slice(0, 60)).toBe(false);
    }
    expect(hostApi['host.speak.stop'].params.safeParse({ now: true }).success).toBe(false);
  });

  it('lets a page ask to listen in one way only, never for stop words while a reply is read', () => {
    const start = hostApi['host.listen.start'].params;
    expect(start.safeParse({}).success).toBe(true);
    for (const wrong of [{ interrupt: true }, { interrupt: false }, { wake: { phrase: 'Hey Assistant' } }, { language: 'en' }]) {
      expect(start.safeParse(wrong).success, JSON.stringify(wrong)).toBe(false);
    }
  });

  it('says only whether it is speaking, whether the model failed and how many sentences are done, never text', () => {
    expect(state.safeParse({ speaking: true, problem: null, done: 0 }).success).toBe(true);
    expect(state.safeParse({ speaking: true, problem: null, done: 4 }).success).toBe(true);
    expect(state.safeParse({ speaking: false, problem: 'model', done: 0 }).success).toBe(true);
    expect(state.safeParse({ speaking: false, problem: null, done: 0, text: 'Hello' }).success).toBe(false);
    expect(state.safeParse({ speaking: 'yes', problem: null, done: 0 }).success).toBe(false);
    expect(state.safeParse({ speaking: false, problem: 'microphone', done: 0 }).success).toBe(false);
    // The count is a whole number and nothing else: no sentence, and no place to hide one.
    for (const done of ['Hello', -1, 1.5, SPEAK_DONE_LIMIT + 1, ['Hello'], null, undefined]) {
      expect(state.safeParse({ speaking: true, problem: null, done }).success, String(done)).toBe(false);
    }
    expect(SpeakPageState.safeParse({ seq: 3, speaking: false, problem: null, done: 2 }).success).toBe(true);
    expect(SpeakPageState.safeParse({ seq: -1, speaking: false, problem: null, done: 0 }).success).toBe(false);
    expect(SpeakPageState.safeParse({ seq: 3, speaking: false, problem: null, done: 0, sound: [] }).success).toBe(false);
  });

  it('gives the chat nothing with a stop or a resume heard by voice, and takes only a turn to settle', () => {
    for (const topic of ['host.voice.interrupted', 'host.voice.resumed'] as const) {
      expect(events[topic].safeParse({}).success).toBe(true);
      expect(events[topic].safeParse({ text: 'continue' }).success).toBe(false);
    }
    const settle = api['chat.settle'].params;
    expect(settle.safeParse({ turnId: 'a-turn' }).success).toBe(true);
    expect(settle.safeParse({ turnId: 'a-turn', undo: true }).success).toBe(false);
    expect(settle.safeParse({}).success).toBe(false);
  });

  it('offers only the voices that came with the app, and the Mac voices first', () => {
    expect(Object.keys(MODEL_VOICES)).toEqual(['af_heart', 'af_bella', 'am_michael', 'am_fenrir', 'bf_emma', 'bm_george']);
    expect(SpeechSettings.shape.modelVoice.safeParse('../voice-model.json').success).toBe(false);
    expect(SpeechSettings.shape.speaker.options).toEqual(['mac', 'model']);
  });
});

describe('spoken confirmation on the wire (D-109)', () => {
  const resolveSpoken = voiceApi['approvals.resolveSpoken'].params;

  it('takes a request and a yes or no, and nothing else', () => {
    expect(resolveSpoken.safeParse({ id: 'request', decision: 'approve' }).success).toBe(true);
    expect(resolveSpoken.safeParse({ id: 'request', decision: 'deny' }).success).toBe(true);
    // No standing approval by voice, and no extra fields.
    expect(resolveSpoken.safeParse({ id: 'request', decision: 'always' }).success).toBe(false);
    expect(resolveSpoken.safeParse({ id: 'request', decision: 'approve', spoken: true }).success).toBe(false);
    expect(resolveSpoken.safeParse({ id: '', decision: 'approve' }).success).toBe(false);
  });

  it('is not part of the API a window may call', () => {
    expect(isMethodOf(api, 'approvals.resolveSpoken')).toBe(false);
    expect(isMethodOf(hostApi, 'approvals.resolveSpoken')).toBe(false);
    for (const method of Object.keys(voiceApi)) expect(isMethodOf(api, method)).toBe(false);
  });

  it('marks a message as spoken only as a yes or no, and requires every request to say whether it may be answered aloud', () => {
    const send = api['chat.send'].params;
    expect(send.safeParse({ text: 'add milk', spoken: true }).success).toBe(true);
    expect(send.safeParse({ text: 'add milk' }).success).toBe(true);
    expect(send.safeParse({ text: 'add milk', spoken: 'yes' }).success).toBe(false);
    const request = {
      id: 'r',
      conversationId: null,
      turnId: null,
      tool: 'todo_add',
      title: 'Add todo "milk"',
      fields: [],
      risk: 1,
      reasons: [],
      alwaysAllowLabel: null,
      secondOpinion: null,
      createdAt: '2026-11-24T00:00:00.000Z',
      expiresAt: '2026-11-24T00:00:20.000Z',
    };
    expect(ApprovalRequest.safeParse(request).success).toBe(false);
    // Both kinds of spoken answer must be said, each as a yes or no (D-137).
    expect(ApprovalRequest.safeParse({ ...request, spokenAnswer: true }).success).toBe(false);
    expect(ApprovalRequest.safeParse({ ...request, spokenApproval: true }).success).toBe(false);
    expect(ApprovalRequest.safeParse({ ...request, spokenAnswer: true, spokenApproval: 'yes' }).success).toBe(false);
    expect(ApprovalRequest.safeParse({ ...request, spokenAnswer: true, spokenApproval: false }).success).toBe(true);
  });

  it('takes the approve-by-voice switch only as on or off, and only from the main process', () => {
    const approval = voiceApi['voice.approval'].params;
    expect(approval.safeParse({ on: true }).success).toBe(true);
    expect(approval.safeParse({ on: false }).success).toBe(true);
    expect(approval.safeParse({ on: 'yes' }).success).toBe(false);
    expect(approval.safeParse({ on: true, always: true }).success).toBe(false);
    expect(approval.safeParse({}).success).toBe(false);
    expect(isMethodOf(api, 'voice.approval')).toBe(false);
    expect(isMethodOf(hostApi, 'voice.approval')).toBe(false);
  });
});
