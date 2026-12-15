// The skin registry.
//
// A skin is a small, self-contained description of how one walker looks: an id,
// a display name, the height of its head (so the name plate sits above it), and
// a build function that returns a Group standing on y = 0.
//
// Everything that draws another player goes through `buildSkin()`, which means
// an unknown id — a skin this client does not have, or one with a typo — falls
// back to the default instead of leaving an invisible player on the road. That
// is the whole reason the registry is also the validation point: the id arrives
// from the network, so it can never be trusted to be one we know.
//
// See skin.md for how to write one, and skins/example.js for a template.
import { walkerSkin } from './walker.js';
import { catgirlSkin } from './catgirl.js';
import { exampleSkin } from './example.js';

/** The skin used when nobody says otherwise, and when an id is unknown. */
export const DEFAULT_SKIN_ID = 'walker';

const registry = new Map();

/**
 * Adds a skin. Called at module load by the skins in this folder; a custom skin
 * can register itself the same way before the world is created.
 */
export function registerSkin(skin) {
  if (!skin || typeof skin.id !== 'string' || typeof skin.build !== 'function') {
    throw new Error('皮肤必须有 id 和 build()');
  }
  if (!/^[a-z0-9_-]{1,32}$/.test(skin.id)) {
    throw new Error(`皮肤 id 只能用 a-z 0-9 _ -，长度 1-32：${skin.id}`);
  }
  registry.set(skin.id, {
    id: skin.id,
    name: skin.name ?? skin.id,
    author: skin.author ?? '',
    height: Number.isFinite(skin.height) ? skin.height : 2.1,
    build: skin.build,
  });
  return skin.id;
}

export function hasSkin(id) {
  return registry.has(id);
}

export function listSkins() {
  return [...registry.values()].map(({ id, name, author, height }) => ({ id, name, author, height }));
}

/**
 * Builds one walker. Unknown ids fall back to the default skin, so a player can
 * never end up invisible because of a skin this client has not got.
 */
export function buildSkin(id, context = {}) {
  const skin = registry.get(id) ?? registry.get(DEFAULT_SKIN_ID);
  return { skin, object: skin.build(context) };
}

/** The head height to hang a name plate above, for either a known or unknown id. */
export function skinHeight(id) {
  return (registry.get(id) ?? registry.get(DEFAULT_SKIN_ID)).height;
}

// The skins that ship with the county. A third-party skin only has to call
// registerSkin() with the same shape before the first player is drawn.
registerSkin(walkerSkin);
registerSkin(catgirlSkin);
registerSkin(exampleSkin);
