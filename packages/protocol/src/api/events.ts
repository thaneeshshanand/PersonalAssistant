import { z } from 'zod';
import {
  ApprovalOutcome,
  ApprovalRequest,
  ChatEvent,
} from '../schemas';
import { MESSAGE_LIMIT, SystemStatus } from './core';
import { ListenState, SpeakState, VoiceState } from './speech';
import { Id } from './shapes';

/** Events the core pushes to clients. */
export const events = {
  'core.ready': SystemStatus,
  'core.failed': z.object({ message: z.string() }),
  'chat.event': ChatEvent,
  'approval.requested': ApprovalRequest,
  'approval.resolved': z.object({ id: z.string(), outcome: ApprovalOutcome }),
  'data.changed': z.object({
    kind: z.enum([
      'todos',
      'reminders',
      'birthdays',
      'notes',
      'permissions',
      'activity',
      'folders',
      'rules',
      'routing',
      'tasks',
      'inbox',
      'memory',
      'google',
      'calendar',
      'providers',
    ]),
  }),
  'agent.paused': z.object({ paused: z.boolean() }),
  /**
   * The assistant was asked to open a note (D-131): the app shows it. This is
   * the only event by which the assistant moves the screen, it names one of the
   * user's own notes by id, and it carries none of the note's text.
   */
  'notes.show': z.object({ id: Id }).strict(),
  /** Sent by the host, not the core: show this screen (after a notification click). */
  'host.navigate': z.object({ section: z.enum(['today', 'automations', 'chat']) }),
  /**
   * Sent by the host: words heard by the listening window. Text only, never
   * sound. `send` is true when the voice session heard a request (D-113): the
   * chat sends it at once, marked spoken. Otherwise it goes into the box.
   */
  'host.listen.heard': z
    .object({
      text: z.string().min(1).max(MESSAGE_LIMIT),
      send: z.boolean(),
      /** With `send`: the request followed the wake phrase, and was not a follow-up to a reply (D-132). */
      afterWake: z.boolean(),
    })
    .strict(),
  /**
   * Sent by the host: what the voice session is doing (D-113). While
   * `confirming`, the chat reads the waiting request's own title, which it has
   * from `approval.requested`; while `needs-click`, one fixed sentence.
   */
  'host.voice.state': VoiceState,
  /**
   * Sent by the host: a stop word was heard while a reply was under way
   * (D-124). The chat stops reading, keeps what is left to read, and tells the
   * turn to finish in words (D-125). It carries nothing of what was heard.
   */
  'host.voice.interrupted': z.object({}).strict(),
  /**
   * Sent by the host: a resume word was heard after a reply was stopped by
   * voice (D-125). The chat reads the rest of that reply. It carries nothing.
   */
  'host.voice.resumed': z.object({}).strict(),
  /**
   * Sent by the host: dictation into the open note has begun (D-130), by the
   * Dictate button or, in always listening, by a fixed word. The Notes screen
   * answers with `host.dictate.stop` when no note is open.
   */
  'host.dictate.started': z.object({}).strict(),
  /**
   * Sent by the host: one stretch of speech heard while dictating. Text only.
   * It is for the open note's draft and is never a request to the assistant.
   */
  'host.dictate.heard': z.object({ text: z.string().min(1).max(MESSAGE_LIMIT) }).strict(),
  /**
   * Sent by the host: dictation is over. `save` and `discard` follow a fixed
   * word heard by the voice session; `stopped` is everything else (the button,
   * a minute of quiet, a pause), and leaves the draft on screen, unsaved.
   */
  'host.dictate.ended': z.object({ outcome: z.enum(['save', 'discard', 'stopped']) }).strict(),
  /** Sent by the host: listening started, stopped or could not go on. */
  'host.listen.state': ListenState,
  /** Sent by the host: the natural voice started or finished speaking, or its model failed. */
  'host.speak.state': SpeakState.strict(),
} as const;

export type EventTopic = keyof typeof events;
export type EventPayload<T extends EventTopic> = z.infer<(typeof events)[T]>;
