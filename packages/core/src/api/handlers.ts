import type { api, Implementation } from '@assistant/protocol';
import type { AuditLog } from '../security/audit';

type Method = keyof typeof api;

/**
 * The handlers for some of the public API's requests. `createCore` joins the
 * parts into one implementation, and the type check refuses a join that
 * leaves a request without a handler.
 */
export type Handlers<M extends Method> = Pick<Implementation<typeof api>, M>;

/** Every request under one name, such as all of `todos.*`. A file that answers an area cannot leave one out. */
export type Area<Name extends string> = Handlers<Extract<Method, `${Name}.${string}`>>;

/** Records something the user did themself, as distinct from the agent or the system. */
export function userLog(audit: AuditLog): (kind: string, data: Record<string, unknown>) => void {
  return (kind, data) => audit.append({ kind, actor: 'user', data });
}
