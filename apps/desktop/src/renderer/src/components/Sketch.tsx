import type { ReactNode } from 'react';
import type { SectionId } from '../sections';

/**
 * The hand-drawn bits: icons and doodles. They are drawings rather than
 * characters because the lettering has no arrows, ticks or crosses, and they
 * take their colour from the text around them.
 */

export type IconName = SectionId | 'warning' | 'check' | 'cross' | 'clock' | 'dots' | 'bang' | 'up' | 'down' | 'microphone';

const SHAPES: Record<IconName, ReactNode> = {
  chat: (
    <path d="M4 5.6C4 4.6 4.9 4 6 4H18C19.2 4 20 4.8 20 6V13.4C20 14.6 19.2 15.3 18 15.3H10.6L6.6 19V15.3H6C4.8 15.3 4 14.6 4 13.4Z" />
  ),
  today: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.6V5M12 19V21.4M2.6 12H5M19 12H21.4M5.3 5.3L7 7M17 17L18.7 18.7M5.3 18.7L7 17M17 7L18.7 5.3" />
    </>
  ),
  todos: (
    <>
      <path d="M5 4.6L19.2 4.4L19 19.5L4.8 19.3Z" />
      <path d="M8.5 12L11 15L16 8.6" />
    </>
  ),
  notes: (
    <>
      <path d="M6.2 4.4L15 4.5L18.2 7.8L18 19.6L6 19.4Z" />
      <path d="M9 10H15M9 13H15M9 16H12.6" />
    </>
  ),
  reminders: (
    <>
      <path d="M6 16.6C7.4 15 7.6 13.2 7.7 10.6C7.8 7.6 9.6 5.6 12 5.6C14.5 5.6 16.2 7.7 16.3 10.6C16.4 13.3 16.7 15 18.1 16.4Z" />
      <path d="M10.3 19.3C11.3 20.2 12.8 20.2 13.7 19.2M12 5.4V3.6" />
    </>
  ),
  calendar: (
    <>
      <path d="M4.6 6.6L19.4 6.4L19.5 19.4L4.5 19.6Z" />
      <path d="M4.6 10.6H19.4M8.5 4V8M15.5 4V8" />
    </>
  ),
  birthdays: (
    <>
      <path d="M5 19.5V12.6H19V19.5Z" />
      <path d="M5 16C7.3 14.4 9.7 17.6 12 16S16.7 14.4 19 16M12 12.6V8.6M12 6.2C11.1 5.2 12.2 4.4 12 3.2C13 4.1 13.2 5.2 12 6.2" />
    </>
  ),
  automations: (
    <>
      <circle cx="12" cy="12.4" r="7.6" />
      <path d="M12 8V12.6L15 14.4" />
    </>
  ),
  activity: <path d="M5 7H6M9.5 7.2H19M5 12H6M9.5 11.8H19M5 17H6M9.5 17.2H19" />,
  memory: <path d="M7 4.6L17.2 4.4L17 20L12 16.4L6.8 20Z" />,
  permissions: (
    <>
      <path d="M12 3.6L19 6V11.6C19 15.6 16 18.8 12 20.5C8 18.8 5 15.6 5 11.6V6Z" />
      <path d="M9.2 12L11.2 14.2L15 9.8" />
    </>
  ),
  settings: <path d="M5 8H13M17 8H19M15 6V10M5 16H7M11 16H19M9 14V18" />,
  warning: (
    <>
      <path d="M12 3.8L21 19.6L3 19.4Z" />
      <path d="M12 9.6V14M12 16.8V17" />
    </>
  ),
  check: <path d="M4.5 12.5L9.5 18L19.5 6" />,
  cross: <path d="M6 6.4L18 17.8M17.8 6L6.2 18" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7.6V12.4L15.2 14" />
    </>
  ),
  dots: <path d="M5 12H5.2M12 12H12.2M19 12H19.2" />,
  bang: <path d="M12 4.6V13.4M12 18.6V18.8" />,
  up: <path d="M5.6 14.6L12 8L18.4 14.4" />,
  down: <path d="M5.6 9.4L12 16L18.4 9.6" />,
  microphone: (
    <>
      <path d="M9.4 6.2C9.4 4.6 10.6 3.6 12 3.6S14.6 4.6 14.6 6.2V11.6C14.6 13.2 13.4 14.2 12 14.2S9.4 13.2 9.4 11.6Z" />
      <path d="M6.4 11.2C6.4 14.6 9 17.2 12 17.2S17.6 14.6 17.6 11.2M12 17.2V20.4M8.8 20.6H15.2" />
    </>
  ),
};

export function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={`icon ${className}`}>
      {SHAPES[name]}
    </svg>
  );
}

/** A small filled blob used as a status light. */
export function Blob({ state }: { state: 'ok' | 'warn' | 'bad' }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" className="blob" data-state={state}>
      <path d="M6 1.2C8.8 1 11 3.2 10.8 6C10.9 8.8 8.7 11 6 10.8C3.2 10.9 1 8.8 1.2 6C1 3.3 3.2 1.1 6 1.2Z" />
    </svg>
  );
}

/** The sun beside the Today heading. */
export function Sun() {
  return (
    <svg aria-hidden="true" viewBox="0 0 64 64" className="sun">
      <path d="M32 19C39.6 18.6 45.4 24.6 45 32C45.3 39.5 39.4 45.3 32 45C24.5 45.4 18.7 39.4 19 32C18.6 24.6 24.6 18.8 32 19Z" />
      <path
        className="rays"
        d="M32 5V12M32 52V59M5 32H12M52 32H59M12.6 12.6L17.6 17.6M46.4 46.4L51.4 51.4M12.6 51.4L17.6 46.4M46.4 17.6L51.4 12.6"
      />
    </svg>
  );
}

/** The wavering line that separates the sidebar from the page. */
export function VerticalRule() {
  return (
    <svg aria-hidden="true" viewBox="0 0 10 800" preserveAspectRatio="none" className="rule-v">
      <path d="M5 0C7.5 90 2.5 200 5.5 320S3 520 6 640S4 760 5 800" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
