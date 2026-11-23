import { useEffect, useState, useSyncExternalStore } from 'react';
import type { HostSettings, SpeechSettings } from '@assistant/protocol';
import { host } from './core';

/**
 * Reading replies aloud with the Mac's own voices. Speech is made in the
 * window by the system, on this Mac; the window needs no permission for it and
 * nothing goes over the network.
 */

const DEFAULTS: SpeechSettings = {
  speakReplies: false,
  voice: null,
  speechRate: 1,
  listenInApp: false,
  listenLanguage: 'en',
};

// The speech settings, shared by the chat and the settings screen. The chat
// stays on screen while settings change, so it listens here for the changes.
let settings: SpeechSettings = DEFAULTS;
let loaded: Promise<void> | null = null;
const settingsListeners = new Set<() => void>();

/** Takes the speech settings from a reply of the host. */
export function takeHostSettings(next: HostSettings): void {
  const { speakReplies, voice, speechRate, listenInApp, listenLanguage } = next;
  const changed =
    speakReplies !== settings.speakReplies ||
    voice !== settings.voice ||
    speechRate !== settings.speechRate ||
    listenInApp !== settings.listenInApp ||
    listenLanguage !== settings.listenLanguage;
  if (!changed) return;
  settings = { speakReplies, voice, speechRate, listenInApp, listenLanguage };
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

/**
 * Says sentences one after another. Each sentence is its own utterance, so
 * stopping is immediate and long replies are not cut off by the system.
 */
class Speaker {
  // Utterances are kept referenced until they end; otherwise their end may never be reported.
  private pending = new Set<SpeechSynthesisUtterance>();
  private listeners = new Set<() => void>();

  get speaking(): boolean {
    return this.pending.size > 0;
  }

  say(sentences: string[], choice: Pick<SpeechSettings, 'voice' | 'speechRate'> = settings): void {
    if (sentences.length === 0) return;
    const wasSpeaking = this.speaking;
    const voice = findVoice(choice.voice);
    for (const sentence of sentences) {
      const utterance = new SpeechSynthesisUtterance(sentence);
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      }
      utterance.rate = choice.speechRate;
      const done = (): void => {
        if (this.pending.delete(utterance) && !this.speaking) this.notify();
      };
      utterance.onend = done;
      utterance.onerror = done;
      this.pending.add(utterance);
      speechSynthesis.speak(utterance);
    }
    if (!wasSpeaking) this.notify();
  }

  /** Stops at once and forgets whatever was waiting to be said. */
  cancel(): void {
    const wasSpeaking = this.speaking;
    this.pending.clear();
    speechSynthesis.cancel();
    if (wasSpeaking) this.notify();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

export const speaker = new Speaker();

export function useSpeaking(): boolean {
  return useSyncExternalStore(speaker.subscribe, () => speaker.speaking);
}
