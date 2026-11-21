import { describe, expect, it } from 'vitest';
import { SentenceStream, speakableSentences } from '../../src/renderer/src/lib/speakable';

const say = (markdown: string): string[] => speakableSentences(markdown, true);

/** Feeds a reply in pieces of the given size and gathers everything handed out. */
const streamed = (markdown: string, size: number): string[] => {
  const stream = new SentenceStream();
  const out: string[] = [];
  for (let at = 0; at < markdown.length; at += size) out.push(...stream.push(markdown.slice(at, at + size)));
  out.push(...stream.finish());
  return out;
};

describe('speakable sentences', () => {
  it('reads plain prose sentence by sentence', () => {
    expect(say('Hello there. How are you? Fine!')).toEqual(['Hello there.', 'How are you?', 'Fine!']);
  });

  it('leaves out fenced code, open or closed', () => {
    expect(say('Run this:\n\n```sh\nrm -rf /tmp/x. Done.\n```\n\nThen wait.')).toEqual(['Run this:', 'Then wait.']);
    expect(say('Try:\n~~~\nsecret();\n')).toEqual(['Try:']);
  });

  it('reads inline code without its marks', () => {
    expect(say('Call `npm test` first.')).toEqual(['Call npm test first.']);
  });

  it('reads the words of a link but never its address', () => {
    const spoken = say('See [the guide](https://example.com/guide?x=1) or <https://example.com>. Also https://example.com/a.b.').join(' ');
    expect(spoken).toContain('See the guide');
    expect(spoken).not.toMatch(/https?:|example\.com/);
  });

  it('leaves out pictures entirely', () => {
    expect(say('![tracker](https://example.com/pixel.png) Hi.')).toEqual(['Hi.']);
  });

  it('drops heading, list, quote, emphasis and table marks', () => {
    const markdown = [
      '## Your day',
      '',
      '- **Buy** milk',
      '2. Call _Sam_',
      '- [x] Pay rent',
      '> Quoted words',
      '',
      '| Name | Day |',
      '|------|----:|',
      '| Ana | 3 |',
      '',
      '---',
    ].join('\n');
    expect(say(markdown)).toEqual(['Your day.', 'Buy milk.', 'Call Sam.', 'Pay rent.', 'Quoted words.', 'Name, Day.', 'Ana, 3.']);
  });

  it('keeps words that only look like marks', () => {
    expect(say('The file my_long_name.txt is 2*3 lines.')).toEqual(['The file my_long_name.txt is 2*3 lines.']);
  });

  it('says nothing for a reply that is only code or marks', () => {
    expect(say('```\ncode\n```')).toEqual([]);
    expect(say('---\n\n- \n')).toEqual([]);
  });

  it('holds back a sentence that has not ended while the reply is still arriving', () => {
    expect(speakableSentences('First one. Second', false)).toEqual(['First one.']);
    expect(speakableSentences('First one. Second', true)).toEqual(['First one.', 'Second.']);
  });

  it('waits for a link address or code mark to close before reading past it', () => {
    expect(speakableSentences('Open [this](https://exa', false)).toEqual([]);
    expect(speakableSentences('Use `rm -rf /. Then', false)).toEqual([]);
  });
});

describe('a streamed reply', () => {
  const reply = [
    'Here is the plan. It has *three* steps:',
    '',
    '1. Open [the page](https://example.com/a.b).',
    '2. Run `make` once.',
    '',
    '```js',
    'console.log("never. said.");',
    '```',
    '',
    'That is all. Good luck!',
  ].join('\n');

  it.each([1, 2, 3, 7, 50, reply.length])('hands out each sentence once, in pieces of %i', (size) => {
    expect(streamed(reply, size)).toEqual(say(reply));
  });

  it('hands out a sentence as soon as it ends', () => {
    const stream = new SentenceStream();
    expect(stream.push('One. Tw')).toEqual(['One.']);
    expect(stream.push('o. Three')).toEqual(['Two.']);
    expect(stream.finish()).toEqual(['Three.']);
  });

  it('starts afresh after a reset', () => {
    const stream = new SentenceStream();
    stream.push('Old words. More');
    stream.reset();
    expect(stream.push('New. ')).toEqual(['New.']);
  });
});
