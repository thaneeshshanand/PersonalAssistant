/** Why something just failed, in the colour for bad news and announced to a screen reader. Shows nothing when there is no error. */
export function ErrorNote({ error, className }: { error: string | null | undefined; className?: string }) {
  if (!error) return null;
  return (
    <p className={className ? `${className} text-bad` : 'text-bad'} role="alert">
      {error}
    </p>
  );
}
