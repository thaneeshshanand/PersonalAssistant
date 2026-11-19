import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createClient,
  createDispatcher,
  createTransportPair,
  RpcError,
  RpcPeer,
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
