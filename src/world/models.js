// Loading a player's uploaded .glb.
//
// The file is whatever somebody exported from Blender: unknown units, unknown
// origin, often lying on its side. Everything here exists to turn that into "a
// figure standing on y = 0, roughly as tall as a person, facing +Z".
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Box3, Group, Mesh, SkinnedMesh, Vector3 } from 'three';

const loader = new GLTFLoader();

// url -> Promise<Group> holding the *template*. Each player gets a clone, so a
// county full of the same model still uploads and parses it once.
const templates = new Map();

const TARGET_HEIGHT = 1.75;

/** Where a player's model is served from, versioned so the URL never goes stale. */
export function modelUrl(accountId, version) {
  return `/skin/${accountId}.glb?v=${encodeURIComponent(version)}`;
}

/**
 * Fetches and normalises one model. Resolves to a template Group; rejects (and
 * the caller draws the default walker) if the file is missing or unparseable.
 */
export function loadModelTemplate(url) {
  if (templates.has(url)) return templates.get(url);
  const promise = new Promise((resolve, reject) => {
    loader.load(
      url,
      (gltf) => {
        try {
          resolve(normalise(gltf.scene));
        } catch (error) {
          reject(error);
        }
      },
      undefined,
      () => reject(new Error(`模型加载失败：${url}`)),
    );
  });
  // A failure is not cached: the next roster tick may bring a new version.
  promise.catch(() => templates.delete(url));
  templates.set(url, promise);
  return promise;
}

/** One player's copy of a model. Skinned meshes keep their skeleton as-is. */
export function instantiate(template) {
  const clone = template.clone(true);
  // Cloning a SkinnedMesh shares its skeleton, which is fine while nobody
  // animates it — these are posed statues, not characters.
  clone.traverse((object) => {
    if (object.isMesh || object.isSkinnedMesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });
  return clone;
}

/** Fits the model to a human height, puts its feet on y = 0 and centres x/z. */
function normalise(scene) {
  const holder = new Group();
  holder.add(scene);

  const box = new Box3().setFromObject(scene);
  const size = box.getSize(new Vector3());
  // A model with no geometry would divide by zero; refuse it instead.
  if (!Number.isFinite(size.y) || size.y <= 0.0001) {
    throw new Error('模型是空的');
  }

  const scale = TARGET_HEIGHT / size.y;
  scene.scale.setScalar(scale);
  scene.updateMatrixWorld(true);

  // Re-measure after scaling: the model's own origin may be anywhere.
  const fitted = new Box3().setFromObject(scene);
  const centre = fitted.getCenter(new Vector3());
  scene.position.x -= centre.x;
  scene.position.z -= centre.z;
  scene.position.y -= fitted.min.y;

  holder.traverse((object) => {
    if (object.isMesh || object.isSkinnedMesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
    // Materials from an arbitrary export may be single-sided or too shiny; the
    // county is flat-lit, so keep it matte and double-sided where needed.
    const materials = Array.isArray(object.material) ? object.material : object.material ? [object.material] : [];
    for (const material of materials) {
      material.side = 2; // DoubleSide
      if ('roughness' in material) material.roughness = Math.max(material.roughness, 0.55);
    }
  });

  return holder;
}

/** Triangle count of a template, for the HUD's "what did I just upload" line. */
export function countTriangles(object) {
  let triangles = 0;
  object.traverse((node) => {
    if (!node.isMesh && !node.isSkinnedMesh) return;
    const geometry = node.geometry;
    if (!geometry) return;
    if (geometry.index) triangles += geometry.index.count / 3;
    else if (geometry.attributes.position) triangles += geometry.attributes.position.count / 3;
  });
  return Math.round(triangles);
}

// Referenced so bundlers keep the import even when a build treeshakes hard.
export const MODEL_CLASSES = { Mesh, SkinnedMesh };
