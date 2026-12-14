import { BoxGeometry, Group, Mesh, MeshStandardMaterial, PlaneGeometry } from 'three';
import { getRoutePlateTexture, getSignTexture } from '../core/textures.js';
import { hashInt } from '../core/random.js';
import { roadAngle } from './road.js';
import { SIGN_CONFIG } from './phrases.js';

export { SIGN_CONFIG };

/** The pool of sign copy currently in use (phrases.json can replace it). */
export function getSignPhrases() {
  return SIGN_CONFIG.phrases;
}

export function makeSignSite({ x, z, y, side, seed }) {
  const rng = hashInt(seed, Math.floor(x * 7), Math.floor(z * 7));
  const phrases = SIGN_CONFIG.phrases;
  const plates = SIGN_CONFIG.plates;
  const entry = phrases[rng % phrases.length];
  const plate = plates[Math.floor((rng >>> 8) % plates.length)];
  return {
    x,
    z,
    y,
    side,
    seed,
    ...entry,
    subtitle: `${entry.subtitle}  ·  ${plate}`,
    rotation: Math.PI + roadAngle(z),
    worldKey: `sign:${Math.floor(z)}:${side}`,
  };
}

export function buildSignpost(site, materials, addCollider) {
  const group = new Group();
  group.name = 'sign';
  group.position.set(site.x, site.y, site.z);
  group.rotation.y = site.rotation;

  const postHeight = 2.85;
  for (const x of [-1.08, 1.08]) {
    const post = new Mesh(new BoxGeometry(0.12, postHeight, 0.12), materials.signWood);
    post.position.set(x, postHeight / 2, 0);
    post.castShadow = true;
    post.receiveShadow = true;
    group.add(post);
    const cap = new Mesh(new BoxGeometry(0.18, 0.08, 0.18), materials.metalDark);
    cap.position.set(x, postHeight + 0.03, 0);
    group.add(cap);
  }

  addBox(group, materials.signBack, 3.05, 0.94, 0.1, 0, 2.11, 0);
  addBox(group, materials.signWood, 3.3, 0.18, 0.16, 0, 2.72, 0);

  const texture = getSignTexture(site.phrase, site.subtitle);
  const boardMaterial = new MeshStandardMaterial({
    map: texture,
    roughness: 0.82,
    metalness: 0.02,
  });
  const front = new Mesh(new PlaneGeometry(2.92, 0.82), boardMaterial);
  front.position.set(0, 2.11, 0.056);
  group.add(front);
  const back = new Mesh(new PlaneGeometry(2.92, 0.82), boardMaterial);
  back.position.set(0, 2.11, -0.056);
  back.rotation.y = Math.PI;
  group.add(back);

  // A little enamel mile plate under the phrase, like the ones bolted onto
  // rural route markers for decades.
  addBox(group, materials.trim, 1.1, 0.3, 0.05, 1.0, 1.55, 0.07, false);
  const plateMaterial = new MeshStandardMaterial({ map: getRoutePlateTexture(), roughness: 0.7 });
  const plate = new Mesh(new PlaneGeometry(1.0, 0.23), plateMaterial);
  plate.position.set(1.0, 1.55, 0.1);
  group.add(plate);

  const brace = addBox(group, materials.metalDark, 2.3, 0.08, 0.07, 0, 1.72, 0.02, false);
  brace.rotation.z = 0.03;

  // The whole sign is solid, not a circle around its middle. A 3.3 m board on
  // two posts is mostly air at the ends: a radius-0.7 circle (plus the walker's
  // own 0.45 m) only covered 1.15 m either way, so both ends of the board —
  // and both posts, which sit at ±1.08 m — could be walked straight through.
  // The collider is an oriented box spanning the full board, in the sign's own
  // frame, with a vertical range so it never blocks anything passing overhead.
  addCollider({
    type: 'box',
    x: site.x,
    z: site.z,
    hx: 1.68,
    hz: 0.12,
    rotation: site.rotation,
    minY: site.y - 1.5,
    maxY: site.y + 2.9,
  });
  return group;
}

function addBox(parent, material, width, height, depth, x, y, z, castShadow = true) {
  const mesh = new Mesh(new BoxGeometry(width, height, depth), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}
