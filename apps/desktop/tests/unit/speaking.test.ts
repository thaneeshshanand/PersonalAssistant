import { describe, expect, it } from 'vitest';
import { phonemes, pieces } from '../../src/speak/phonemes';
import { SentenceQueue } from '../../src/speak/queue';

/** A queue whose sounds are the sentences themselves, played when the test says. */
function harness(fail: (item: string) => boolean = () => false) {
  const made: string[] = [];
  const played: string[] = [];
  let endPlaying: (() => void) | null = null;
  let finished = 0;
  const done: string[] = [];
  const queue = new SentenceQueue<string, string>(
    async (item) => {
      made.push(item);
      if (fail(item)) throw new Error('cannot say this');
      return item;
    },
    (sound) =>
      new Promise<void>((resolve) => {
        played.push(sound);
        endPlaying = resolve;
      }),
    () => {
      finished += 1;
    },
    (item) => {
      done.push(item);
    },
  );
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const endSound = async () => {
    const end = endPlaying;
    endPlaying = null;
    end?.();
    await tick();
  };
  return { queue, made, played, done, endSound, tick, finished: () => finished };
}

describe('the sentence queue', () => {
  it('plays sentences in order and makes the next one while one plays', async () => {
    const { queue, made, played, endSound, tick, finished } = harness();
    queue.add(['One.', 'Two.', 'Three.']);
    await tick();
    expect(played).toEqual(['One.']);
    expect(made).toEqual(['One.', 'Two.']);
    await endSound();
    expect(played).toEqual(['One.', 'Two.']);
    await endSound();
    await endSound();
    expect(played).toEqual(['One.', 'Two.', 'Three.']);
    expect(finished()).toBe(1);
    expect(queue.busy).toBe(false);
  });

  it('takes sentences that arrive while it speaks', async () => {
    const { queue, played, endSound, tick, finished } = harness();
    queue.add(['First.']);
    await tick();
    queue.add(['Second.']);
    await endSound();
    expect(played).toEqual(['First.', 'Second.']);
    expect(finished()).toBe(0);
    await endSound();
    expect(finished()).toBe(1);
  });

  it('drops what was waiting when stopped, and never says it finished', async () => {
    const { queue, played, endSound, tick, finished } = harness();
    queue.add(['One.', 'Two.', 'Three.']);
    await tick();
    queue.stop();
    await endSound();
    await endSound();
    expect(played).toEqual(['One.']);
    expect(finished()).toBe(0);
    expect(queue.busy).toBe(false);
    // And it starts afresh.
    queue.add(['Again.']);
    await tick();
    expect(played).toEqual(['One.', 'Again.']);
  });

  it('says each sentence is done once it has been read to its end, and never one that was cut off', async () => {
    const { queue, done, endSound, tick } = harness((item) => item === 'Broken.');
    queue.add(['One.', 'Broken.', 'Two.', 'Three.']);
    await tick();
    expect(done).toEqual([]);
    await endSound();
    // A sentence that could not be made is done with too, so the count keeps step with what was given.
    expect(done).toEqual(['One.', 'Broken.']);
    await endSound();
    expect(done).toEqual(['One.', 'Broken.', 'Two.']);
    queue.stop();
    await endSound();
    expect(done).toEqual(['One.', 'Broken.', 'Two.']);
  });

  it('skips a sentence it cannot make', async () => {
    const { queue, played, endSound, tick, finished } = harness((item) => item === 'Broken.');
    queue.add(['Fine.', 'Broken.', 'Also fine.']);
    await tick();
    await endSound();
    await endSound();
    expect(played).toEqual(['Fine.', 'Also fine.']);
    expect(finished()).toBe(1);
  });
});

describe('phonemes', () => {
  it('turns plain sentences into the phonemes the model reads, keeping punctuation', async () => {
    expect(await phonemes('Hello there, how are you?', 'american')).toBe('həlˈoʊ ðˈɛɹ, hˈaʊ ɑːɹ juː?');
    expect(await phonemes('Schedule a tomato.', 'british')).toBe('ʃˈɛdjuːl ɐ təmˈɑːtəʊ.');
  });

  it('writes out times and money before reading them', async () => {
    const time = await phonemes('Meet at 3:05.', 'american');
    expect(time).toBe(await phonemes('Meet at 3 oh 5.', 'american'));
    expect(await phonemes('It costs $4.50.', 'american')).toBe(await phonemes('It costs 4 dollars and 50 cents.', 'american'));
  });

  it('cuts a long sentence into pieces the model can read whole', () => {
    expect(pieces('Short.')).toEqual(['Short.']);
    const long = Array.from({ length: 40 }, (_, at) => `item ${at}`).join(', ') + '.';
    const cut = pieces(long, 100);
    expect(cut.length).toBeGreaterThan(1);
    expect(cut.every((piece) => piece.length <= 100)).toBe(true);
    expect(cut.join(' ')).toBe(long);
    expect(pieces('x'.repeat(250), 100)).toEqual(['x'.repeat(100), 'x'.repeat(100), 'x'.repeat(50)]);
  });
});
