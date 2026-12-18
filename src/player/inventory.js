// What the walker is carrying.
//
// One bag, measured in kilograms rather than in slots: every item has a weight
// and the total is capped. It is a plain value object — no Three.js, no DOM —
// so the rules can be tested on their own and so the server can vet a payload
// with the same code the client uses.
import { BARREL_WEIGHT, INVENTORY_MAX_WEIGHT } from '../core/constants.js';

/** The catalogue. Everything that can sit in a bag is named here, with a weight. */
export const ITEMS = {
  barrel_empty: { name: '空油桶', weight: BARREL_WEIGHT },
  barrel_full: { name: '满油桶', weight: BARREL_WEIGHT },
};

export function weightOf(item) {
  return ITEMS[item]?.weight ?? 0;
}

export const emptyInventory = () => ({ barrel_empty: 0, barrel_full: 0 });

/** Total carried weight, in kilograms. */
export function totalWeight(inventory) {
  let total = 0;
  for (const key of Object.keys(inventory ?? {})) total += weightOf(key) * (inventory[key] || 0);
  return total;
}

/** How much more fits, in kilograms. */
export function roomLeft(inventory, limit = INVENTORY_MAX_WEIGHT) {
  return Math.max(0, limit - totalWeight(inventory));
}

export function canCarry(inventory, item, count = 1, limit = INVENTORY_MAX_WEIGHT) {
  return weightOf(item) * count <= roomLeft(inventory, limit);
}

export function addItem(inventory, item, count = 1, limit = INVENTORY_MAX_WEIGHT) {
  if (!(item in ITEMS) || count <= 0) return 0;
  if (!canCarry(inventory, item, count, limit)) return 0;
  inventory[item] = (inventory[item] ?? 0) + count;
  return count;
}

export function removeItem(inventory, item, count = 1) {
  const have = inventory?.[item] ?? 0;
  const taken = Math.min(have, Math.max(0, count));
  if (have - taken <= 0) delete inventory[item];
  else inventory[item] = have - taken;
  return taken;
}

/**
 * A bag as the network/localsStorage may have sent it: unknown keys dropped,
 * counts made into small whole numbers, and anything over the cap refused
 * rather than trimmed part-way (a bag that silently loses a drum is worse than
 * a bag that says "no").
 */
export function sanitizeInventory(raw) {
  const clean = emptyInventory();
  if (!raw || typeof raw !== 'object') return clean;
  let total = 0;
  for (const key of Object.keys(ITEMS)) {
    const value = Number(raw[key]);
    const count = Number.isFinite(value) ? Math.max(0, Math.min(999, Math.floor(value))) : 0;
    const weight = count * ITEMS[key].weight;
    if (total + weight > INVENTORY_MAX_WEIGHT) continue;
    if (count > 0) {
      clean[key] = count;
      total += weight;
    }
  }
  return clean;
}
