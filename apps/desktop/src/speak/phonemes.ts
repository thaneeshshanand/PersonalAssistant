import { phonemize } from 'phonemizer';

/**
 * Text to the phonemes the voice model reads, the way the model was trained:
 * written-out numbers, times and money, then eSpeak NG's phonemes with the
 * punctuation kept. Follows kokoro-js 1.2.1 (Apache-2.0), which the app does
 * not use because it fetches voices from the internet (D-108).
 */

export type Accent = 'american' | 'british';

/** The longest piece of text given to the model at once; it reads at most 510 tokens. */
export const PIECE_LIMIT = 300;

function splitNumber(match: string): string {
  if (match.includes('.')) return match;
  if (match.includes(':')) {
    const [h, m] = match.split(':').map(Number) as [number, number];
    if (m === 0) return `${h} o'clock`;
    if (m < 10) return `${h} oh ${m}`;
    return `${h} ${m}`;
  }
  const year = parseInt(match.slice(0, 4), 10);
  if (year < 1100 || year % 1000 < 10) return match;
  const left = match.slice(0, 2);
  const right = parseInt(match.slice(2, 4), 10);
  const suffix = match.endsWith('s') ? 's' : '';
  if (year % 1000 >= 100 && year % 1000 <= 999) {
    if (right === 0) return `${left} hundred${suffix}`;
    if (right < 10) return `${left} oh ${right}${suffix}`;
  }
  return `${left} ${right}${suffix}`;
}

function money(match: string): string {
  const bill = match[0] === '$' ? 'dollar' : 'pound';
  const amount = match.slice(1);
  if (isNaN(Number(amount))) return `${amount} ${bill}s`;
  if (!match.includes('.')) return `${amount} ${bill}${amount === '1' ? '' : 's'}`;
  const [whole = '', part = ''] = amount.split('.');
  const coins = parseInt(part.padEnd(2, '0'), 10);
  const coinName = match[0] === '$' ? (coins === 1 ? 'cent' : 'cents') : coins === 1 ? 'penny' : 'pence';
  return `${whole} ${bill}${whole === '1' ? '' : 's'} and ${coins} ${coinName}`;
}

function decimal(match: string): string {
  const [whole = '', part = ''] = match.split('.');
  return `${whole} point ${part.split('').join(' ')}`;
}

export function normalize(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/«/g, '“')
    .replace(/»/g, '”')
    .replace(/[“”]/g, '"')
    .replace(/\(/g, '«')
    .replace(/\)/g, '»')
    .replace(/、/g, ', ')
    .replace(/。/g, '. ')
    .replace(/！/g, '! ')
    .replace(/，/g, ', ')
    .replace(/：/g, ': ')
    .replace(/；/g, '; ')
    .replace(/？/g, '? ')
    .replace(/[^\S \n]/g, ' ')
    .replace(/  +/g, ' ')
    .replace(/(?<=\n) +(?=\n)/g, '')
    .replace(/\bD[Rr]\.(?= [A-Z])/g, 'Doctor')
    .replace(/\b(?:Mr\.|MR\.(?= [A-Z]))/g, 'Mister')
    .replace(/\b(?:Ms\.|MS\.(?= [A-Z]))/g, 'Miss')
    .replace(/\b(?:Mrs\.|MRS\.(?= [A-Z]))/g, 'Mrs')
    .replace(/\betc\.(?! [A-Z])/gi, 'etc')
    .replace(/\b(y)eah?\b/gi, "$1e'a")
    .replace(/\d*\.\d+|\b\d{4}s?\b|(?<!:)\b(?:[1-9]|1[0-2]):[0-5]\d\b(?!:)/g, splitNumber)
    .replace(/(?<=\d),(?=\d)/g, '')
    .replace(/[$£]\d+(?:\.\d+)?(?: hundred| thousand| (?:[bm]|tr)illion)*\b|[$£]\d+\.\d\d?\b/gi, money)
    .replace(/\d*\.\d+/g, decimal)
    .replace(/(?<=\d)-(?=\d)/g, ' to ')
    .replace(/(?<=\d)S/g, ' S')
    .replace(/(?<=[BCDFGHJ-NP-TV-Z])'?s\b/g, "'S")
    .replace(/(?<=X')S\b/g, 's')
    .replace(/(?:[A-Za-z]\.){2,} [a-z]/g, (m) => m.replace(/\./g, '-'))
    .replace(/(?<=[A-Z])\.(?=[A-Z])/gi, '-')
    .trim();
}

// Punctuation is kept as it is, so the model pauses and rises where the text does.
const PUNCTUATION = /(\s*[;:,.!?¡¿—…"«»“”(){}[\]]+\s*)+/g;

function sections(text: string): { punctuation: boolean; text: string }[] {
  const found: { punctuation: boolean; text: string }[] = [];
  let at = 0;
  for (const match of text.matchAll(PUNCTUATION)) {
    if (at < match.index) found.push({ punctuation: false, text: text.slice(at, match.index) });
    if (match[0].length > 0) found.push({ punctuation: true, text: match[0] });
    at = match.index + match[0].length;
  }
  if (at < text.length) found.push({ punctuation: false, text: text.slice(at) });
  return found;
}

export async function phonemes(text: string, accent: Accent): Promise<string> {
  const language = accent === 'american' ? 'en-us' : 'en';
  const parts = await Promise.all(
    sections(normalize(text)).map(async (part) =>
      part.punctuation ? part.text : (await phonemize(part.text, language)).join(' '),
    ),
  );
  let result = parts
    .join('')
    .replace(/kəkˈoːɹoʊ/g, 'kˈoʊkəɹoʊ')
    .replace(/kəkˈɔːɹəʊ/g, 'kˈəʊkəɹəʊ')
    .replace(/ʲ/g, 'j')
    .replace(/r/g, 'ɹ')
    .replace(/x/g, 'k')
    .replace(/ɬ/g, 'l')
    .replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, ' ')
    .replace(/ z(?=[;:,.!?¡¿—…"«»“” ]|$)/g, 'z');
  if (accent === 'american') result = result.replace(/(?<=nˈaɪn)ti(?!ː)/g, 'di');
  return result.trim();
}

/**
 * A sentence cut into pieces the model can read whole: at the last comma or
 * similar inside the limit if there is one, otherwise at the last space.
 */
export function pieces(sentence: string, limit = PIECE_LIMIT): string[] {
  const found: string[] = [];
  let rest = sentence.trim();
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    let cut = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(': '));
    if (cut < limit / 3) cut = window.lastIndexOf(' ');
    if (cut <= 0) cut = limit;
    else cut += 1;
    found.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest !== '') found.push(rest);
  return found;
}
