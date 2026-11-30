/**
 * A failure to be told in plain words to whoever asked: the model, when a tool
 * raised it, or the user, when a screen did. Stores, the file service and the
 * Google code raise it, so it lives beside none of them.
 */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}
