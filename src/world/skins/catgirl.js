// A low-poly catgirl, built out of the same primitives as the rest of the
// county: boxes, low-sided cones and icosahedra for the round parts. No imported
// model, no texture, nothing to download.
//
// The look: a black crop top with the midriff bare, a short black skirt, and a
// cold blue running through the fur — ears and tail are the blue-grey of a
// winter sky rather than the warm cream the rest of the county uses, which is
// what keeps her readable against a wheat field.
//
// Proportions, in metres, with the feet on y = 0:
//   0.00 – 0.12  boots
//   0.12 – 0.46  thigh-high socks
//   0.46 – 0.70  bare thigh
//   0.69 – 1.03  short black skirt
//   1.01 – 1.22  bare midriff
//   1.22 – 1.46  black crop top, collar, bell
//   1.50 – 1.76  head, hair, eyes
//   1.80 – 1.96  ears
//   0.95 – 1.55  the tail, arcing up behind
import {
  BoxGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  IcosahedronGeometry,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
} from 'three';

const PALETTE = {
  // Fur is cold: the ears and the tail carry the blue, the rest stays near-white
  // so the silhouette does not turn into one flat blue blob at distance.
  fur: 0xdfe6ef,
  furShade: 0xb7c6da,
  tailFur: 0x8ea9c9,
  tailTip: 0xc3d3e6,
  earOuter: 0x9ab3d2,
  innerEar: 0xd9a0ad,
  skin: 0xf0cbb0,
  hair: 0x2a2d38,
  top: 0x14151a,
  topTrim: 0x2f3340,
  sock: 0x1a1c23,
  boot: 0x101116,
  metal: 0xd8b160,
  eye: 0x4a7d96,
};

/** Small helper: a mesh at a position, optionally turned, always solid. */
function addPart(parent, geometry, material, { x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0 } = {}) {
  const mesh = new Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, ry, rz);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function material(color, extra = {}) {
  return new MeshStandardMaterial({ color, roughness: 0.86, flatShading: true, ...extra });
}

export const catgirlSkin = {
  id: 'catgirl',
  name: '猫娘',
  author: 'wheatfield',
  // Ear tips reach ~1.96; the name plate hangs above the hair, not the ears.
  height: 2.06,

  build({ tint = null } = {}) {
    const root = new Group();
    root.name = 'skin:catgirl';

    const fur = material(PALETTE.fur);
    const furShade = material(PALETTE.furShade);
    const tailFur = material(PALETTE.tailFur);
    const tailTip = material(PALETTE.tailTip);
    const earOuter = material(PALETTE.earOuter);
    const innerEar = material(PALETTE.innerEar, { side: DoubleSide });
    const skin = material(PALETTE.skin);
    const hair = material(PALETTE.hair);
    // `tint` lets two wearers of the same skin differ. It only ever nudges the
    // outfit, never the fur: the blue is the point of this design.
    const top = material(tint ? tint.clone().multiplyScalar(0.28) : PALETTE.top, { roughness: 0.7 });
    const topTrim = material(PALETTE.topTrim, { roughness: 0.6 });
    const sock = material(PALETTE.sock);
    const boot = material(PALETTE.boot);
    const metal = material(PALETTE.metal, { roughness: 0.42, metalness: 0.35 });
    const eye = material(PALETTE.eye, { roughness: 0.4 });

    // ---------------------------------------------------------------- legs
    for (const side of [-1, 1]) {
      // Bare thigh, above the sock.
      addPart(root, new BoxGeometry(0.15, 0.26, 0.17), skin, { x: side * 0.1, y: 0.58 });
      // Thigh-high sock: the top edge is a slightly wider band, so it reads as
      // a sock and not as more leg.
      addPart(root, new BoxGeometry(0.16, 0.34, 0.18), sock, { x: side * 0.1, y: 0.28 });
      addPart(root, new BoxGeometry(0.172, 0.045, 0.19), sock, { x: side * 0.1, y: 0.45 });
      addPart(root, new BoxGeometry(0.17, 0.12, 0.24), boot, { x: side * 0.1, y: 0.06, z: 0.02 });
    }

    // ---------------------------------------------------------------- skirt
    // A short six-sided cone, wide at the hem. Black, with a lighter hem band so
    // the edge does not disappear into the legs behind it.
    const skirt = addPart(root, new ConeGeometry(0.32, 0.34, 6, 1, true), top, { y: 0.86 });
    skirt.rotation.y = Math.PI / 6;
    const hem = addPart(root, new CylinderGeometry(0.325, 0.33, 0.045, 6, 1, true), topTrim, {
      y: 0.70,
    });
    hem.rotation.y = Math.PI / 6;

    // ---------------------------------------------------------------- midriff
    // Bare, and deliberately a touch narrower than the top above it: the gap
    // between the two pieces is what makes the outfit read as a crop top.
    addPart(root, new BoxGeometry(0.26, 0.22, 0.18), skin, { y: 1.12 });

    // ---------------------------------------------------------------- top
    addPart(root, new BoxGeometry(0.32, 0.24, 0.22), top, { y: 1.34 });
    addPart(root, new BoxGeometry(0.33, 0.035, 0.23), topTrim, { y: 1.225 });
    // Collar and bell.
    addPart(root, new CylinderGeometry(0.155, 0.175, 0.055, 8), topTrim, { y: 1.455 });
    addPart(root, new SphereGeometry(0.045, 6, 5), metal, { y: 1.37, z: 0.115 });

    // ---------------------------------------------------------------- arms
    for (const side of [-1, 1]) {
      addPart(root, new BoxGeometry(0.095, 0.4, 0.11), skin, {
        x: side * 0.2,
        y: 1.25,
        rz: side * 0.16,
      });
      // Short sleeve, black like the top.
      addPart(root, new BoxGeometry(0.135, 0.15, 0.15), top, {
        x: side * 0.205,
        y: 1.41,
        rz: side * 0.16,
      });
      // Paw.
      addPart(root, new BoxGeometry(0.105, 0.095, 0.125), furShade, {
        x: side * 0.27,
        y: 1.075,
      });
    }

    // ---------------------------------------------------------------- head
    const head = addPart(root, new IcosahedronGeometry(0.2, 0), skin, { y: 1.62 });
    head.scale.set(1, 1.05, 0.94);

    // Hair: a cap over the top and back, a fringe at the front, two side locks.
    const cap = addPart(root, new IcosahedronGeometry(0.215, 0), hair, { y: 1.66, z: -0.01 });
    cap.scale.set(1, 0.92, 1);
    addPart(root, new BoxGeometry(0.36, 0.16, 0.1), hair, { y: 1.72, z: 0.13, rx: 0.18 });
    for (const side of [-1, 1]) {
      addPart(root, new BoxGeometry(0.07, 0.3, 0.1), hair, { x: side * 0.2, y: 1.5, z: 0.02 });
    }

    // Eyes.
    for (const side of [-1, 1]) {
      addPart(root, new BoxGeometry(0.05, 0.07, 0.02), eye, { x: side * 0.075, y: 1.63, z: 0.185 });
    }

    // ---------------------------------------------------------------- ears
    // Blue outside, warm pink inside: the cold and the warm side by side is what
    // makes them read as a cat's ears rather than as two grey triangles.
    for (const side of [-1, 1]) {
      const ear = addPart(root, new ConeGeometry(0.1, 0.28, 4), earOuter, {
        x: side * 0.14,
        y: 1.84,
        rz: side * -0.26,
      });
      ear.rotation.y = Math.PI / 4;
      const inner = addPart(root, new ConeGeometry(0.06, 0.18, 4), innerEar, {
        x: side * 0.135,
        y: 1.83,
        z: 0.05,
        rz: side * -0.26,
      });
      inner.rotation.y = Math.PI / 4;
    }

    // ---------------------------------------------------------------- tail
    // Fluffy: seven tapering segments with a ring of fur tufts at every joint,
    // so the silhouette is a plume rather than a chain of sticks. The whole
    // thing hangs off a group so update() can sway it from the base.
    const tail = new Group();
    tail.name = 'tail';
    tail.position.set(0, 0.98, -0.16);
    const segments = 7;
    for (let i = 0; i < segments; i += 1) {
      const t = i / (segments - 1);
      const radius = 0.085 * (1 - t * 0.42);
      const y = 0.07 + i * 0.095;
      const z = -0.02 * i;
      const seg = addPart(tail, new CylinderGeometry(radius * 0.9, radius, 0.12, 5), i > 4 ? tailTip : tailFur, {
        y,
        z,
      });
      seg.rotation.x = -0.1 - t * 0.16;
      // Fur tufts: two per joint, offset sideways, growing with the segment.
      if (i < segments - 1) {
        for (const side of [-1, 1]) {
          const tuft = addPart(
            tail,
            new IcosahedronGeometry(0.055 + t * 0.03, 0),
            i > 3 ? tailTip : tailFur,
            { x: side * (0.045 + t * 0.02), y: y + 0.05, z },
          );
          tuft.scale.set(1.1, 0.85, 1.1);
        }
      }
    }
    // The tip: a big puff, the way a real plume ends.
    const tip = addPart(tail, new IcosahedronGeometry(0.095, 0), tailTip, { y: 0.73, z: -0.14 });
    tip.scale.set(1, 1.15, 1);
    root.add(tail);

    // Optional per-frame hook, used below for the tail.
    root.userData.animate = (dt, elapsed) => {
      tail.rotation.z = Math.sin(elapsed * 1.3) * 0.12;
      tail.rotation.x = Math.sin(elapsed * 0.9 + 1.1) * 0.06;
    };

    return root;
  },
};

// Kept exported so a custom skin can copy the same colour scheme.
export { PALETTE as CATGIRL_PALETTE };
