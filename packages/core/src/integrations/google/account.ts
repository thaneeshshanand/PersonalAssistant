import type { CalendarAccess, GoogleStatus } from '@assistant/protocol';
import { ToolError } from '../../gateway/tool';
import type { BrowserOpener, SecretStore } from '../../ports';
import { SCOPES, type GoogleEndpoints } from './endpoints';
import { authorize, GoogleAuthError, refresh, revoke, type Fetch, type OAuthClient, type TokenSet } from './oauth';

const CLIENT_NAME = 'google.client';
const SIGN_IN_NAME = 'google.sign-in';
const CONNECT_TIMEOUT_MS = 5 * 60_000;
/** An access token this close to expiring is replaced before use. */
const EXPIRY_MARGIN_MS = 60_000;

const NOT_CONNECTED = 'Google Calendar is not connected. The user can connect it on the Calendar screen.';

interface StoredSignIn {
  refreshToken: string;
  access: CalendarAccess;
  account: string | null;
}

export interface GoogleAccountDeps {
  secrets: SecretStore;
  endpoints: GoogleEndpoints;
  browser: BrowserOpener;
  fetch: Fetch;
  now(): number;
  /** Called whenever the connection changes, so clients can refresh. */
  changed(): void;
  connectTimeoutMs?: number;
}

/**
 * The connection to one Google account. It holds the OAuth client, the
 * lasting sign-in and the current access token, and hands out access tokens
 * to the calendar client and to nothing else. No tool receives this object's
 * secrets, and none of them ever appears in a tool result or the activity log.
 */
export class GoogleAccount {
  readonly #deps: GoogleAccountDeps;
  #client: OAuthClient | null = null;
  #signIn: StoredSignIn | null = null;
  #token: TokenSet | null = null;
  #refreshing: Promise<string> | null = null;
  #connecting: AbortController | null = null;
  #problem: string | null = null;

  constructor(deps: GoogleAccountDeps) {
    this.#deps = deps;
  }

  /** Reads what was stored by an earlier run. Call once at startup. */
  async load(): Promise<void> {
    this.#client = parse<OAuthClient>(await this.#deps.secrets.get(CLIENT_NAME), (value) =>
      typeof value['clientId'] === 'string'
        ? { clientId: value['clientId'], clientSecret: typeof value['clientSecret'] === 'string' ? value['clientSecret'] : null }
        : null,
    );
    this.#signIn = parse<StoredSignIn>(await this.#deps.secrets.get(SIGN_IN_NAME), (value) =>
      typeof value['refreshToken'] === 'string' && (value['access'] === 'read' || value['access'] === 'read-write')
        ? {
            refreshToken: value['refreshToken'],
            access: value['access'],
            account: typeof value['account'] === 'string' ? value['account'] : null,
          }
        : null,
    );
  }

  status(): GoogleStatus {
    return {
      hasClient: this.#client !== null,
      connected: this.#signIn !== null,
      account: this.#signIn?.account ?? null,
      access: this.#signIn?.access ?? null,
      connecting: this.#connecting !== null,
      problem: this.#problem,
    };
  }

  connected(): boolean {
    return this.#signIn !== null;
  }

  /** True when the sign-in allows changing events, not just reading them. */
  canWrite(): boolean {
    return this.#signIn?.access === 'read-write';
  }

  /**
   * Signs in through the user's browser. Resolves once Google has issued a
   * sign-in with the access asked for; rejects with a GoogleAuthError otherwise.
   */
  async connect(input: { clientId?: string | undefined; clientSecret?: string | undefined; access: CalendarAccess }): Promise<void> {
    if (this.#connecting !== null) throw new GoogleAuthError('A sign-in is already under way. Finish it in your browser, or cancel it.');

    let client = this.#client;
    if (input.clientId !== undefined) {
      // Re-entering the same client ID without its secret keeps the secret already stored.
      const sameClient = client !== null && client.clientId === input.clientId;
      client = {
        clientId: input.clientId,
        clientSecret: input.clientSecret ?? (sameClient ? client!.clientSecret : null),
      };
    }
    if (client === null) throw new GoogleAuthError('Enter the client ID from the Google Cloud console first.');

    const controller = new AbortController();
    this.#connecting = controller;
    this.#deps.changed();
    try {
      const wanted = SCOPES[input.access];
      const tokens = await authorize({
        client,
        scopes: wanted,
        endpoints: this.#deps.endpoints,
        openBrowser: (url) => this.#deps.browser.open(url),
        signal: controller.signal,
        timeoutMs: this.#deps.connectTimeoutMs ?? CONNECT_TIMEOUT_MS,
        fetch: this.#deps.fetch,
        now: this.#deps.now,
      });
      // Google lets the user untick individual permissions on its consent page.
      const granted = new Set(tokens.scope.split(' '));
      if (!wanted.every((scope) => granted.has(scope))) {
        await revoke(this.#deps, tokens.refreshToken ?? tokens.accessToken);
        throw new GoogleAuthError(
          'Google did not grant the calendar access that was asked for. Connect again and leave its boxes ticked.',
        );
      }

      // A sign-in made under a different client is withdrawn, so that nothing
      // stays live under the old one. (Under the same client it must be left
      // alone: withdrawing it would take the new sign-in with it.)
      const previous = this.#signIn;
      if (previous !== null && this.#client !== null && this.#client.clientId !== client.clientId) {
        await revoke(this.#deps, previous.refreshToken);
      }
      this.#client = client;
      this.#signIn = { refreshToken: tokens.refreshToken!, access: input.access, account: null };
      this.#token = tokens;
      this.#problem = null;
      await this.#deps.secrets.set(CLIENT_NAME, JSON.stringify(client));
      await this.#saveSignIn();
    } finally {
      this.#connecting = null;
      this.#deps.changed();
    }
  }

  cancelConnect(): void {
    this.#connecting?.abort();
  }

  /** Records which account was connected, once the calendar has been asked. */
  async rememberAccount(account: string | null): Promise<void> {
    if (this.#signIn === null || this.#signIn.account === account) return;
    this.#signIn = { ...this.#signIn, account };
    await this.#saveSignIn();
    this.#deps.changed();
  }

  /**
   * Withdraws access at Google and erases the sign-in here. Returns false if
   * Google could not be told; the sign-in is erased locally either way.
   */
  async disconnect(forgetClient: boolean): Promise<boolean> {
    this.cancelConnect();
    const signIn = this.#signIn;
    this.#signIn = null;
    this.#token = null;
    this.#problem = null;
    await this.#deps.secrets.delete(SIGN_IN_NAME);
    if (forgetClient) {
      this.#client = null;
      await this.#deps.secrets.delete(CLIENT_NAME);
    }
    const withdrawn = signIn === null ? true : await revoke(this.#deps, signIn.refreshToken);
    if (!withdrawn) {
      this.#problem =
        'The sign-in was erased here, but Google could not be reached to withdraw access. ' +
        'You can remove it at myaccount.google.com/connections.';
    }
    this.#deps.changed();
    return withdrawn;
  }

  /** A token for one request to the Calendar API. `fresh` asks Google for a new one. */
  async accessToken(fresh = false): Promise<string> {
    const signIn = this.#signIn;
    if (signIn === null) throw new ToolError(NOT_CONNECTED);
    if (!fresh && this.#token !== null && this.#token.expiresAt - EXPIRY_MARGIN_MS > this.#deps.now()) {
      return this.#token.accessToken;
    }
    // Several requests at once share one refresh.
    this.#refreshing ??= this.#refresh(signIn).finally(() => {
      this.#refreshing = null;
    });
    return this.#refreshing;
  }

  async #refresh(signIn: StoredSignIn): Promise<string> {
    const client = this.#client;
    if (client === null) throw new ToolError(NOT_CONNECTED);
    try {
      const tokens = await refresh({ client, endpoints: this.#deps.endpoints, fetch: this.#deps.fetch, now: this.#deps.now }, signIn.refreshToken);
      this.#token = tokens;
      return tokens.accessToken;
    } catch (error) {
      if (error instanceof GoogleAuthError && (error.code === 'invalid_grant' || error.code === 'invalid_client')) {
        // The sign-in is dead: revoked at Google, expired, or its client deleted.
        this.#signIn = null;
        this.#token = null;
        this.#problem = error.message;
        await this.#deps.secrets.delete(SIGN_IN_NAME);
        this.#deps.changed();
      }
      throw new ToolError(error instanceof GoogleAuthError ? error.message : 'Could not reach Google to sign in.');
    }
  }

  async #saveSignIn(): Promise<void> {
    if (this.#signIn !== null) await this.#deps.secrets.set(SIGN_IN_NAME, JSON.stringify(this.#signIn));
  }
}

/** Reads a stored JSON value, treating anything malformed as absent. */
function parse<T>(raw: string | null, read: (value: Record<string, unknown>) => T | null): T | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value !== null && typeof value === 'object' ? read(value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
