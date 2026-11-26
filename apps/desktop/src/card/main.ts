import '../renderer/src/styles.css';
import { CardSound, CardView } from '@assistant/protocol';

/**
 * The reminder card's page (D-121). It shows the notices it is handed, as
 * text, makes the chime, and reads a reminder in one of the Mac's voices when
 * asked (D-122). All it can tell the host is which button was pressed on which
 * card and that a sound has ended.
 */

const list = document.getElementById('cards') as HTMLUListElement;
const more = document.getElementById('more') as HTMLParagraphElement;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  made.className = className;
  // Always as text: a reminder's words are never markup.
  if (text !== undefined) made.textContent = text;
  return made;
}

function button(label: string, onClick: () => void): HTMLButtonElement {
  const made = element('button', 'btn btn-sm', label);
  made.type = 'button';
  made.addEventListener('click', onClick);
  return made;
}

window.card.onView((given) => {
  const view = CardView.safeParse(given);
  if (!view.success) return;
  list.replaceChildren(
    ...view.data.cards.map((card) => {
      const item = element('li', 'sheet notice');
      item.dataset['testid'] = 'notice-card';
      item.append(element('p', 'notice-title', card.title), element('p', 'notice-body', card.body));
      const actions = element('div', 'notice-actions');
      if (card.snooze) actions.append(button('Snooze 10 min', () => window.card.report({ kind: 'snooze', key: card.key })));
      actions.append(button('Done', () => window.card.report({ kind: 'done', key: card.key })));
      item.append(actions);
      return item;
    }),
  );
  more.hidden = view.data.more === 0;
  more.textContent = view.data.more === 0 ? '' : `and ${view.data.more} more`;
});

/** Two soft notes, made here so that no sound file is needed and nothing depends on the Mac's alert settings. */
function chime(): Promise<void> {
  return new Promise((resolve) => {
    let context: AudioContext;
    try {
      context = new AudioContext();
    } catch {
      resolve();
      return;
    }
    const notes = [
      { at: 0, pitch: 880 },
      { at: 0.22, pitch: 1174.66 },
    ];
    const length = 0.7;
    for (const note of notes) {
      const tone = context.createOscillator();
      const level = context.createGain();
      tone.type = 'sine';
      tone.frequency.value = note.pitch;
      const start = context.currentTime + note.at;
      level.gain.setValueAtTime(0, start);
      level.gain.linearRampToValueAtTime(0.35, start + 0.02);
      level.gain.exponentialRampToValueAtTime(0.001, start + length);
      tone.connect(level).connect(context.destination);
      tone.start(start);
      tone.stop(start + length);
    }
    setTimeout(
      () => {
        void context.close().catch(() => undefined);
        resolve();
      },
      (notes[notes.length - 1]!.at + length) * 1000 + 100,
    );
  });
}

function say(sentences: string[], voiceId: string | null, rate: number): Promise<void> {
  if (sentences.length === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const voice = voiceId === null ? null : (speechSynthesis.getVoices().find((found) => found.voiceURI === voiceId) ?? null);
    let left = sentences.length;
    const done = (): void => {
      left -= 1;
      if (left === 0) resolve();
    };
    for (const sentence of sentences) {
      const utterance = new SpeechSynthesisUtterance(sentence);
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      }
      utterance.rate = rate;
      utterance.onend = done;
      utterance.onerror = done;
      speechSynthesis.speak(utterance);
    }
  });
}

// The list of voices arrives a moment after the page; asking for it early has it ready.
speechSynthesis.getVoices();

window.card.onSound((given) => {
  const sound = CardSound.safeParse(given);
  if (!sound.success) return;
  const { seq, say: sentences, voice, rate } = sound.data;
  void (sound.data.chime ? chime() : Promise.resolve())
    .then(() => say(sentences, voice, rate))
    .then(() => window.card.report({ kind: 'sounded', seq }));
});
