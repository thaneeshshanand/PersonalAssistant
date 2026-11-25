// Scoring for the listening trial: how many words the model got wrong, and of
// which kind. Pure, so it is unit-tested (tests/unit/listen-score.test.ts).

/** Lower-case words, with punctuation gone. Digits and apostrophes stay. */
export const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ORDINALS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17,
  eighteenth: 18, nineteenth: 19, twentieth: 20, thirtieth: 30, fortieth: 40, fiftieth: 50, sixtieth: 60,
  seventieth: 70, eightieth: 80, ninetieth: 90,
};

/**
 * Words made comparable, so that the same thing written two ways is not
 * counted as a mistake: "9:45" and "nine forty five", "25th" and "twenty
 * fifth", "p.m." and "pm", "okay" and "ok", "Dr." and "doctor", "the eighth of
 * February" and "8 February", "four two seven one" and "4271", "to-do" and "todo". Numbers become
 * digits; a number of three or four digits written as a time ("945") is split
 * as a time is. A possessive's ending is dropped, so a name is the same word
 * with it and without.
 */
export function comparable(text: string): string[] {
  const raw = words(
    text
      .replace(/(\d)[:.](\d\d)\b/g, '$1 $2')
      .replace(/\b([ap])\.\s?m\b\.?/gi, '$1m')
      .replace(/(\d)(am|pm)\b/gi, '$1 $2')
      .replace(/\bsome time\b/gi, 'sometime')
      .replace(/\bto[- ]do(?:'?(s))?\b/gi, 'todo$1')
      .replace(/-/g, ' '),
  );
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const word = raw[i]!.replace(/'s$/, '').replace(/'/g, '');
    const next = raw[i + 1];
    if (word in TENS) {
      const unit = next === undefined ? -1 : UNITS.indexOf(next);
      const ordinal = next === undefined ? undefined : ORDINALS[next];
      if (unit > 0 && unit < 10) {
        out.push(String(TENS[word]! + unit));
        i += 1;
      } else if (ordinal !== undefined && ordinal < 10) {
        out.push(String(TENS[word]! + ordinal));
        i += 1;
      } else {
        out.push(String(TENS[word]));
      }
    } else if (UNITS.includes(word)) {
      out.push(String(UNITS.indexOf(word)));
    } else if (word in ORDINALS) {
      out.push(String(ORDINALS[word]));
    } else if (/^\d+(st|nd|rd|th)$/.test(word)) {
      out.push(word.replace(/\D+$/, ''));
    } else if (/^\d{3,4}$/.test(word) && Number(word.slice(-2)) < 60 && Number(word.slice(0, -2)) <= 12) {
      out.push(String(Number(word.slice(0, -2))), String(Number(word.slice(-2))));
    } else if (/^\d+$/.test(word)) {
      out.push(String(Number(word)));
    } else if (word === 'okay') {
      out.push('ok');
    } else if (word === 'dr') {
      out.push('doctor');
    } else if (word !== '') {
      out.push(word);
    }
  }
  const digit = (word: string | undefined): boolean => word !== undefined && /^\d+$/.test(word);
  const joined: string[] = [];
  for (let i = 0; i < out.length; i += 1) {
    // Three or more single digits in a row are one number read out digit by digit.
    let run = i;
    while (run < out.length && /^\d$/.test(out[run]!)) run += 1;
    if (run - i >= 3) {
      joined.push(out.slice(i, run).join(''));
      i = run - 1;
    } else if ((out[i] === '19' || out[i] === '20') && /^\d\d$/.test(out[i + 1] ?? '')) {
      // A year said in two halves: "twenty twenty six".
      joined.push(out[i]! + out[i + 1]!);
      i += 1;
    } else {
      joined.push(out[i]!);
    }
  }
  // A date is the same with and without "the" and "of" around its day.
  return joined.filter((word, i) => !(word === 'the' && digit(joined[i + 1])) && !(word === 'of' && digit(joined[i - 1])));
}

export type Slip =
  | { kind: 'wrong'; said: string; heard: string; name: boolean; edge: boolean }
  | { kind: 'missing'; said: string; name: boolean; edge: boolean }
  | { kind: 'extra'; heard: string };

export interface Score {
  /** Words in what was said. */
  words: number;
  /** Names in what was said. */
  names: number;
  slips: Slip[];
}

/**
 * Compares what was said with what was heard, word by word, by the fewest
 * changes that turn one into the other. `names` are the words that count as
 * names. A slip is at the edge when it is the first or last word said: where
 * a stretch cut too tight loses a syllable.
 */
export function score(said: string, heard: string, names: readonly string[] = []): Score {
  const a = comparable(said);
  const b = comparable(heard);
  const isName = new Set(names.flatMap((name) => comparable(name)));
  // cost[i][j]: fewest changes turning the first i words said into the first j heard.
  const cost: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      cost[i]![j] = Math.min(
        cost[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
        cost[i - 1]![j]! + 1,
        cost[i]![j - 1]! + 1,
      );
    }
  }
  const slips: Slip[] = [];
  let i = a.length;
  let j = b.length;
  while (i > 0 || j > 0) {
    const edge = i === 1 || i === a.length;
    if (i > 0 && j > 0 && cost[i]![j] === cost[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)) {
      if (a[i - 1] !== b[j - 1]) {
        slips.push({ kind: 'wrong', said: a[i - 1]!, heard: b[j - 1]!, name: isName.has(a[i - 1]!), edge });
      }
      i -= 1;
      j -= 1;
    } else if (i > 0 && cost[i]![j] === cost[i - 1]![j]! + 1) {
      slips.push({ kind: 'missing', said: a[i - 1]!, name: isName.has(a[i - 1]!), edge });
      i -= 1;
    } else {
      slips.push({ kind: 'extra', heard: b[j - 1]! });
      j -= 1;
    }
  }
  slips.reverse();
  return { words: a.length, names: a.filter((word) => isName.has(word)).length, slips };
}

export interface Totals {
  words: number;
  names: number;
  wrong: number;
  /** Of the words wrong or missing, how many were names. */
  namesWrong: number;
  /** Ordinary words heard as something else. */
  ordinaryWrong: number;
  /** Words said that were not heard at all. */
  missing: number;
  /** Of the words wrong or missing, how many were the first or last word said. */
  atEdge: number;
  /** Words heard that were never said. */
  extra: number;
}

export function total(scores: readonly Score[]): Totals {
  const totals: Totals = { words: 0, names: 0, wrong: 0, namesWrong: 0, ordinaryWrong: 0, missing: 0, atEdge: 0, extra: 0 };
  for (const each of scores) {
    totals.words += each.words;
    totals.names += each.names;
    for (const slip of each.slips) {
      totals.wrong += 1;
      if (slip.kind === 'extra') {
        totals.extra += 1;
        continue;
      }
      if (slip.name) totals.namesWrong += 1;
      else if (slip.kind === 'wrong') totals.ordinaryWrong += 1;
      if (slip.kind === 'missing') totals.missing += 1;
      if (slip.edge) totals.atEdge += 1;
    }
  }
  return totals;
}

/**
 * A line of the set: the sentence as it is read aloud, and the names in it.
 * In the file a name is written in braces, "Call {Priya} at noon".
 */
export function parseLine(line: string): { text: string; names: string[] } {
  const names: string[] = [];
  const text = line.replace(/\{([^{}]+)\}/g, (_all, name: string) => {
    names.push(name);
    return name;
  });
  return { text: text.trim(), names };
}
