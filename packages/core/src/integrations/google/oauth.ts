import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { GoogleEndpoints } from './endpoints';

/**
 * Google sign-in for a desktop app: the user approves in their own browser,
 * and Google sends the browser back to a listener on this computer.
 *
 * The listener exists only for the duration of one sign-in, accepts
 * connections from this computer only, and acts on a single request: the one
 * carrying the random value this attempt started with. A code that reaches it
 * is useless to anyone else, because exchanging it needs a second secret
 * (the PKCE verifier) that never leaves this process.
 */

export interface OAuthClient {
  clientId: string;
  /** Desktop clients are issued one, though it is not treated as confidential. */
  clientSecret: string | null;
}

export interface TokenSet {
  accessToken: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
  /** Space-separated scopes Google actually granted. */
  scope: string;
  refreshToken: string | null;
}

/** A sign-in or token request that Google, or the user, turned down. */
export class GoogleAuthError extends Error {
  constructor(
    message: string,
    /** Google's error code, such as invalid_grant, when there is one. */
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = 'GoogleAuthError';
  }
}

export type Fetch = typeof fetch;

export interface AuthorizeOptions {
  client: OAuthClient;
  scopes: readonly string[];
  endpoints: GoogleEndpoints;
  /** Shows the sign-in page to the user. */
  openBrowser(url: string): Promise<void>;
  /** Aborted when the user cancels. */
  signal: AbortSignal;
  timeoutMs: number;
  fetch: Fetch;
  now(): number;
}

const REQUEST_TIMEOUT_MS = 20_000;

const base64url = (bytes: Buffer): string => bytes.toString('base64url');

const page = (title: string, body: string): string =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:16px -apple-system,sans-serif;margin:15vh auto;max-width:28em;text-align:center">` +
  `<h1 style="font-size:20px">${title}</h1><p>${body}</p></body>`;

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Runs one sign-in from start to finish and returns the tokens Google issued. */
export async function authorize(options: AuthorizeOptions): Promise<TokenSet> {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  const state = base64url(randomBytes(24));

  const listener = await listen();
  const redirectUri = `http://127.0.0.1:${listener.port}`;
  // Ends the wait for the browser however this attempt turns out.
  const done = new AbortController();
  try {
    const url = new URL(options.endpoints.authorize);
    url.search = new URLSearchParams({
      client_id: options.client.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: options.scopes.join(' '),
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
    }).toString();

    const answer = waitForRedirect(
      listener,
      state,
      AbortSignal.any([options.signal, done.signal]),
      options.timeoutMs,
    );
    // If the browser cannot be opened, stop waiting for an answer that will never come.
    answer.catch(() => {});
    await options.openBrowser(url.toString());
    const code = await answer;

    const tokens = await requestTokens(options, {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    });
    if (tokens.refreshToken === null) {
      throw new GoogleAuthError('Google did not issue a lasting sign-in. Try connecting again.');
    }
    return tokens;
  } finally {
    done.abort();
    listener.close();
  }
}

/** Exchanges the lasting sign-in for a fresh short-lived access token. */
export function refresh(
  options: Pick<AuthorizeOptions, 'client' | 'endpoints' | 'fetch' | 'now'>,
  refreshToken: string,
): Promise<TokenSet> {
  return requestTokens(options, { grant_type: 'refresh_token', refresh_token: refreshToken });
}

/** Tells Google to stop honouring a token. Returns false if Google could not be told. */
export async function revoke(
  options: Pick<AuthorizeOptions, 'endpoints' | 'fetch'>,
  token: string,
): Promise<boolean> {
  try {
    const response = await options.fetch(options.endpoints.revoke, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function requestTokens(
  options: Pick<AuthorizeOptions, 'client' | 'endpoints' | 'fetch' | 'now'>,
  grant: Record<string, string>,
): Promise<TokenSet> {
  const body = new URLSearchParams({ client_id: options.client.clientId, ...grant });
  if (options.client.clientSecret !== null) body.set('client_secret', options.client.clientSecret);

  let response: Response;
  try {
    response = await options.fetch(options.endpoints.token, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      // The client secret and sign-in travel in this request; they go to Google and nowhere else.
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new GoogleAuthError('Could not reach Google to sign in.');
  }
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || data === null) {
    const code = typeof data?.['error'] === 'string' ? data['error'] : null;
    throw new GoogleAuthError(explain(code), code);
  }
  const accessToken = data['access_token'];
  const expiresIn = data['expires_in'];
  if (typeof accessToken !== 'string' || typeof expiresIn !== 'number') {
    throw new GoogleAuthError('Google sent an answer that could not be understood.');
  }
  return {
    accessToken,
    expiresAt: options.now() + expiresIn * 1000,
    scope: typeof data['scope'] === 'string' ? data['scope'] : '',
    refreshToken: typeof data['refresh_token'] === 'string' ? data['refresh_token'] : null,
  };
}

function explain(code: string | null): string {
  switch (code) {
    case 'invalid_client':
      return 'Google did not recognise the client ID or secret. Check both and try again.';
    case 'invalid_grant':
      return 'Google no longer accepts this sign-in. Connect the calendar again.';
    case 'access_denied':
      return 'Access was not granted.';
    default:
      return 'Google refused the sign-in.';
  }
}

interface Listener {
  port: number;
  server: Server;
  close(): void;
}

/** Starts a listener on a free port that only this computer can reach. */
function listen(): Promise<Listener> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        port,
        server,
        close: () => {
          server.close();
          server.closeAllConnections();
        },
      });
    });
  });
}

/** Resolves with the authorisation code from the one request that carries this attempt's state. */
function waitForRedirect(
  listener: Listener,
  state: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(() => reject(new GoogleAuthError('The sign-in was not finished in time.'))), timeoutMs);
    const onAbort = (): void => finish(() => reject(new GoogleAuthError('The sign-in was cancelled.', 'cancelled')));
    const finish = (settle: () => void): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      settle();
    };
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });

    listener.server.on('request', (request, response) => {
      const reply = (status: number, html: string): void => {
        response.writeHead(status, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
          'x-content-type-options': 'nosniff',
        });
        response.end(html);
      };
      // A page on some other site must not be able to reach this listener under another name.
      if (request.headers.host !== `127.0.0.1:${listener.port}` || request.method !== 'GET') {
        return reply(400, page('Not accepted', 'This address only finishes a sign-in started by the assistant.'));
      }
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${listener.port}`);
      if (url.pathname !== '/') return reply(404, page('Not found', ''));

      // Anything without this attempt's state did not come from the sign-in
      // the assistant started. It is turned away and the wait goes on.
      if (!sameText(url.searchParams.get('state') ?? '', state)) {
        return reply(400, page('Not accepted', 'This sign-in was not started by the assistant.'));
      }
      const code = url.searchParams.get('code');
      if (code) {
        reply(200, page('Calendar connected', 'You can close this tab and return to the assistant.'));
        return finish(() => resolve(code));
      }
      reply(200, page('Not connected', 'Access was not granted. You can close this tab.'));
      const error = url.searchParams.get('error');
      finish(() => reject(new GoogleAuthError(explain(error), error)));
    });
  });
}
