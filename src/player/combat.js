// Health and the dagger: the rules, with no Three.js and no DOM, so the same
// numbers can be checked on their own and the server can use the same ones.
//
// A walker starts with 100 health. A dagger finds either the upper part of a
// character — anything above the hip line — or the rest, and takes 90 or 40
// off. At zero the walker dies and comes back at the spawn point with a full
// bar.

export const MAX_HEALTH = 100;

/** What one stab takes off, by the part it landed on. */
export const STAB_DAMAGE = { upper: 90, other: 40 };

/** How far a stab reaches, in metres, from the eye to the hit point. */
export const STAB_RANGE = 2.4;

/** Seconds between two stabs. */
export const STAB_COOLDOWN = 0.55;

/**
 * Where the upper body starts, as a share of the character's height: the
 * built-in walker's legs are 0.64 m of 1.775 m, so 0.36 of the height is the
 * hip line for any figure stood on its feet.
 */
export const UPPER_SPLIT = 0.36;

/** 'upper' when a hit `localY` metres above the feet is on the upper body. */
export function stabPart(localY, height = 1.775) {
  if (!Number.isFinite(localY) || !Number.isFinite(height) || height <= 0) return 'other';
  return localY >= height * UPPER_SPLIT ? 'upper' : 'other';
}

export function stabDamage(part) {
  return part === 'upper' ? STAB_DAMAGE.upper : STAB_DAMAGE.other;
}

/**
 * Applies one stab to a health value. Health never goes below zero, and the
 * result says whether that was the blow that killed the character.
 */
export function applyStab(health, part) {
  const before = Number.isFinite(health) ? Math.max(0, Math.min(MAX_HEALTH, health)) : MAX_HEALTH;
  const damage = stabDamage(part);
  const left = Math.max(0, before - damage);
  return { health: left, damage, dead: left <= 0 };
}

// The hotbar is a runtime reference model in Player: three slots, slot 0 the
// dagger and slots 1..2 referencing carried items from the bag. There is no
// fixed catalogue to keep in sync here — the dagger's name is the one constant.
export const DAGGER = 'dagger';
