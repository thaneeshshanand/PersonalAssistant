import { eq } from 'drizzle-orm';
import {
  Effort as EffortSchema,
  Tier as TierSchema,
  type Effort,
  type ProviderInfo,
  type RoutingEntries,
  type RoutingTable,
  type Tier,
} from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import type { AgentEngine } from '../engines/engine';
import { listModels, proposeRouting, VENDORS, type ApiVendor, type Fetch } from '../engines/vendors';
import type { Clock, SecretStore } from '../ports';

/**
 * The model providers the assistant can use, and what the user has decided
 * about each: whether it is switched on, where it stands in the order they
 * are tried, and whether it may be sent calendar and file content.
 *
 * The list of providers is fixed in code. Nothing the agent does can add one,
 * switch one on or change what one may see: all of this is reachable from the
 * client API only.
 */

export const TIER_ORDER: readonly Tier[] = ['quick', 'standard', 'complex', 'deep'];
const ROUTING_KEY_PREFIX = 'routing.';
const PROVIDER_KEY_PREFIX = 'provider.';
const CHECK_ELSEWHERE_KEY = 'providers.check-elsewhere';
const MODEL_LIST_MAX_AGE_MS = 10 * 60_000;

export interface ProviderSpec {
  id: string;
  label: string;
  kind: ProviderInfo['kind'];
  engine: AgentEngine;
  /** For a provider reached with a key: which one it is, and where. */
  vendor?: ApiVendor | undefined;
  baseUrl?: string | undefined;
  /** Model names to offer when choosing by hand, for a provider that cannot be asked. */
  knownModels?: readonly string[] | undefined;
}

/** A provider that can take a turn right now. */
export interface Candidate {
  id: string;
  label: string;
  engine: AgentEngine;
  privateContent: boolean;
  table: RoutingTable;
}

/** Raised when the user asks for something that cannot be done; the message is for them. */
export class ProviderRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderRefused';
  }
}

interface Choices {
  enabled: boolean;
  privateContent: boolean;
  position: number;
}

/** The name a provider's key is stored under in the secret store. */
export function providerKeyName(id: string): string {
  return `provider.${id}.key`;
}

export interface ProviderRegistryOptions {
  db: Db;
  clock: Clock;
  secrets: SecretStore;
  specs: ProviderSpec[];
  fetch: Fetch;
  changed(): void;
}

export class ProviderRegistry {
  readonly #options: ProviderRegistryOptions;
  readonly #specs = new Map<string, ProviderSpec>();
  readonly #choices = new Map<string, Choices>();
  readonly #hasKey = new Map<string, boolean>();
  readonly #models = new Map<string, { at: number; ids: string[] }>();

  constructor(options: ProviderRegistryOptions) {
    this.#options = options;
    options.specs.forEach((spec, index) => {
      if (this.#specs.has(spec.id)) throw new Error(`Duplicate provider "${spec.id}"`);
      this.#specs.set(spec.id, spec);
      // A provider that needs no key is what the assistant has always used. One
      // that needs a key starts switched off and is sent nothing private until
      // the user says otherwise.
      const keyless = spec.kind !== 'api-key';
      this.#choices.set(spec.id, { enabled: keyless, privateContent: keyless, position: index });
    });
    for (const row of options.db.select().from(schema.settings).all()) {
      if (!row.key.startsWith(PROVIDER_KEY_PREFIX)) continue;
      const current = this.#choices.get(row.key.slice(PROVIDER_KEY_PREFIX.length));
      if (!current) continue;
      try {
        const stored = JSON.parse(row.value) as Partial<Choices>;
        if (typeof stored.enabled === 'boolean') current.enabled = stored.enabled;
        if (typeof stored.privateContent === 'boolean') current.privateContent = stored.privateContent;
        if (typeof stored.position === 'number') current.position = stored.position;
      } catch {
        // An unreadable entry leaves the defaults in place.
      }
    }
  }

  /** Finds out which providers have a key stored. Call once before use. */
  async load(): Promise<void> {
    for (const spec of this.#specs.values()) {
      if (spec.kind !== 'api-key') continue;
      const key = await this.#options.secrets.get(providerKeyName(spec.id));
      this.#hasKey.set(spec.id, key !== null && key !== '');
    }
  }

  /** The provider that needs no key: what `system.status` reports as the engine. */
  builtIn(): string {
    return [...this.#specs.values()].find((spec) => spec.kind !== 'api-key')?.id ?? 'none';
  }

  list(): ProviderInfo[] {
    return this.#ordered().map((spec) => this.#info(spec));
  }

  info(id: string): ProviderInfo {
    return this.#info(this.#spec(id));
  }

  label(id: string): string {
    return this.#specs.get(id)?.label ?? id;
  }

  /**
   * The providers that could take a turn now, in the order they are tried.
   * `needPrivate` leaves out those that may not be sent calendar and file
   * content; `only` narrows the list to one the user picked.
   */
  candidates(filter: { only?: string | undefined; needPrivate?: boolean | undefined } = {}): Candidate[] {
    const found: Candidate[] = [];
    for (const spec of this.#ordered()) {
      if (filter.only !== undefined && spec.id !== filter.only) continue;
      const choices = this.#choices.get(spec.id)!;
      if (!choices.enabled || this.#problem(spec) !== null) continue;
      if (filter.needPrivate && !choices.privateContent) continue;
      const table = this.table(spec.id);
      if (table === null) continue;
      found.push({ id: spec.id, label: spec.label, engine: spec.engine, privateContent: choices.privateContent, table });
    }
    return found;
  }

  /** Why `candidates` came back empty, in words for the user. */
  whyNone(filter: { only?: string | undefined; needPrivate?: boolean | undefined } = {}): string {
    if (filter.only !== undefined) {
      const spec = this.#specs.get(filter.only);
      if (!spec) return 'That model provider does not exist.';
      const info = this.#info(spec);
      if (!info.enabled) return `${spec.label} is switched off. Switch it on under Permissions.`;
      if (info.problem !== null) return `${spec.label} is not ready: ${info.problem}`;
      if (filter.needPrivate && !info.privateContent) {
        return `${spec.label} is not allowed to see calendar and file content, which this conversation contains. Allow it under Permissions, start a new chat, or let another provider answer.`;
      }
    }
    if (this.candidates().length === 0) {
      return 'No model provider is ready. Switch one on under Permissions, or connect one in Settings.';
    }
    return 'No model provider that may see calendar and file content is ready, and this needs one. Allow one under Permissions.';
  }

  update(id: string, change: { enabled?: boolean | undefined; privateContent?: boolean | undefined }): ProviderInfo {
    const spec = this.#spec(id);
    const choices = this.#choices.get(id)!;
    if (change.enabled === true && spec.kind === 'api-key' && !this.#hasKey.get(id)) {
      throw new ProviderRefused(`Save a key for ${spec.label} in Settings first.`);
    }
    if (change.enabled !== undefined) choices.enabled = change.enabled;
    if (change.privateContent !== undefined) choices.privateContent = change.privateContent;
    this.#save(id);
    this.#options.changed();
    return this.#info(spec);
  }

  move(id: string, direction: 'up' | 'down'): ProviderInfo[] {
    const order = this.#ordered().map((spec) => spec.id);
    const from = order.indexOf(this.#spec(id).id);
    const to = direction === 'up' ? from - 1 : from + 1;
    if (to >= 0 && to < order.length) {
      [order[from], order[to]] = [order[to]!, order[from]!];
      order.forEach((providerId, position) => {
        this.#choices.get(providerId)!.position = position;
        this.#save(providerId);
      });
      this.#options.changed();
    }
    return this.list();
  }

  /**
   * Checks a key by asking the provider what it offers, then stores it,
   * switches the provider on and fills in a model for each tier that has
   * none. A key that the provider does not accept is not stored.
   */
  async setKey(id: string, key: string): Promise<ProviderInfo> {
    const spec = this.#spec(id);
    if (spec.kind !== 'api-key' || spec.vendor === undefined) {
      throw new ProviderRefused(`${spec.label} does not use an API key.`);
    }
    const models = await listModels({ vendor: spec.vendor, baseUrl: this.#baseUrl(spec), key, fetch: this.#options.fetch });
    await this.#options.secrets.set(providerKeyName(id), key);
    this.#hasKey.set(id, true);
    this.#models.set(id, { at: this.#options.clock.now().getTime(), ids: models.map((model) => model.id) });

    const existing = this.entries(id);
    const proposed = proposeRouting(spec.vendor, models);
    for (const tier of TIER_ORDER) {
      const entry = proposed[tier];
      if (existing[tier] === undefined && entry !== undefined) this.#storeRoute(id, tier, entry.model, entry.effort);
    }
    this.#choices.get(id)!.enabled = true;
    this.#save(id);
    this.#options.changed();
    return this.#info(spec);
  }

  async clearKey(id: string): Promise<ProviderInfo> {
    const spec = this.#spec(id);
    if (spec.kind !== 'api-key') throw new ProviderRefused(`${spec.label} does not use an API key.`);
    await this.#options.secrets.delete(providerKeyName(id));
    this.#hasKey.set(id, false);
    this.#models.delete(id);
    this.#choices.get(id)!.enabled = false;
    this.#save(id);
    this.#options.changed();
    return this.#info(spec);
  }

  /** The model names to offer when choosing by hand. Empty when the provider cannot be asked. */
  async models(id: string): Promise<string[]> {
    const spec = this.#spec(id);
    if (spec.kind !== 'api-key' || spec.vendor === undefined) return [...(spec.knownModels ?? [])];
    const cached = this.#models.get(id);
    const now = this.#options.clock.now().getTime();
    if (cached && now - cached.at < MODEL_LIST_MAX_AGE_MS) return cached.ids;
    const key = await this.#options.secrets.get(providerKeyName(id));
    if (!key) return [];
    const models = await listModels({ vendor: spec.vendor, baseUrl: this.#baseUrl(spec), key, fetch: this.#options.fetch });
    const ids = models.map((model) => model.id);
    this.#models.set(id, { at: now, ids });
    return ids;
  }

  // --- Which model each tier uses, per provider ---------------------------

  /** The provider's defaults with the user's changes on top. A tier may be missing. */
  entries(id: string): RoutingEntries {
    const spec = this.#spec(id);
    const entries: RoutingEntries = { ...(spec.engine.defaultRouting ?? {}) };
    const prefix = `${ROUTING_KEY_PREFIX}${id}.`;
    for (const row of this.#options.db.select().from(schema.settings).all()) {
      if (!row.key.startsWith(prefix)) continue;
      const tier = TierSchema.safeParse(row.key.slice(prefix.length));
      if (!tier.success) continue;
      try {
        const value = JSON.parse(row.value) as { model?: unknown; effort?: unknown };
        const effort = EffortSchema.safeParse(value.effort);
        if (typeof value.model === 'string' && value.model !== '' && effort.success) {
          entries[tier.data] = { model: value.model, effort: effort.data };
        }
      } catch {
        // An unreadable entry falls back to the default for that tier.
      }
    }
    return entries;
  }

  /** The full table, or null while any tier has no model. */
  table(id: string): RoutingTable | null {
    const entries = this.entries(id);
    return TIER_ORDER.every((tier) => entries[tier] !== undefined) ? (entries as RoutingTable) : null;
  }

  setRoute(id: string, tier: Tier, model: string, effort: Effort): RoutingEntries {
    this.#spec(id);
    this.#storeRoute(id, tier, model, effort);
    this.#options.changed();
    return this.entries(id);
  }

  /**
   * Forgets the user's choices. A provider with defaults of its own goes back
   * to them; one reached with a key is asked what it offers and given a
   * fresh suggestion.
   */
  async resetRoutes(id: string): Promise<RoutingEntries> {
    const spec = this.#spec(id);
    let proposed: ReturnType<typeof proposeRouting> = {};
    if (spec.kind === 'api-key' && spec.vendor !== undefined) {
      const key = await this.#options.secrets.get(providerKeyName(id));
      if (!key) throw new ProviderRefused(`Save a key for ${spec.label} first.`);
      const models = await listModels({ vendor: spec.vendor, baseUrl: this.#baseUrl(spec), key, fetch: this.#options.fetch });
      this.#models.set(id, { at: this.#options.clock.now().getTime(), ids: models.map((model) => model.id) });
      proposed = proposeRouting(spec.vendor, models);
    }
    for (const tier of TIER_ORDER) {
      this.#options.db.delete(schema.settings).where(eq(schema.settings.key, `${ROUTING_KEY_PREFIX}${id}.${tier}`)).run();
      const entry = proposed[tier];
      if (entry !== undefined) this.#storeRoute(id, tier, entry.model, entry.effort);
    }
    this.#options.changed();
    return this.entries(id);
  }

  // --- The independent check ----------------------------------------------

  /** Whether the check on risky actions goes to a different provider when one is ready. */
  checkElsewhere(): boolean {
    const row = this.#options.db.select().from(schema.settings).where(eq(schema.settings.key, CHECK_ELSEWHERE_KEY)).get();
    return row === undefined ? true : row.value !== 'false';
  }

  setCheckElsewhere(enabled: boolean): boolean {
    this.#write(CHECK_ELSEWHERE_KEY, JSON.stringify(enabled));
    this.#options.changed();
    return enabled;
  }

  // --- Internals -----------------------------------------------------------

  #spec(id: string): ProviderSpec {
    const spec = this.#specs.get(id);
    if (!spec) throw new ProviderRefused('That model provider does not exist.');
    return spec;
  }

  #ordered(): ProviderSpec[] {
    return [...this.#specs.values()].sort(
      (a, b) => this.#choices.get(a.id)!.position - this.#choices.get(b.id)!.position,
    );
  }

  #baseUrl(spec: ProviderSpec): string {
    return spec.baseUrl ?? VENDORS[spec.vendor!].baseUrl;
  }

  /** What a switched-on provider still lacks, or null when it can be used. */
  #problem(spec: ProviderSpec): string | null {
    if (spec.kind === 'api-key' && !this.#hasKey.get(spec.id)) return 'No key is saved.';
    if (this.table(spec.id) === null) return 'Choose a model for every level in Settings.';
    return null;
  }

  #info(spec: ProviderSpec): ProviderInfo {
    const choices = this.#choices.get(spec.id)!;
    const problem = this.#problem(spec);
    return {
      id: spec.id,
      label: spec.label,
      kind: spec.kind,
      hasKey: this.#hasKey.get(spec.id) ?? false,
      enabled: choices.enabled,
      privateContent: choices.privateContent,
      ready: choices.enabled && problem === null,
      problem: choices.enabled || spec.kind === 'api-key' ? problem : null,
    };
  }

  #save(id: string): void {
    this.#write(`${PROVIDER_KEY_PREFIX}${id}`, JSON.stringify(this.#choices.get(id)));
  }

  #storeRoute(id: string, tier: Tier, model: string, effort: Effort): void {
    this.#write(`${ROUTING_KEY_PREFIX}${id}.${tier}`, JSON.stringify({ model, effort }));
  }

  #write(key: string, value: string): void {
    const updatedAt = this.#options.clock.now().toISOString();
    this.#options.db
      .insert(schema.settings)
      .values({ key, value, updatedAt })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value, updatedAt } })
      .run();
  }
}
