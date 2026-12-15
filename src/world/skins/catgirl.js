// A low-poly catgirl, built out of the same primitives as the rest of the
// county: boxes, four-sided cones and one icosahedron for the head. No imported
// model, no texture, nothing to download — about 700 triangles in total, which
// is roughly twice the default walker and still nothing next to a single wheat
// clump.
//
// Proportions, in metres, with the feet on y = 0:
//   0.00 – 0.72  legs + thigh-high socks
//   0.72 – 1.12  skirt (a six-sided cone flaring downward)
//   1.12 – 1.46  torso, arms, collar and bell
//   1.46 – 1.76  head, hair, ears
//   1.55 – 1.92  ear tips and the tail, which arcs up behind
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
  fur: 0xf3e6d6,      // cream fur; the ears, the tail and the hair all use it
  furShade: 0xe4d2bd,
  skin: 0xf0cbb0,
  innerEar: 0xe2a3a8,
  hair: 0x4c3a34,
  dress: 0xc9a24a,
  dressDark: 0x8e7134,
  sock: 0x3a3a44,
  boot: 0x2a2a31,
  metal: 0xd8b160,
  eye: 0x2f4a52,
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
  // Ear tips reach 1.92, but the name plate hangs above the hair, not the ears.
  height: 2.06,

  build({ tint = null } = {}) {
    const root = new Group();
    root.name = 'skin:catgirl';

    const fur = material(PALETTE.fur);
    const furShade = material(PALETTE.furShade);
    const skin = material(PALETTE.skin);
    const innerEar = material(PALETTE.innerEar, { side: DoubleSide });
    const hair = material(PALETTE.hair);
    const dress = material(tint ? tint.clone() : PALETTE.dress);
    const dressDark = material(new Color(tint ? tint.clone() : PALETTE.dress).multiplyScalar(0.7));
    const sock = material(PALETTE.sock);
    const boot = material(PALETTE.boot);
    const metal = material(PALETTE.metal, { roughness: 0.42, metalness: 0.35 });
    const eye = material(PALETTE.eye, { roughness: 0.4 });

    // ---------------------------------------------------------------- legs
    for (const side of [-1, 1]) {
      // Thigh: skin, mostly hidden by the skirt.
      addPart(root, new BoxGeometry(0.15, 0.28, 0.17), skin, { x: side * 0.1, y: 0.58 });
      // Thigh-high sock, then a boot that is a touch wider than the sock.
      addPart(root, new BoxGeometry(0.16, 0.34, 0.18), sock, { x: side * 0.1, y: 0.27 });
      addPart(root, new BoxGeometry(0.17, 0.1, 0.24), boot, { x: side * 0.1, y: 0.05, z: 0.02 });
    }

    // ---------------------------------------------------------------- skirt
    // A six-sided cone, wide at the hem: at this size the silhouette is what
    // reads, and a tapered hexagon reads as a pleated skirt from every angle.
    const skirt = addPart(root, new ConeGeometry(0.34, 0.42, 6, 1, true), dress, { y: 0.92 });
    skirt.rotation.y = Math.PI / 6;
    // Hem band, a shade darker, so the skirt has an edge instead of fading out.
    addPart(root, new CylinderGeometry(0.345, 0.35, 0.05, 6, 1, true), dressDark, { y: 0.73 }).rotation.y =
      Math.PI / 6;

    // ---------------------------------------------------------------- torso
    addPart(root, new BoxGeometry(0.3, 0.34, 0.22), dress, { y: 1.28 });
    // Collar and bell, the two things that make a catgirl a catgirl.
    addPart(root, new CylinderGeometry(0.17, 0.19, 0.06, 8), dressDark, { y: 1.45 });
    addPart(root, new SphereGeometry(0.045, 6, 5), metal, { y: 1.36, z: 0.12 });

    // ---------------------------------------------------------------- arms
    for (const side of [-1, 1]) {
      const arm = addPart(root, new BoxGeometry(0.1, 0.42, 0.12), skin, {
        x: side * 0.21,
        y: 1.24,
        rz: side * 0.16,
      });
      // A puff sleeve at the shoulder, so the arm is not a bare stick.
      addPart(root, new BoxGeometry(0.14, 0.14, 0.16), dress, { x: side * 0.2, y: 1.4, rz: side * 0.16 });
      // Paw: a slightly wider box at the end of the arm.
      addPart(root, new BoxGeometry(0.11, 0.1, 0.13), furShade, {
        x: side * (0.21 + Math.sin(0.16) * 0.21),
        y: 1.06,
      });
      arm.castShadow = true;
    }

    // ---------------------------------------------------------------- head
    const head = addPart(root, new IcosahedronGeometry(0.2, 0), skin, { y: 1.62 });
    head.scale.set(1, 1.05, 0.94);

    // Hair: a cap over the top and back, plus a fringe at the front.
    const cap = addPart(root, new IcosahedronGeometry(0.215, 0), hair, { y: 1.66, z: -0.01 });
    cap.scale.set(1, 0.92, 1);
    addPart(root, new BoxGeometry(0.36, 0.16, 0.1), hair, { y: 1.72, z: 0.13, rx: 0.18 });
    // Two side locks, dropping past the ears.
    for (const side of [-1, 1]) {
      addPart(root, new BoxGeometry(0.07, 0.3, 0.1), hair, { x: side * 0.2, y: 1.5, z: 0.02 });
    }

    // Eyes: two flat quads on the face, dark enough to read at a distance.
    for (const side of [-1, 1]) {
      addPart(root, new BoxGeometry(0.05, 0.07, 0.02), eye, { x: side * 0.075, y: 1.63, z: 0.185 });
    }

    // Ears: four-sided cones, tilted out, with a pink inner triangle in front.
    for (const side of [-1, 1]) {
      const ear = addPart(root, new ConeGeometry(0.09, 0.26, 4), fur, {
        x: side * 0.14,
        y: 1.83,
        rz: side * -0.26,
      });
      ear.rotation.y = Math.PI / 4;
      const inner = addPart(root, new ConeGeometry(0.055, 0.17, 4), innerEar, {
        x: side * 0.135,
        y: 1.82,
        z: 0.045,
        rz: side * -0.26,
      });
      inner.rotation.y = Math.PI / 4;
    }

    // ---------------------------------------------------------------- tail
    // Five tapering segments on a curve. Kept as a separate group so update()
    // can sway the whole thing from the base.
    const tail = new Group();
    tail.name = 'tail';
    tail.position.set(0, 0.98, -0.16);
    const segments = 5;
    for (let i = 0; i < segments; i += 1) {
      const t = i / (segments - 1);
      const radius = 0.07 * (1 - t * 0.55);
      const seg = addPart(tail, new CylinderGeometry(radius * 0.85, radius, 0.11, 5), i === segments - 1 ? furShade : fur, {
        y: 0.06 + i * 0.1,
        z: -0.02 * i,
      });
      seg.rotation.x = -0.12 - t * 0.18;
    }
    // The tip: a slightly larger puff, the way a real tail ends.
    addPart(tail, new IcosahedronGeometry(0.06, 0), fur, { y: 0.56, z: -0.1 });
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
