import { eq } from 'drizzle-orm';
import type { Capability, CapabilityId, CapabilityState } from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import type { Clock } from '../ports';
import { CAPABILITIES, capabilityInfo } from './capabilities';

const PAUSED_KEY = 'agent.paused';

/**
 * The access-control list: which capabilities are off, ask or auto, and
 * whether the agent is paused altogether.
 *
 * Only client API handlers write here. No tool has a reference to this
 * object's setters, so the agent cannot alter its own permissions.
 */
export class AclStore {
  readonly #db: Db;
  readonly #clock: Clock;

  constructor(db: Db, clock: Clock) {
    this.#db = db;
    this.#clock = clock;
    this.#seedDefaults();
  }

  state(id: CapabilityId): CapabilityState {
    const row = this.#db
      .select({ state: schema.capabilities.state })
      .from(schema.capabilities)
      .where(eq(schema.capabilities.id, id))
      .get();
    // A capability with no stored state is treated as off: default deny.
    return row?.state ?? 'off';
  }

  list(): Capability[] {
    return CAPABILITIES.map((info) => this.#describe(info.id));
  }

  setState(id: CapabilityId, state: CapabilityState): Capability {
    capabilityInfo(id);
    const updatedAt = this.#clock.now().toISOString();
    this.#db
      .insert(schema.capabilities)
      .values({ id, state, updatedAt })
      .onConflictDoUpdate({ target: schema.capabilities.id, set: { state, updatedAt } })
      .run();
    return this.#describe(id);
  }

  paused(): boolean {
    const row = this.#db
      .select({ value: schema.settings.value })
      .from(schema.settings)
      .where(eq(schema.settings.key, PAUSED_KEY))
      .get();
    return row?.value === 'true';
  }

  setPaused(paused: boolean): void {
    const updatedAt = this.#clock.now().toISOString();
    const value = paused ? 'true' : 'false';
    this.#db
      .insert(schema.settings)
      .values({ key: PAUSED_KEY, value, updatedAt })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value, updatedAt } })
      .run();
  }

  #describe(id: CapabilityId): Capability {
    const info = capabilityInfo(id);
    return {
      id,
      group: info.group,
      label: info.label,
      description: info.description,
      risk: info.risk,
      state: this.state(id),
    };
  }

  /** Gives new capabilities their default state without touching existing choices. */
  #seedDefaults(): void {
    const updatedAt = this.#clock.now().toISOString();
    for (const info of CAPABILITIES) {
      this.#db
        .insert(schema.capabilities)
        .values({ id: info.id, state: info.defaultState, updatedAt })
        .onConflictDoNothing()
        .run();
    }
  }
}
