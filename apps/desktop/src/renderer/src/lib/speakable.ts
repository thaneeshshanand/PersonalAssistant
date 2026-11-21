/**
 * Turns a reply, written in markdown, into the sentences worth reading aloud.
 * Code, link addresses and the marks that only shape the page are left out.
 * Kept free of the browser so that it can be tested on its own.
 */

// A sentence ends at one of these, perhaps followed by a closing quote or bracket.
const ENDED = /[.!?…:;]["'”’)\]]*$/;
const SENTENCE_BREAK = /(?<=[.!?…]["'”’)\]]*)\s+(?=\S)/;
const WORTH_SAYING = /[\p{L}\p{N}]/u;

/** Plain words from one line of markdown. A growing line may hold marks that are not closed yet. */
function inline(line: string, growing: boolean): string {
  let text = line;
  if (growing) {
    // What follows an unclosed code mark, link address or tag is not known yet.
    if ((text.match(/`/g) ?? []).length % 2 === 1) text = text.slice(0, text.lastIndexOf('`'));
    const address = text.search(/\]\([^)]*$/);
    if (address >= 0) text = text.slice(0, address);
    const tag = text.lastIndexOf('<');
    if (tag >= 0 && !text.slice(tag).includes('>')) text = text.slice(0, tag);
  }
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<(?:https?:|mailto:)[^>]*>/gi, '')
    .replace(/<\/?[A-Za-z][^>]*>/g, '')
    .replace(/\bhttps?:\/\/[^\s<>()]*[^\s<>().,;:!?'"]/gi, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/(^|[^\p{L}\p{N}*_])([*_])(?=\S)(.+?)(?<=\S)\2(?![\p{L}\p{N}])/gu, '$1$3')
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1')
    .replace(/[[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const RULE = /^\s{0,3}(?:([-*_])(?:\s*\1){2,}|=+)\s*$/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const TABLE_ROW = /^\s*\|(.*)\|\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
const FENCE = /^\s*(`{3,}|~{3,})/;

/** Adds a full stop to a finished block that has none, so it is read as a sentence of its own. */
const close = (text: string): string => (text === '' || ENDED.test(text) ? text : `${text}.`);

const sentencesOf = (text: string): string[] => text.split(SENTENCE_BREAK).map((piece) => piece.trim());

/**
 * The sentences in a reply. Unless `finished`, the reply is still arriving:
 * its last line may still grow, and a sentence that has not visibly ended is
 * held back.
 */
export function speakableSentences(markdown: string, finished: boolean): string[] {
  const lines = markdown.split('\n');
  const growing = finished ? null : (lines.pop() ?? '');

  const blocks: string[] = [];
  let paragraph: string[] = [];
  let fence: string | null = null;
  const endParagraph = (): void => {
    if (paragraph.length > 0) blocks.push(paragraph.join(' '));
    paragraph = [];
  };

  for (const raw of lines) {
    const mark = FENCE.exec(raw);
    if (fence !== null) {
      if (mark && mark[1]!.startsWith(fence[0]!) && mark[1]!.length >= fence.length) fence = null;
      continue;
    }
    if (mark) {
      endParagraph();
      fence = mark[1]!;
      continue;
    }
    const line = raw.replace(/^\s{0,3}(?:>\s?)+/, '');
    if (line.trim() === '' || RULE.test(line) || TABLE_DIVIDER.test(line)) {
      endParagraph();
      continue;
    }
    const heading = HEADING.exec(line);
    const row = TABLE_ROW.exec(line);
    const item = LIST_ITEM.exec(line);
    if (heading || row || item) {
      endParagraph();
      const text = heading
        ? inline(heading[1]!, false)
        : row
          ? row[1]!
              .split('|')
              .map((cell) => inline(cell, false))
              .filter(Boolean)
              .join(', ')
          : inline(item![1]!, false);
      blocks.push(text);
      continue;
    }
    paragraph.push(inline(line, false));
  }

  // Inside a code block that has not closed yet there is nothing more to say.
  let open = '';
  if (growing !== null && fence === null) {
    const line = growing.replace(/^\s{0,3}(?:>\s?)+/, '');
    const own = HEADING.exec(line) ?? LIST_ITEM.exec(line);
    // A line starting a block of its own ends the paragraph before it.
    if (own || TABLE_ROW.test(line)) endParagraph();
    // A line that may yet become a code fence or a table row waits until it is whole.
    const tail = /^\s*[`~|]/.test(line) ? '' : inline(own ? own[1]! : line, true);
    open = [...paragraph, tail].filter(Boolean).join(' ');
  } else {
    endParagraph();
  }

  const sentences = blocks.flatMap((block) => sentencesOf(close(block)));
  if (open !== '') {
    const pieces = sentencesOf(open);
    // The last piece may still be part way through, unless space has followed its full stop.
    if (!/[.!?…]["'”’)\]]*\s+$/.test(markdown)) pieces.pop();
    sentences.push(...pieces);
  }
  return sentences.filter((sentence) => WORTH_SAYING.test(sentence));
}

/**
 * Takes a reply in the pieces it streams in and hands out each sentence once,
 * as soon as it is complete.
 */
export class SentenceStream {
  private text = '';
  private given = 0;

  /** Adds the next piece and returns the sentences it completed. */
  push(piece: string): string[] {
    this.text += piece;
    return this.take(false);
  }

  /** The reply is over: returns whatever was held back, and starts afresh. */
  finish(): string[] {
    const rest = this.take(true);
    this.reset();
    return rest;
  }

  reset(): void {
    this.text = '';
    this.given = 0;
  }

  private take(finished: boolean): string[] {
    const all = speakableSentences(this.text, finished);
    const fresh = all.slice(this.given);
    this.given = Math.max(this.given, all.length);
    return fresh;
  }
}
