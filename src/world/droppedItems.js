// Items the walker has thrown out of their bag. A dropped item becomes a small
// model on the ground where it landed: any walker in the county may pick it up,
// and the county clears it an hour after it landed. The network side lives in
// main.js / the server; this module only owns the models, the list and the
// expiry clock.
import { BoxGeometry, Group, Mesh } from 'three';
import { buildEpipen, buildOilCanister } from './vehicles.js';

/** How long a drop may sit on the ground before it is cleared. */
export const DROP_LIFETIME_MS = 60 * 60 * 1000;

export class DroppedItems {
  constructor({ scene, materials }) {
    this.materials = materials;
    // The root hangs off the scene, not off the streamed world: a drop must
    // still be there when the walker comes back, whichever chunks loaded.
    this.root = new Group();
    this.root.name = 'dropped-items';
    scene.add(this.root);
    // id → { id, item, x, y, z, bornAt, group }.
    this.items = new Map();
  }

  /** A small model for whatever was dropped. */
  static model(item, materials) {
    if (item?.key === 'oilcan') return buildOilCanister(materials);
    if (item?.key === 'epipen') return buildEpipen(materials);
    // Anything else yet to gain a model of its own lands as a small crate.
    const g = new Group();
    const crate = new Mesh(new BoxGeometry(0.42, 0.3, 0.42), materials.porchWood);
    crate.position.y = 0.15;
    crate.castShadow = true;
    g.add(crate);
    return g;
  }

  /**
   * Puts an item on the ground. `id` and `bornAt` come from whoever dropped
   * it — the local walker or a remote relay — so both paths agree on identity.
   */
  drop(item, x, y, z, { id = null, bornAt = Date.now() } = {}) {
    const dropId = id ?? `d${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
    const existing = this.items.get(dropId);
    if (existing) return existing;
    const group = DroppedItems.model(item, this.materials);
    group.position.set(x, y, z);
    group.rotation.y = Math.random() * Math.PI * 2;
    this.root.add(group);
    const record = {
      id: dropId,
      item: { ...item, count: 1 },
      x,
      y,
      z,
      bornAt: Number(bornAt) || Date.now(),
      group,
    };
    this.items.set(dropId, record);
    return record;
  }

  /** The nearest drop within `maxDistance`, for the pick-up prompt. */
  getNearest(position, maxDistance = 2.2) {
    let best = null;
    let bestDistance = maxDistance;
    for (const record of this.items.values()) {
      const distance = Math.hypot(position.x - record.x, position.z - record.z);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = record;
      }
    }
    return best;
  }

  remove(target) {
    return this.removeById(typeof target === 'string' ? target : target?.id);
  }

  removeById(id) {
    if (!id) return false;
    const record = this.items.get(id);
    if (!record) return false;
    this.items.delete(id);
    if (record.group.parent) record.group.parent.remove(record.group);
    // The materials are shared; the geometry was built for this drop alone.
    record.group.traverse((object) => {
      if (object.isMesh) object.geometry.dispose();
    });
    return true;
  }

  /** Adopts a drop the server relayed (or the welcome list carried). */
  applyRemote(message) {
    if (!message || !message.id || !message.item || typeof message.item !== 'object') return null;
    const x = Number(message.x);
    const y = Number(message.y);
    const z = Number(message.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    return this.drop({ ...message.item, count: 1 }, x, Number.isFinite(y) ? y : 0, z, {
      id: message.id,
      bornAt: message.bornAt,
    });
  }

  /** Adopts everything the server says the county is currently holding. */
  applyServerList(list) {
    if (!Array.isArray(list)) return;
    for (const message of list) {
      if (!message?.id || this.items.has(message.id)) continue;
      this.applyRemote(message);
    }
    // Missing entries are not pruned: a peer that picked something up a moment
    // ago has already told us, and pruning would eat the walker's own drops
    // (the same-network rule keeps those out of the welcome list).
  }

  /** Clears whatever has sat on the ground for an hour. Everything a walker
   *  threw away runs on this clock, whatever it is and wherever it came from. */
  update() {
    const now = Date.now();
    for (const [id, record] of this.items) {
      if (now - record.bornAt > DROP_LIFETIME_MS) this.removeById(id);
    }
  }

  dispose() {
    for (const record of [...this.items.values()]) this.removeById(record.id);
    this.scene?.remove?.(this.root);
  }
}
