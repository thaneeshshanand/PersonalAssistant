/**
 * Whether what was heard asks for a reply that was stopped by voice to be
 * read on (D-125). Used by the voice session in the main process, and by the
 * chat for hands-free.
 *
 * The words are a fixed list and must be all that was said, like the words
 * that answer a confirmation. A match only reads the rest of a reply that is
 * already written: it is no request, reaches no model and answers nothing.
 * English only; in another language a stopped reply is read on with a click.
 */

/** Left out on purpose: "go ahead", "okay" and "yes", which sound like approval. */
export const RESUME_WORDS: readonly string[] = [
  'continue',
  'please continue',
  'continue please',
  'go on',
  'carry on',
  'resume',
  'keep going',
];

const RESUME = new Set(RESUME_WORDS);

/** Lower case, letters and single spaces only: "Go on." is "go on". */
function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isResume(text: string): boolean {
  return RESUME.has(plain(text));
}
