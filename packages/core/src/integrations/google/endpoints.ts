/** The addresses of the Google services the core talks to. Nothing else at Google is ever contacted. */
export interface GoogleEndpoints {
  /** The sign-in page, opened in the user's browser. */
  authorize: string;
  token: string;
  revoke: string;
  /** Base address of the Calendar API. */
  calendar: string;
}

export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  calendar: 'https://www.googleapis.com/calendar/v3',
};

/** A stand-in for Google at one base address, for tests. */
export function endpointsAt(base: string): GoogleEndpoints {
  const root = base.replace(/\/+$/, '');
  return {
    authorize: `${root}/o/oauth2/v2/auth`,
    token: `${root}/token`,
    revoke: `${root}/revoke`,
    calendar: `${root}/calendar/v3`,
  };
}

/**
 * The least access that does the job. Reading needs the list of calendars and
 * their events; changing events needs the events scope, which includes reading them.
 */
export const SCOPES = {
  read: [
    'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
    'https://www.googleapis.com/auth/calendar.events.readonly',
  ],
  'read-write': [
    'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
    'https://www.googleapis.com/auth/calendar.events',
  ],
} as const;
