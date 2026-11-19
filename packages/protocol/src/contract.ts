import type { z } from 'zod';
import { RpcError, type RpcHandler } from './rpc';

/** One callable method: the shape of what goes in and what comes out. */
export interface MethodDef {
  params: z.ZodType;
  result: z.ZodType;
}

export type Contract = Record<string, MethodDef>;

export type ParamsOf<C extends Contract, M extends keyof C> = z.input<C[M]['params']>;
export type ResultOf<C extends Contract, M extends keyof C> = z.output<C[M]['result']>;

export type Implementation<C extends Contract> = {
  [M in keyof C]: (
    params: z.output<C[M]['params']>,
  ) => Promise<z.input<C[M]['result']>> | z.input<C[M]['result']>;
};

export interface Requester {
  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown>;
}

export interface CallOptions {
  /** How long to wait for the answer. Raise it for calls that wait on a person. */
  timeoutMs?: number;
}

/**
 * Turns an implementation into an RPC handler that rejects unknown methods and
 * validates both the incoming params and the outgoing result.
 */
export function createDispatcher<C extends Contract>(contract: C, impl: Implementation<C>): RpcHandler {
  return async (method, params) => {
    if (!Object.hasOwn(contract, method)) {
      throw new RpcError('unknown_method', `Unknown method "${method}"`);
    }
    const def = contract[method as keyof C] as MethodDef;
    const parsed = def.params.safeParse(params);
    if (!parsed.success) {
      throw new RpcError('invalid_params', `Invalid parameters for "${method}"`);
    }
    const fn = impl[method as keyof C] as (p: unknown) => unknown;
    const result = await fn(parsed.data);
    // A result that does not match the contract is a bug on this side; it must
    // not leak through, so it surfaces as an internal error.
    return def.result.parse(result);
  };
}

export interface Client<C extends Contract> {
  call<M extends keyof C & string>(
    method: M,
    params: ParamsOf<C, M>,
    options?: CallOptions,
  ): Promise<ResultOf<C, M>>;
}

/** Typed caller that validates what it sends and what it receives. */
export function createClient<C extends Contract>(contract: C, requester: Requester): Client<C> {
  return {
    async call(method, params, options) {
      const def = contract[method] as MethodDef;
      const outgoing = def.params.parse(params);
      const raw = await requester.request(method, outgoing, options?.timeoutMs);
      const parsed = def.result.safeParse(raw);
      if (!parsed.success) {
        throw new RpcError('invalid_result', `Unexpected response shape from "${method}"`);
      }
      return parsed.data as ResultOf<typeof contract, typeof method>;
    },
  };
}

export function isMethodOf<C extends Contract>(contract: C, method: string): method is keyof C & string {
  return Object.hasOwn(contract, method);
}
