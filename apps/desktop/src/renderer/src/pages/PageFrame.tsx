import type { ReactNode } from 'react';

interface PageFrameProps {
  title: string;
  loading: boolean;
  error: string | null;
  /** Text to show instead of the content when there is nothing to list. */
  empty: string | null;
  actions?: ReactNode;
  children: ReactNode;
}

/** Shared layout for the list screens: heading, then loading, error, empty or content. */
export function PageFrame({ title, loading, error, empty, actions, children }: PageFrameProps) {
  return (
    <div className="mx-auto max-w-2xl px-10 py-8">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-lg font-semibold">{title}</h1>
        {actions}
      </div>
      <div className="mt-6">
        {error ? (
          <p className="text-bad" role="alert">
            {error}
          </p>
        ) : loading ? (
          <p className="text-muted">Loading…</p>
        ) : empty ? (
          <p className="text-muted">{empty}</p>
        ) : (
          children
        )}
      </div>
    </div>
  );
}
