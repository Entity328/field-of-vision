// The adrenaline pen: a one-off GLB (per-vertex colours, no textures) loaded
// once and then cloned by whoever needs a copy — the shop floors, dropped
// items, and the gloved hand during an injection. Loading happens once per
// page: a failed fetch resolves to null and every caller falls back to the
// hand-built box model in vehicles.js.
import { Box3, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

let cached = null;
let pending = null;

// The authored pen is 6 units long (x), 0.9 tall: a real pen is ~15 cm long,
// so one model unit ≈ 2.5 cm. This scale turns the whole pen into ~15 cm.
const MODEL_SCALE = 0.025;
// The needle sits at −x of the authored model: after scaling, the pen spans
// about ±7.5 cm. Callers get a group whose origin is the pen's centre.
const MODEL_HALF = 6 * MODEL_SCALE * 0.5;

/** Loads the GLB once; resolves to a Group or null (callers keep a fallback). */
export function loadEpipenGLB() {
  if (cached) return Promise.resolve(cached);
  if (pending) return pending;
  pending = new Promise((resolve) => {
    try {
      new GLTFLoader().load(
        'models/epinephrine.glb',
        (gltf) => {
          const model = gltf.scene;
          model.scale.setScalar(MODEL_SCALE);
          model.updateMatrixWorld(true);
          // Recentre on the bounding box: the authored origin is at one end.
          const box = new Box3().setFromObject(model);
          const centre = box.getCenter(new Vector3());
          model.position.sub(centre.multiplyScalar(1));
          cached = model;
          resolve(cached);
        },
        undefined,
        () => resolve(null),
      );
    } catch {
      resolve(null);
    }
  });
  return pending;
}

/**
 * A copy for one pickup/shop/hand. Resolves to null when the GLB is missing,
 * so the caller can keep its box-model fallback.
 */
export async function cloneEpipenModel() {
  const model = await loadEpipenGLB();
  return model ? model.clone(true) : null;
}

/** How long the scaled pen is, for callers that lay it flat on a floor. */
export const EPIPEN_MODEL_HALF = MODEL_HALF;
