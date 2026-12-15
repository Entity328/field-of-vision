// A mannequin of your own skin, so a walker can see what they are wearing
// without waiting for somebody else to log in.
//
// It is deliberately dumb: a static body placed a few metres in front of you,
// turning slowly, that owns nothing but its own meshes. It is not a player, it
// is not sent anywhere, and removing it disposes exactly what it created.
import { Group } from 'three';
import { buildSkin } from './skins/index.js';

const PREVIEW_DISTANCE = 3.2;

/**
 * Builds a preview and returns it, or null when the skin could not be built.
 * The body is placed `PREVIEW_DISTANCE` metres ahead of `origin` (a Vector3),
 * facing back at it, standing on whatever `groundAt` says is under it.
 */
export function createSkinPreview({ scene, skinId, origin, yaw, groundAt, tint = null }) {
  if (!scene || !origin) return null;
  // Forward for a yaw that follows the game's convention: (-sin, -cos).
  const forwardX = -Math.sin(yaw);
  const forwardZ = -Math.cos(yaw);
  const x = origin.x + forwardX * PREVIEW_DISTANCE;
  const z = origin.z + forwardZ * PREVIEW_DISTANCE;

  let built;
  try {
    built = buildSkin(skinId, { tint });
  } catch (error) {
    console.warn(`[skin] 预览失败：${error.message}`);
    return null;
  }

  const holder = new Group();
  holder.name = 'skin-preview';
  holder.add(built.object);
  holder.position.set(x, groundAt ? groundAt(x, z) : 0, z);
  // Face the walker, so the preview starts with its front toward the camera.
  holder.rotation.y = yaw + Math.PI;
  scene.add(holder);

  holder.userData.preview = {
    skinId: built.skin.id,
    name: built.skin.name,
    spin: 0,
    // The skin's own animation still runs inside the turning holder.
    animate(dt, elapsed) {
      holder.rotation.y += dt * 0.55;
      built.object.userData?.animate?.(dt, elapsed);
    },
    x,
    z,
  };
  return holder;
}

/** Removes a preview and frees exactly the resources it created. */
export function disposeSkinPreview(scene, holder) {
  if (!holder) return;
  scene.remove(holder);
  holder.traverse((object) => {
    if (!object.isMesh) return;
    object.geometry?.dispose?.();
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      material.map?.dispose?.();
      material.dispose?.();
    }
  });
}
