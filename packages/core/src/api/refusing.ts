import { RpcError } from '@assistant/protocol';
import { ProviderRefused } from '../agent/providers';
import { ProviderProblem } from '../engines/vendors';
import { ToolError } from '../errors';
import { GoogleAuthError } from '../integrations/google/oauth';
import { FolderRefused } from '../stores/folders';

type ErrorKind = abstract new (...args: never[]) => Error;

/** A failure of one of these kinds is the user's to hear about; anything else stays an internal error. */
function asRefusal(error: unknown, kinds: readonly ErrorKind[]): unknown {
  return kinds.some((kind) => error instanceof kind) ? new RpcError('refused', (error as Error).message) : error;
}

/** Runs something the user did directly, turning the named kinds of failure into an error the client can show. */
function refusing(...kinds: ErrorKind[]) {
  return <T>(action: () => T): T => {
    try {
      return action();
    } catch (error) {
      throw asRefusal(error, kinds);
    }
  };
}

/** The same for something that has to wait, such as asking Google or a provider. */
function refusingAsync(...kinds: ErrorKind[]) {
  return async <T>(action: () => T | Promise<T>): Promise<T> => {
    try {
      return await action();
    } catch (error) {
      throw asRefusal(error, kinds);
    }
  };
}

/** A change to the user's own lists and notes. */
export const direct = refusing(ToolError);
/** The same for something that has to ask Google first. */
export const directAsync = refusingAsync(ToolError, GoogleAuthError);
/** A change to the model providers. */
export const providing = refusingAsync(ProviderRefused, ProviderProblem);
/** A folder action. */
export const sharing = refusing(FolderRefused);
