/**
 * What the rest of the window needs to know about the note that is open for
 * writing, if any: whether there is one, to take dictation, and whether it
 * holds words not yet saved, which nothing but you may throw away.
 */
let open = 0;
let unsaved = false;

export const noteEditor = {
  /** A note was opened for writing. Returns what to call when it closes. */
  opened(): () => void {
    open += 1;
    return () => {
      open -= 1;
      unsaved = false;
    };
  },
  isOpen: (): boolean => open > 0,
  setUnsaved(value: boolean): void {
    unsaved = value;
  },
  hasUnsaved: (): boolean => unsaved,
};
