import { useState } from 'react';
import { errorMessage } from './format';

export interface ActionState {
  /** Why the last action failed, until the next one starts. */
  error: string | null;
  setError(error: string | null): void;
  /** Clears the last error, waits for the action, and says whether it went through. */
  act(action: Promise<unknown>): Promise<boolean>;
}

/**
 * For what you do yourself on a screen (add, change, remove), which goes
 * straight to the core, not through the assistant. One place, so that every
 * screen clears and shows a failure the same way.
 */
export function useAction(): ActionState {
  const [error, setError] = useState<string | null>(null);
  const act = (action: Promise<unknown>): Promise<boolean> => {
    setError(null);
    return action.then(
      () => true,
      (cause: unknown) => {
        setError(errorMessage(cause));
        return false;
      },
    );
  };
  return { error, setError, act };
}
