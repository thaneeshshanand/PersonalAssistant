import type { Effort, Tier } from '@assistant/protocol';

/**
 * The model providers that are reached with an API key, and the few facts
 * about each that the rest of the core needs: where it is, how a key is
 * presented, which models it offers and which of them suit each tier.
 */

export type ApiVendor = 'anthropic' | 'openai' | 'google';

export type Fetch = typeof fetch;

export const VENDORS: Record<ApiVendor, { name: string; baseUrl: string }> = {
  anthropic: { name: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1' },
  openai: { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  google: { name: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' },
};

const LIST_TIMEOUT_MS = 15_000;
const MAX_LIST_BYTES = 4 * 1024 * 1024;
const MAX_PAGES = 5;
/** A model name is shown on screen and stored, so only plain ones are kept. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

export interface ListedModel {
  id: string;
  /** When the provider says the model appeared, in milliseconds, if it says. */
  created: number | null;
}

/** Why a provider could not be used, in words that are safe to show. */
export class ProviderProblem extends Error {
  readonly kind: 'key' | 'unreachable' | 'other';

  constructor(kind: 'key' | 'unreachable' | 'other', message: string) {
    super(message);
    this.name = 'ProviderProblem';
    this.kind = kind;
  }
}

/**
 * A fetch that can only reach one provider. The libraries that speak to the
 * providers read addresses from environment variables when none is given;
 * every request here is checked against the address this app chose, and a
 * redirect is an error rather than something to follow with the key attached.
 */
export function pinnedFetch(baseUrl: string, inner: Fetch): Fetch {
  const allowed = new URL(baseUrl);
  const prefix = allowed.pathname.endsWith('/') ? allowed.pathname : `${allowed.pathname}/`;
  return async (input, init) => {
    const target = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (target.origin !== allowed.origin || !`${target.pathname}/`.startsWith(prefix)) {
      throw new Error('Refusing to send a model request to an unexpected address.');
    }
    return inner(input, { ...init, redirect: 'error' });
  };
}

function authHeaders(vendor: ApiVendor, key: string): Record<string, string> {
  if (vendor === 'anthropic') return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  if (vendor === 'google') return { 'x-goog-api-key': key };
  return { authorization: `Bearer ${key}` };
}

/**
 * Asks a provider which models this key can use. It doubles as the check
 * that a key works: nothing is sent but the key itself.
 */
export async function listModels(options: {
  vendor: ApiVendor;
  baseUrl: string;
  key: string;
  fetch: Fetch;
  signal?: AbortSignal | undefined;
}): Promise<ListedModel[]> {
  const { vendor, key } = options;
  const name = VENDORS[vendor].name;
  const base = options.baseUrl.replace(/\/$/, '');
  const send = pinnedFetch(base, options.fetch);
  const timeout = AbortSignal.timeout(LIST_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

  const models: ListedModel[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(`${base}/models`);
    if (vendor === 'anthropic') {
      url.searchParams.set('limit', '1000');
      if (cursor) url.searchParams.set('after_id', cursor);
    } else if (vendor === 'google') {
      url.searchParams.set('pageSize', '1000');
      if (cursor) url.searchParams.set('pageToken', cursor);
    }

    let response: Response;
    let text: string;
    try {
      response = await send(url, { headers: authHeaders(vendor, key), signal });
      text = await readLimited(response);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw new ProviderProblem('unreachable', `${name} could not be reached, so the key could not be checked.`);
    }
    // Gemini answers a bad key with 400 rather than 401.
    const rejected = response.status === 401 || response.status === 403 || (vendor === 'google' && response.status === 400);
    if (rejected) throw new ProviderProblem('key', `${name} did not accept that key.`);
    if (!response.ok) throw new ProviderProblem('other', `${name} answered with an error (${response.status}).`);

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new ProviderProblem('other', `${name} sent an answer that could not be read.`);
    }
    cursor = collect(vendor, body, models);
    if (cursor === null) break;
  }

  const seen = new Set<string>();
  return models.filter((model) => MODEL_ID.test(model.id) && !seen.has(model.id) && seen.add(model.id));
}

/** Adds one page of models to the list and returns where the next page starts, if there is one. */
function collect(vendor: ApiVendor, body: unknown, into: ListedModel[]): string | null {
  const record = (value: unknown): Record<string, unknown> =>
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const top = record(body);

  if (vendor === 'google') {
    for (const raw of Array.isArray(top['models']) ? top['models'] : []) {
      const item = record(raw);
      const methods = item['supportedGenerationMethods'];
      if (typeof item['name'] !== 'string') continue;
      if (Array.isArray(methods) && !methods.includes('generateContent')) continue;
      into.push({ id: item['name'].replace(/^models\//, ''), created: null });
    }
    return typeof top['nextPageToken'] === 'string' && top['nextPageToken'] !== '' ? top['nextPageToken'] : null;
  }

  const data = Array.isArray(top['data']) ? top['data'] : [];
  for (const raw of data) {
    const item = record(raw);
    if (typeof item['id'] !== 'string') continue;
    const created =
      typeof item['created'] === 'number'
        ? item['created'] * 1000
        : typeof item['created_at'] === 'string'
          ? Date.parse(item['created_at'])
          : NaN;
    into.push({ id: item['id'], created: Number.isFinite(created) ? created : null });
  }
  if (vendor === 'anthropic' && top['has_more'] === true && typeof top['last_id'] === 'string') return top['last_id'];
  return null;
}

async function readLimited(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_LIST_BYTES) {
      await reader.cancel();
      throw new Error('The answer was too large.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const TIER_EFFORT: Record<Tier, Effort> = { quick: 'low', standard: 'medium', complex: 'high', deep: 'xhigh' };

export type ProposedRouting = Partial<Record<Tier, { model: string; effort: Effort }>>;

/**
 * Suggests a model for each tier from what a provider says it offers: its
 * small model for quick requests, its middle one for everyday requests and
 * its largest for the rest. No model name is fixed in this app, so a new
 * generation is picked up the next time the list is read. A tier is left out
 * when nothing recognisable fits; the user then chooses from the list.
 */
export function proposeRouting(vendor: ApiVendor, models: readonly ListedModel[]): ProposedRouting {
  const sizes =
    vendor === 'anthropic' ? anthropicSizes(models) : vendor === 'openai' ? openaiSizes(models) : googleSizes(models);
  const small = sizes.small ?? sizes.middle ?? sizes.large;
  const middle = sizes.middle ?? sizes.large ?? sizes.small;
  const large = sizes.large ?? sizes.middle;
  const deep = sizes.deepest ?? large;

  const proposal: ProposedRouting = {};
  const put = (tier: Tier, model: string | undefined): void => {
    if (model !== undefined) proposal[tier] = { model, effort: TIER_EFFORT[tier] };
  };
  put('quick', small);
  put('standard', middle);
  put('complex', large);
  put('deep', deep);
  return proposal;
}

interface Sizes {
  small?: string | undefined;
  middle?: string | undefined;
  large?: string | undefined;
  /** A model above the large one, where the provider has one meant for the hardest work. */
  deepest?: string | undefined;
}

interface Ranked {
  id: string;
  /** Higher is newer. */
  version: number;
  /** Higher is preferred among equals: a plain name over a dated or preview one. */
  polish: number;
}

function best(candidates: Ranked[]): string | undefined {
  return [...candidates].sort((a, b) => b.version - a.version || b.polish - a.polish || (a.id < b.id ? 1 : -1))[0]?.id;
}

/** claude-<family>-<major>-<minor>, optionally followed by a date. */
function anthropicSizes(models: readonly ListedModel[]): Sizes {
  const families: Record<string, Ranked[]> = {};
  for (const { id } of models) {
    const match = id.match(/^claude-(haiku|sonnet|opus|fable)-(\d{1,2})(?:-(\d{1,2}))?(-\d{8})?$/);
    if (!match) continue;
    (families[match[1]!] ??= []).push({
      id,
      version: Number(match[2]) * 100 + Number(match[3] ?? 0),
      polish: match[4] ? 0 : 1,
    });
  }
  return {
    small: best(families['haiku'] ?? []),
    middle: best(families['sonnet'] ?? []),
    large: best(families['opus'] ?? []),
    deepest: best(families['fable'] ?? []),
  };
}

/** gpt-<version>, optionally followed by -nano or -mini. Anything else (audio, image, dated, pro) is left to the user. */
function openaiSizes(models: readonly ListedModel[]): Sizes {
  const sizes: Record<string, Ranked[]> = {};
  for (const { id } of models) {
    const match = id.match(/^gpt-(\d{1,2}(?:\.\d{1,2})?)(?:-(nano|mini))?$/);
    if (!match) continue;
    (sizes[match[2] ?? 'full'] ??= []).push({ id, version: Number(match[1]), polish: 1 });
  }
  return { small: best(sizes['nano'] ?? []), middle: best(sizes['mini'] ?? []), large: best(sizes['full'] ?? []) };
}

/** gemini-<version>-<flash-lite|flash|pro>, optionally a preview. A finished model is preferred to a preview. */
function googleSizes(models: readonly ListedModel[]): Sizes {
  const sizes: Record<string, { stable: Ranked[]; preview: Ranked[] }> = {};
  for (const { id } of models) {
    const match = id.match(/^gemini-(\d{1,2}(?:\.\d{1,2})?)-(flash-lite|flash|pro)(-preview)?$/);
    if (!match) continue;
    const bucket = (sizes[match[2]!] ??= { stable: [], preview: [] });
    (match[3] ? bucket.preview : bucket.stable).push({ id, version: Number(match[1]), polish: 1 });
  }
  const pick = (size: string): string | undefined => {
    const bucket = sizes[size];
    return bucket === undefined ? undefined : (best(bucket.stable) ?? best(bucket.preview));
  };
  return { small: pick('flash-lite'), middle: pick('flash'), large: pick('pro') };
}
