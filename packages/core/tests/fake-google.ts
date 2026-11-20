import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A stand-in for Google's sign-in and Calendar services, strict about the
 * things the real ones are strict about: PKCE, the client secret, bearer
 * tokens, granted scopes and version markers on changes.
 */

export interface FakeEvent {
  id: string;
  etag: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
  organizer?: { email?: string; self?: boolean };
  attendees?: Array<{ email: string; self?: boolean }>;
  recurrence?: string[];
  recurringEventId?: string;
  eventType?: string;
  birthdayProperties?: { type: string };
}

export interface FakeCalendar {
  id: string;
  summary: string;
  primary?: boolean;
  accessRole: 'owner' | 'writer' | 'reader';
  selected?: boolean;
}

interface Recorded {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown> | null;
}

export const CLIENT_ID = 'test-client.apps.googleusercontent.com';
/** A second client, as if created in another Google Cloud project. */
export const OTHER_CLIENT_ID = 'other-client.apps.googleusercontent.com';
export const CLIENT_SECRET = 'test-client-secret';
export const ACCOUNT = 'me@example.com';

const READ_EVENTS = 'https://www.googleapis.com/auth/calendar.events.readonly';
const WRITE_EVENTS = 'https://www.googleapis.com/auth/calendar.events';

export interface FakeGoogle {
  url: string;
  calendars: FakeCalendar[];
  /** Adds an event to a calendar (the account's own unless told otherwise). */
  add(event: Partial<FakeEvent> & { summary: string; start: FakeEvent['start']; end: FakeEvent['end'] }, calendarId?: string): FakeEvent;
  events(calendarId?: string): FakeEvent[];
  /** Every request made to the Calendar API, oldest first. */
  requests: Recorded[];
  tokenRequests: Array<Record<string, string>>;
  revoked: string[];
  /**
   * Plays the user finishing sign-in in their browser: sends the browser back
   * to the app's listener. Options bend it the way an attacker or a cautious user might.
   */
  approve(
    signInUrl: string,
    options?: { deny?: boolean; grant?: string[]; state?: string; host?: string },
  ): Promise<{ status: number; body: string }>;
  /** Makes every access token issued so far stop working, as an early expiry would. */
  expireAccessTokens(): void;
  /** Makes Google forget the sign-in, as when the user removes the app's access. */
  forgetSignIns(): void;
  /** Sends every Calendar request to another address instead of answering it. */
  redirectCalendarTo: string | null;
  close(): Promise<void>;
}

export async function startFakeGoogle(): Promise<FakeGoogle> {
  let counter = 0;
  const next = (prefix: string): string => `${prefix}-${++counter}`;
  const codes = new Map<string, { challenge: string; redirectUri: string; scope: string; clientId: string }>();
  // Each token remembers its scope and the client it was issued to.
  const refreshTokens = new Map<string, { scope: string; clientId: string }>();
  const accessTokens = new Map<string, { scope: string; clientId: string }>();
  const events = new Map<string, FakeEvent[]>();

  const fake: FakeGoogle = {
    url: '',
    calendars: [{ id: ACCOUNT, summary: 'Me', primary: true, accessRole: 'owner', selected: true }],
    requests: [],
    tokenRequests: [],
    revoked: [],
    redirectCalendarTo: null,
    add(event, calendarId = ACCOUNT) {
      const full: FakeEvent = { id: next('ev'), etag: `"${next('etag')}"`, organizer: { email: ACCOUNT, self: true }, ...event };
      events.set(calendarId, [...(events.get(calendarId) ?? []), full]);
      return full;
    },
    events: (calendarId = ACCOUNT) => events.get(calendarId) ?? [],
    async approve(signInUrl, options = {}) {
      const url = new URL(signInUrl);
      const redirect = new URL(url.searchParams.get('redirect_uri')!);
      const back = new URL(redirect.toString());
      if (options.host) back.host = options.host;
      back.searchParams.set('state', options.state ?? url.searchParams.get('state')!);
      if (options.deny) {
        back.searchParams.set('error', 'access_denied');
      } else {
        const code = next('code');
        codes.set(code, {
          challenge: url.searchParams.get('code_challenge')!,
          redirectUri: redirect.toString().replace(/\/$/, ''),
          scope: (options.grant ?? url.searchParams.get('scope')!.split(' ')).join(' '),
          clientId: url.searchParams.get('client_id')!,
        });
        back.searchParams.set('code', code);
      }
      const response = await fetch(back);
      return { status: response.status, body: await response.text() };
    },
    expireAccessTokens: () => accessTokens.clear(),
    forgetSignIns: () => {
      refreshTokens.clear();
      accessTokens.clear();
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };

  const json = (response: ServerResponse, status: number, body: unknown): void => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  const readBody = async (request: IncomingMessage): Promise<string> => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  };

  const issue = (scope: string, clientId: string): string => {
    const token = next('access');
    accessTokens.set(token, { scope, clientId });
    return token;
  };

  const token = (form: Record<string, string>, response: ServerResponse): void => {
    fake.tokenRequests.push(form);
    const clientId = form['client_id'] ?? '';
    if (![CLIENT_ID, OTHER_CLIENT_ID].includes(clientId) || form['client_secret'] !== CLIENT_SECRET) {
      return json(response, 401, { error: 'invalid_client' });
    }
    if (form['grant_type'] === 'authorization_code') {
      const issued = codes.get(form['code'] ?? '');
      codes.delete(form['code'] ?? '');
      const challenge = createHash('sha256').update(form['code_verifier'] ?? '').digest('base64url');
      if (!issued || issued.challenge !== challenge || issued.redirectUri !== form['redirect_uri'] || issued.clientId !== form['client_id']) {
        return json(response, 400, { error: 'invalid_grant' });
      }
      const refreshToken = next('refresh');
      refreshTokens.set(refreshToken, { scope: issued.scope, clientId });
      return json(response, 200, {
        access_token: issue(issued.scope, clientId),
        expires_in: 3600,
        refresh_token: refreshToken,
        scope: issued.scope,
        token_type: 'Bearer',
      });
    }
    if (form['grant_type'] === 'refresh_token') {
      const known = refreshTokens.get(form['refresh_token'] ?? '');
      if (known === undefined || known.clientId !== clientId) return json(response, 400, { error: 'invalid_grant' });
      return json(response, 200, {
        access_token: issue(known.scope, clientId),
        expires_in: 3600,
        scope: known.scope,
        token_type: 'Bearer',
      });
    }
    return json(response, 400, { error: 'unsupported_grant_type' });
  };

  const overlaps = (event: FakeEvent, timeMin: string | undefined, timeMax: string | undefined): boolean => {
    const start = new Date(event.start.dateTime ?? `${event.start.date}T00:00:00`).getTime();
    const end = new Date(event.end.dateTime ?? `${event.end.date}T00:00:00`).getTime();
    return (timeMax === undefined || start < new Date(timeMax).getTime()) && (timeMin === undefined || end > new Date(timeMin).getTime());
  };

  const calendarApi = async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> => {
    const raw = await readBody(request);
    const body = raw === '' ? null : (JSON.parse(raw) as Record<string, unknown>);
    const query = Object.fromEntries(url.searchParams);
    fake.requests.push({ method: request.method!, path: url.pathname, query, headers: request.headers, body });
    if (fake.redirectCalendarTo !== null) {
      response.writeHead(307, { location: fake.redirectCalendarTo });
      return void response.end();
    }

    const bearer = accessTokens.get((request.headers.authorization ?? '').replace(/^Bearer /, ''));
    if (bearer === undefined) return json(response, 401, { error: { code: 401, status: 'UNAUTHENTICATED' } });
    const granted = bearer.scope.split(' ');
    const mayRead = granted.includes(READ_EVENTS) || granted.includes(WRITE_EVENTS);
    const mayWrite = granted.includes(WRITE_EVENTS);
    const refused = (): void => json(response, 403, { error: { code: 403, errors: [{ reason: 'insufficientPermissions' }] } });

    const path = url.pathname.replace('/calendar/v3', '');
    if (path === '/users/me/calendarList') return json(response, 200, { items: fake.calendars });

    const match = path.match(/^\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/);
    if (!match) return json(response, 404, { error: { code: 404 } });
    const calendarId = decodeURIComponent(match[1]!);
    const eventId = match[2] === undefined ? undefined : decodeURIComponent(match[2]);
    if (!fake.calendars.some((calendar) => calendar.id === calendarId)) return json(response, 404, { error: { code: 404 } });
    const list = events.get(calendarId) ?? [];

    if (eventId === undefined && request.method === 'GET') {
      if (!mayRead) return refused();
      const wanted = list
        .filter((event) => overlaps(event, query['timeMin'], query['timeMax']))
        .filter((event) => (query['eventTypes'] === undefined ? true : event.eventType === query['eventTypes']))
        .filter((event) => query['q'] === undefined || (event.summary ?? '').toLowerCase().includes(query['q'].toLowerCase()))
        .sort((a, b) => (a.start.dateTime ?? a.start.date ?? '').localeCompare(b.start.dateTime ?? b.start.date ?? ''));
      const limit = Number(query['maxResults'] ?? '250');
      return json(response, 200, {
        items: wanted.slice(0, limit),
        ...(wanted.length > limit ? { nextPageToken: 'more' } : {}),
      });
    }
    if (eventId === undefined && request.method === 'POST') {
      if (!mayWrite) return refused();
      const created = fake.add(body as never, calendarId);
      return json(response, 200, created);
    }

    const index = list.findIndex((event) => event.id === eventId);
    const event = list[index];
    if (event === undefined) return json(response, 404, { error: { code: 404 } });
    if (request.method === 'GET') return mayRead ? json(response, 200, event) : refused();
    if (!mayWrite) return refused();
    const expected = request.headers['if-match'];
    if (expected !== undefined && expected !== event.etag) return json(response, 412, { error: { code: 412 } });
    if (request.method === 'PATCH') {
      const updated = { ...event, ...(body as Partial<FakeEvent>), id: event.id, etag: `"${next('etag')}"` };
      list[index] = updated;
      return json(response, 200, updated);
    }
    if (request.method === 'DELETE') {
      list.splice(index, 1);
      response.writeHead(204);
      return void response.end();
    }
    return json(response, 405, { error: { code: 405 } });
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', fake.url);
    void (async () => {
      if (url.pathname === '/token' || url.pathname === '/revoke') {
        const form = Object.fromEntries(new URLSearchParams(await readBody(request)));
        if (url.pathname === '/token') return token(form, response);
        const revoked = form['token'] ?? '';
        fake.revoked.push(revoked);
        // Withdrawing access ends every token issued to the same client, and no other.
        const owner = (refreshTokens.get(revoked) ?? accessTokens.get(revoked))?.clientId;
        for (const tokens of [refreshTokens, accessTokens]) {
          for (const [value, issued] of tokens) if (issued.clientId === owner) tokens.delete(value);
        }
        return json(response, 200, {});
      }
      if (url.pathname.startsWith('/calendar/v3/')) return calendarApi(request, response, url);
      json(response, 404, { error: 'not_found' });
    })().catch(() => json(response, 500, { error: 'fake_failed' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}

/** A timed event on a given day at local wall-clock times, for readable tests. */
export function at(day: string, from: string, to: string): Pick<FakeEvent, 'start' | 'end'> {
  return { start: { dateTime: new Date(`${day}T${from}:00`).toISOString() }, end: { dateTime: new Date(`${day}T${to}:00`).toISOString() } };
}
