import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  RpcError,
  SPEAK_SENTENCE_LIMIT,
  SPEAK_SENTENCES_LIMIT,
  type HostSettings,
  type SpeechSettings,
} from '@assistant/protocol';
import { host } from './core';
import { onCoreEvent } from './events';

/**
 * Reading replies aloud, with the Mac's own voices or with the voice model
 * that came with the app (D-107). The Mac's voices speak in the window itself:
 * the system makes the sound and the window needs no permission. The natural
 * voice speaks in the app's hidden speaking window: the sentences are handed to
 * the host, and only whether it is speaking comes back.
 */

const DEFAULTS: SpeechSettings = {
  speakReplies: false,
  speaker: 'mac',
  modelVoice: 'af_heart',
  voice: null,
  speechRate: 1,
  readReminders: true,
  listenInApp: false,
  listenLanguage: 'en',
  alwaysListen: false,
  wakePhrase: 'Hey Assistant',
  listenWords: [],
  interruptByVoice: true,
  approveByVoice: false,
};

// The speech settings, shared by the chat and the settings screen. The chat
// stays on screen while settings change, so it listens here for the changes.
let settings: SpeechSettings = DEFAULTS;
let loaded: Promise<void> | null = null;
const settingsListeners = new Set<() => void>();

/** Takes the speech settings from a reply of the host. */
export function takeHostSettings(next: HostSettings): void {
  const { speakReplies, speaker: who, modelVoice, voice, speechRate, readReminders, listenInApp, listenLanguage, alwaysListen, wakePhrase, listenWords, interruptByVoice, approveByVoice } =
    next;
  // Choosing the natural voice again gives it another try after a problem.
  if (who !== settings.speaker) speaker.clearProblem();
  const changed =
    speakReplies !== settings.speakReplies ||
    who !== settings.speaker ||
    modelVoice !== settings.modelVoice ||
    voice !== settings.voice ||
    speechRate !== settings.speechRate ||
    readReminders !== settings.readReminders ||
    listenInApp !== settings.listenInApp ||
    listenLanguage !== settings.listenLanguage ||
    alwaysListen !== settings.alwaysListen ||
    wakePhrase !== settings.wakePhrase ||
    listenWords.join('\n') !== settings.listenWords.join('\n') ||
    interruptByVoice !== settings.interruptByVoice ||
    approveByVoice !== settings.approveByVoice;
  if (!changed) return;
  settings = { speakReplies, speaker: who, modelVoice, voice, speechRate, readReminders, listenInApp, listenLanguage, alwaysListen, wakePhrase, listenWords, interruptByVoice, approveByVoice };
  for (const listener of settingsListeners) listener();
}

const subscribeSettings = (listener: () => void): (() => void) => {
  settingsListeners.add(listener);
  // Fetched once, the first time anything asks; a failure leaves speech off.
  loaded ??= host.call('host.settings.get', {}).then(takeHostSettings, () => undefined);
  return () => settingsListeners.delete(listener);
};

export function useSpeechSettings(): SpeechSettings {
  return useSyncExternalStore(subscribeSettings, () => settings);
}

/** The system's voices. They arrive a moment after the window opens. */
export function useVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => speechSynthesis.getVoices());
  useEffect(() => {
    const update = (): void => setVoices(speechSynthesis.getVoices());
    speechSynthesis.addEventListener('voiceschanged', update);
    update();
    return () => speechSynthesis.removeEventListener('voiceschanged', update);
  }, []);
  return voices;
}

/** A voice by its identifier. One that has gone missing is no error: the default voice speaks instead. */
function findVoice(id: string | null): SpeechSynthesisVoice | null {
  if (id === null) return null;
  return speechSynthesis.getVoices().find((voice) => voice.voiceURI === id) ?? null;
}

type Choice = Pick<SpeechSettings, 'speaker' | 'voice' | 'speechRate'>;

/**
 * True for text mostly in the Latin alphabet. The voice model reads English
 * only, so text in another script is left to the Mac's voices.
 */
export function readableByModel(sentences: string[]): boolean {
  const text = sentences.join(' ');
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  return letters === 0 || latin / letters >= 0.8;
}

/** Sentences in the sizes the host takes: no sentence too long, no request too large. */
export function batches(sentences: string[]): string[][] {
  const fitted = sentences.flatMap((sentence) => {
    const parts: string[] = [];
    let rest = sentence.trim();
    while (rest.length > SPEAK_SENTENCE_LIMIT) {
      const space = rest.lastIndexOf(' ', SPEAK_SENTENCE_LIMIT);
      const cut = space > 0 ? space : SPEAK_SENTENCE_LIMIT;
      parts.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest !== '') parts.push(rest);
    return parts;
  });
  const groups: string[][] = [];
  for (let at = 0; at < fitted.length; at += SPEAK_SENTENCES_LIMIT) groups.push(fitted.slice(at, at + SPEAK_SENTENCES_LIMIT));
  return groups;
}

/**
 * Says sentences one after another, with whichever voice is chosen. With the
 * Mac's voices each sentence is its own utterance, so stopping is immediate and
 * long replies are not cut off by the system. With the natural voice the host
 * reads them in the speaking window.
 *
 * Everything said while already speaking keeps the voice it started with, so a
 * reply is read by one voice from start to end.
 */
class Speaker {
  // Utterances are kept referenced until they end; otherwise their end may never be reported.
  private pending = new Set<SpeechSynthesisUtterance>();
  private listeners = new Set<() => void>();
  /** Which voice this stretch of speaking uses; settled when it starts. */
  private using: 'mac' | 'model' = 'mac';
  /** The natural voice is reading, by what the host last said. */
  private modelSpeaking = false;
  /** Requests on their way to the host. Until they arrive, a "finished" is about earlier sentences. */
  private inFlight = 0;
  /** What the natural voice was given since it started, to be read by the Mac's voices if it fails. */
  private given: string[] = [];
  /** How many of those the host says have been read to the end (D-125). */
  private done = 0;
  /** Sentences among them that are not a reply's: a confirmation read out. They are never read on. */
  private asides = new Set<string>();
  /** Asides the natural voice is still to finish: how many sentences given end with each, and whom to tell (D-137). */
  private marks: Array<{ at: number; read: () => void }> = [];
  /** Bumped on cancel, so replies to what was cancelled are ignored. */
  private run = 0;
  private trouble: 'model' | null = null;
  private watching = false;

  get speaking(): boolean {
    return this.pending.size > 0 || this.modelSpeaking;
  }

  /** Set when the natural voice could not speak; the Mac's voices read instead until it is chosen again. */
  get problem(): 'model' | null {
    return this.trouble;
  }

  clearProblem(): void {
    if (this.trouble === null) return;
    this.trouble = null;
    this.notify();
  }

  /**
   * Says what the app itself asks, not a reply: it is read once and never read
   * on after a stop. `onRead` is told only when its last sentence has been
   * read to the end; never when it was stopped, cut or could not be read.
   */
  sayAside(sentences: string[], onRead?: () => void): void {
    for (const sentence of batches(sentences).flat()) this.asides.add(sentence);
    this.say(sentences, settings, onRead);
  }

  say(sentences: string[], choice: Choice = settings, onRead?: () => void): void {
    if (sentences.length === 0) return;
    const wasSpeaking = this.speaking;
    if (!wasSpeaking) {
      this.using =
        choice.speaker === 'model' && this.trouble === null && readableByModel(sentences) ? 'model' : 'mac';
    }
    if (this.using === 'model') this.sayWithModel(sentences, choice, onRead);
    else this.sayWithMac(sentences, choice, onRead);
    if (!wasSpeaking) this.notify();
  }

  /**
   * Stops at once and gives back what the natural voice had not finished
   * reading, beginning with the sentence it was in, so it can be read on
   * (D-125). Nothing comes back from the Mac's voices.
   */
  pause(): string[] {
    const unread = this.using === 'model' && this.modelSpeaking ? this.given.slice(Math.min(this.done, this.given.length)) : [];
    const rest = unread.filter((sentence) => !this.asides.has(sentence));
    this.cancel();
    return rest;
  }

  /** Stops at once and forgets whatever was waiting to be said. */
  cancel(): void {
    const wasSpeaking = this.speaking;
    this.pending.clear();
    speechSynthesis.cancel();
    if (this.modelSpeaking || this.inFlight > 0) void host.call('host.speak.stop', {}).catch(() => undefined);
    this.run += 1;
    this.modelSpeaking = false;
    this.given = [];
    this.done = 0;
    this.asides.clear();
    this.marks = [];
    if (wasSpeaking) this.notify();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private sayWithMac(sentences: string[], choice: Choice, onRead?: () => void): void {
    const voice = findVoice(choice.voice);
    // One sentence that could not be said, and the whole is not told as read.
    let failed = false;
    for (const [at, sentence] of sentences.entries()) {
      const utterance = new SpeechSynthesisUtterance(sentence);
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      }
      utterance.rate = choice.speechRate;
      const done = (): void => {
        if (this.pending.delete(utterance) && !this.speaking) this.notify();
      };
      utterance.onend = () => {
        // Still waiting to be said means it was not cancelled: the last one ending is the whole read.
        if (at === sentences.length - 1 && this.pending.has(utterance) && !failed) onRead?.();
        done();
      };
      utterance.onerror = () => {
        failed = true;
        done();
      };
      this.pending.add(utterance);
      speechSynthesis.speak(utterance);
    }
  }

  private sayWithModel(sentences: string[], choice: Choice, onRead?: () => void): void {
    this.watch();
    const run = this.run;
    this.modelSpeaking = true;
    const groups = batches(sentences);
    // Kept in the sizes the host takes, so its count of sentences is a count of these.
    this.given.push(...groups.flat());
    if (onRead) this.marks.push({ at: this.given.length, read: onRead });
    for (const group of groups) {
      this.inFlight += 1;
      host.call('host.speak.say', { sentences: group, rate: choice.speechRate }).then(
        (state) => {
          this.inFlight -= 1;
          if (run === this.run && this.inFlight === 0 && !state.speaking && state.problem === null) this.finishModel();
        },
        (error: unknown) => {
          this.inFlight -= 1;
          if (run !== this.run) return;
          this.fallBack(error instanceof RpcError && error.code === 'unavailable');
        },
      );
    }
  }

  /** The host's word on the natural voice. */
  private watch(): void {
    if (this.watching) return;
    this.watching = true;
    onCoreEvent('host.speak.state', (state) => {
      if (this.modelSpeaking && state.speaking) {
        this.done = state.done;
        // The host counts each sentence as it ends, the last one too, before it says it has stopped.
        const read = this.marks.filter((mark) => mark.at <= this.done);
        this.marks = this.marks.filter((mark) => mark.at > this.done);
        for (const mark of read) mark.read();
      }
      if (!this.modelSpeaking || this.inFlight > 0) return;
      if (state.problem === 'model') this.fallBack(true);
      else if (!state.speaking) this.finishModel();
    });
  }

  private finishModel(): void {
    if (!this.modelSpeaking) return;
    this.modelSpeaking = false;
    this.given = [];
    this.done = 0;
    this.asides.clear();
    this.marks = [];
    if (!this.speaking) this.notify();
  }

  /** The natural voice could not speak: what it was given is read by the Mac's voices instead. */
  private fallBack(modelProblem: boolean): void {
    // What had been read before it failed is not read again.
    const unread = this.given.slice(Math.min(this.done, this.given.length));
    this.given = [];
    this.done = 0;
    // A request the natural voice did not finish is not told as read: it waits for a click.
    this.marks = [];
    // Whatever the speaking window still has is dropped, so the two voices never overlap.
    if (this.modelSpeaking) void host.call('host.speak.stop', {}).catch(() => undefined);
    this.modelSpeaking = false;
    this.run += 1;
    if (modelProblem) this.trouble = 'model';
    this.using = 'mac';
    if (unread.length > 0) this.sayWithMac(unread, settings);
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

export const speaker = new Speaker();

export function useSpeaking(): boolean {
  return useSyncExternalStore(speaker.subscribe, () => speaker.speaking);
}

/** Whether the natural voice failed this run, so Settings can say why the Mac's voices are reading. */
export function useSpeakingProblem(): 'model' | null {
  return useSyncExternalStore(speaker.subscribe, () => speaker.problem);
}
