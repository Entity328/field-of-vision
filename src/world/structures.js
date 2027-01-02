import { BufferGeometry, Float32BufferAttribute, Group, Mesh, Sprite } from 'three';
import {
  BRIDGE_HALF,
  BRIDGE_PIER_SPACING,
  BRIDGE_RAIL_HEIGHT,
  BRIDGE_SLAB_DEPTH,
  TUNNEL_CROWN,
  TUNNEL_HALF,
  TUNNEL_PORTAL_DEPTH,
  TUNNEL_PORTAL_HALF_WIDTH,
  TUNNEL_PORTAL_HEIGHT,
  TUNNEL_SPRING,
} from '../core/constants.js';
import { lerp, smoothstep } from '../core/noise.js';
import { MeshBuilder } from './meshkit.js';
import { roadAngle, roadX, roadY } from './road.js';

// ------------------------------------------------------------------ helpers

/**
 * Slab that follows the road: top, bottom, both flanks and — important — a cap
 * at each end.
 *
 * Without the caps a slab is a hollow sleeve: the flanks are single sided, so
 * standing off the end of a bridge and looking along the parapet showed the
 * rail's own inside as a set of flat panels with a hole between them. A bridge
 * rail you can see through the end of is not a rail, so every slab is now a
 * closed solid.
 */
function addSlab(builder, slices, halfWidth, topOffset, bottomOffset, centerOffset = 0, tile = 2.4) {
  const vW = (halfWidth * 2) / tile;
  const vH = (topOffset - bottomOffset) / tile;
  for (let i = 0; i < slices.length - 1; i += 1) {
    const a = slices[i];
    const b = slices[i + 1];
    const ac = a.x + centerOffset;
    const bc = b.x + centerOffset;
    const ax0 = ac - halfWidth;
    const ax1 = ac + halfWidth;
    const bx0 = bc - halfWidth;
    const bx1 = bc + halfWidth;
    const aTop = a.y + topOffset;
    const aBot = a.y + bottomOffset;
    const bTop = b.y + topOffset;
    const bBot = b.y + bottomOffset;
    const uA = a.z / tile;
    const uB = b.z / tile;
    builder.quad([ax0, aTop, a.z], [ax0, bTop, b.z], [ax1, bTop, b.z], [ax1, aTop, a.z], [0, uA], [0, uB], [vW, uB], [vW, uA]);
    builder.quad([ax0, aBot, a.z], [ax1, aBot, a.z], [bx1, bBot, b.z], [bx0, bBot, b.z], [0, uA], [vW, uA], [vW, uB], [0, uB]);
    builder.quad([ax0, aTop, a.z], [ax0, aBot, a.z], [bx0, bBot, b.z], [bx0, bTop, b.z], [uA, 0], [uA, vH], [uB, vH], [uB, 0]);
    builder.quad([ax1, aTop, a.z], [ax1, bTop, b.z], [bx1, bBot, b.z], [bx1, aBot, a.z], [uA, 0], [uB, 0], [uB, vH], [uA, vH]);
  }

  const capAt = (slice, facingNegativeZ) => {
    const cx = slice.x + centerOffset;
    const x0 = cx - halfWidth;
    const x1 = cx + halfWidth;
    const top = slice.y + topOffset;
    const bot = slice.y + bottomOffset;
    // Winding decides which way the cap faces; the far cap is the mirror of the
    // near one so both point out of the solid.
    if (facingNegativeZ) {
      builder.quad([x0, top, slice.z], [x1, top, slice.z], [x1, bot, slice.z], [x0, bot, slice.z], [0, vH], [vW, vH], [vW, 0], [0, 0]);
    } else {
      builder.quad([x1, top, slice.z], [x0, top, slice.z], [x0, bot, slice.z], [x1, bot, slice.z], [vW, vH], [0, vH], [0, 0], [vW, 0]);
    }
  };
  capAt(slices[0], true);
  capAt(slices[slices.length - 1], false);
}

function bridgeSlices(z0, z1, step = 2) {
  const length = z1 - z0;
  const count = Math.max(4, Math.ceil(length / step));
  const slices = [];
  for (let i = 0; i <= count; i += 1) {
    const z = z0 + (length * i) / count;
    slices.push({ z, x: roadX(z), y: roadY(z) });
  }
  return slices;
}

/** Cross section of the bore: walls, then an elliptical crown. */
function tunnelProfile() {
  const points = [{ x: -TUNNEL_HALF, y: -0.45 }];
  points.push({ x: -TUNNEL_HALF, y: TUNNEL_SPRING });
  const segments = 24;
  for (let i = 1; i < segments; i += 1) {
    const angle = Math.PI - (i / segments) * Math.PI;
    points.push({
      x: Math.cos(angle) * TUNNEL_HALF,
      y: TUNNEL_SPRING + Math.sin(angle) * (TUNNEL_CROWN - TUNNEL_SPRING),
    });
  }
  points.push({ x: TUNNEL_HALF, y: TUNNEL_SPRING });
  points.push({ x: TUNNEL_HALF, y: -0.45 });
  return points;
}

function closeLoop(points) {
  return points.slice();
}

/** Projects a point of the bore onto the outer rectangle of the headwall. */
function projectToRect(point, halfWidth, bottom, top) {
  const centerY = TUNNEL_SPRING + (TUNNEL_CROWN - TUNNEL_SPRING) * 0.35;
  const dx = point.x;
  const dy = point.y - centerY;
  let t = Infinity;
  if (Math.abs(dx) > 0.0001) t = Math.min(t, (dx > 0 ? halfWidth : -halfWidth) / dx);
  if (Math.abs(dy) > 0.0001) t = Math.min(t, (dy > 0 ? top - centerY : bottom - centerY) / dy);
  if (!Number.isFinite(t) || t < 0) t = 1;
  return { x: dx * t, y: centerY + dy * t };
}

/**
 * The bore loop paired with the headwall's outer loop.
 *
 * Projecting every bore point onto the rectangle from a single centre leaves
 * the four corners of the rectangle outside the resulting ring: the corners of
 * a 22.8 m wall are not on any ray that starts at a bore vertex, so the fan
 * cuts them off and the headwall ended up with four triangular holes just
 * outside the arch. Daylight showed through them while the headwall's collider
 * still blocked the walker: the narrow "see-through seam" at the mouth.
 * Each corner is therefore inserted into the ring, paired with the bore point
 * that lies on the ray from the same centre, so the ring is the whole
 * rectangle minus the bore and nothing can get past it.
 */
function boreRing(profilePoints, halfWidth, bottom, top) {
  const centerY = TUNNEL_SPRING + (TUNNEL_CROWN - TUNNEL_SPRING) * 0.35;
  const inserts = new Map();
  for (const [cx, cy] of [
    [halfWidth, bottom],
    [halfWidth, top],
    [-halfWidth, top],
    [-halfWidth, bottom],
  ]) {
    const dx = cx;
    const dy = cy - centerY;
    let best = null;
    for (let i = 0; i < profilePoints.length; i += 1) {
      const a = profilePoints[i];
      const b = profilePoints[(i + 1) % profilePoints.length];
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const den = ex * dy - ey * dx;
      if (Math.abs(den) < 1e-9) continue;
      // Ray (0, centerY) + s * (dx, dy) against segment a + t * (b - a).
      const s = (ex * (a.y - centerY) - ey * a.x) / den;
      const t = (dx * (a.y - centerY) - dy * a.x) / den;
      if (s <= 0.0001 || t < -0.0001 || t > 1.0001) continue;
      if (!best || s < best.s) best = { s, t, index: i, x: dx * s, y: centerY + dy * s };
    }
    if (!best) continue;
    if (!inserts.has(best.index)) inserts.set(best.index, []);
    inserts.get(best.index).push({
      t: best.t,
      inner: { x: best.x, y: best.y },
      outer: { x: cx, y: cy },
    });
  }

  const ring = [];
  for (let i = 0; i < profilePoints.length; i += 1) {
    const p = profilePoints[i];
    ring.push({
      inner: { x: p.x, y: p.y },
      outer: projectToRect(p, halfWidth, bottom, top),
    });
    const extra = inserts.get(i);
    if (!extra) continue;
    extra.sort((a, b) => a.t - b.t);
    for (const point of extra) ring.push({ inner: point.inner, outer: point.outer });
  }
  return ring;
}

function flatStrip(builder, inner, outer, z, tile = 2.4) {
  for (let i = 0; i < inner.length; i += 1) {
    const j = (i + 1) % inner.length;
    const p0 = [inner[i].x, inner[i].y, z];
    const p1 = [outer[i].x, outer[i].y, z];
    const p2 = [outer[j].x, outer[j].y, z];
    const p3 = [inner[j].x, inner[j].y, z];
    builder.quad(
      p0,
      p1,
      p2,
      p3,
      [inner[i].x / tile, inner[i].y / tile],
      [outer[i].x / tile, outer[i].y / tile],
      [outer[j].x / tile, outer[j].y / tile],
      [inner[j].x / tile, inner[j].y / tile],
    );
  }
}

function rimStrip(builder, loop, zA, zB, tile = 2.4) {
  for (let i = 0; i < loop.length; i += 1) {
    const j = (i + 1) % loop.length;
    const a = loop[i];
    const b = loop[j];
    builder.quad(
      [a.x, a.y, zA],
      [b.x, b.y, zA],
      [b.x, b.y, zB],
      [a.x, a.y, zB],
      [a.x / tile, zA / tile],
      [b.x / tile, zA / tile],
      [b.x / tile, zB / tile],
      [a.x / tile, zB / tile],
    );
  }
}

// -------------------------------------------------------------------- bridge

function buildBridge(feature, materials, addCollider, heightAt) {
  const group = new Group();
  group.name = 'bridge';
  const slices = bridgeSlices(feature.z0, feature.z1);
  // The parapets are what the eye rides along, so they get a finer slice than
  // the slab: a 1.2 m chord follows the road's 2 km curve to within a
  // twentieth of a millimetre, and the rail reads as one continuous line
  // instead of a chain of flat panels.
  const railSlices = bridgeSlices(feature.z0, feature.z1, 1.2);
  const z0 = feature.z0;
  const z1 = feature.z1;

  const deck = new MeshBuilder(2.6);
  addSlab(deck, slices, BRIDGE_HALF, -0.02, -BRIDGE_SLAB_DEPTH, 0, 2.6);
  // Parapets, with a slightly wider rail cap so the silhouette has a lip.
  for (const side of [-1, 1]) {
    addSlab(deck, railSlices, 0.18, BRIDGE_RAIL_HEIGHT, -0.1, side * (BRIDGE_HALF - 0.2), 2.0);
    addSlab(deck, railSlices, 0.28, BRIDGE_RAIL_HEIGHT + 0.16, BRIDGE_RAIL_HEIGHT - 0.04, side * (BRIDGE_HALF - 0.2), 2.0);
  }
  const deckMesh = deck.build(materials.concrete, { name: 'bridge-deck' });
  if (deckMesh) group.add(deckMesh);

  const pierBuilder = new MeshBuilder(3.2);
  const piers = [];
  const count = Math.max(1, Math.round((z1 - z0) / BRIDGE_PIER_SPACING));
  for (let i = 1; i < count + 1; i += 1) {
    const z = z0 + ((z1 - z0) * i) / (count + 1);
    piers.push(z);
  }
  for (const z of piers) {
    const x = roadX(z);
    const deckBottom = roadY(z) - BRIDGE_SLAB_DEPTH;
    const ground = Math.min(heightAt(x - 2.6, z), heightAt(x + 2.6, z), heightAt(x, z)) - 1.2;
    const height = deckBottom - ground;
    if (height < 1.5) continue;
    const angle = roadAngle(z);
    pierBuilder.box(x, deckBottom - 0.42, z, 10.2, 0.84, 1.6, angle, 3.2);
    for (const side of [-1, 1]) {
      const legX = x + side * 2.7;
      pierBuilder.box(legX, ground + height / 2, z, 1.7, height, 1.9, angle, 3.2);
      if (height > 9) {
        pierBuilder.box(legX, ground + height * 0.42, z, 2.1, 0.5, 2.2, angle, 3.2);
      }
      // Piers stand under the deck: they only block a walker in the gorge.
      addCollider({ x: legX, z, radius: 1.15, maxY: deckBottom - 0.3 });
    }
  }

  // Solid abutments where the deck leaves the ground.
  for (const [endZ, sign] of [
    [z0 + 1.1, 1],
    [z1 - 1.1, -1],
  ]) {
    const x = roadX(endZ);
    const deckBottom = roadY(endZ) - BRIDGE_SLAB_DEPTH;
    const ground = Math.min(heightAt(x, endZ + sign * 3), heightAt(x, endZ)) - 1.6;
    const height = Math.max(2.4, deckBottom - ground);
    const angle = roadAngle(endZ);
    pierBuilder.box(x, deckBottom - height / 2, endZ, BRIDGE_HALF * 2 + 0.5, height, 2.6, angle, 3.2);
    // The abutment is the widest support on the span, so it needs collision of
    // its own: a walker in the gorge could walk straight through the block.
    addCollider({
      type: 'box',
      x,
      z: endZ,
      hx: (BRIDGE_HALF * 2 + 0.5) / 2,
      hz: 1.3,
      rotation: angle,
      minY: deckBottom - height,
      maxY: deckBottom - 0.1,
    });
  }
  // The canyon ends in a rock face just past the abutments. A height field
  // cannot collide with its own cliff, so give each end a wall below the deck;
  // walking into it stops instead of being lifted onto the road. The wall only
  // spans the deck, not sixteen metres either side of it: the slopes beyond the
  // parapets are the way out of the gorge, and a wider wall blocked them.
  for (const [endZ, sign] of [
    [z0, -1],
    [z1, 1],
  ]) {
    const deckBottom = roadY(endZ) - BRIDGE_SLAB_DEPTH;
    addCollider({
      type: 'box',
      x: roadX(endZ),
      z: endZ + sign * 0.3,
      hx: BRIDGE_HALF + 0.4,
      hz: 0.5,
      rotation: roadAngle(endZ),
      minY: deckBottom - 30,
      maxY: deckBottom - 0.6,
    });
  }
  const pierMesh = pierBuilder.build(materials.concreteDark, { name: 'bridge-piers' });
  if (pierMesh) group.add(pierMesh);

  // The parapets are what keeps a walker on the deck, so they get colliders.
  // They are straight 3 m boxes rather than a chain of circles: a circle chain
  // leaves the barrier scalloped by a hand's width between posts, so leaning on
  // the rail made the camera wobble in and out. A 3 m chord of a road that
  // curves on a 2 km radius is off by well under a millimetre, i.e. the barrier
  // the walker feels is the rail they see. The half width matches the widest
  // part of the rail (the cap), so a shoulder cannot poke through it.
  const railHalf = 0.28;
  for (let z = z0; z < z1; z += 3) {
    const zc = Math.min(z + 1.5, z1);
    const deck = roadY(zc);
    for (const side of [-1, 1]) {
      addCollider({
        type: 'box',
        x: roadX(zc) + side * (BRIDGE_HALF - 0.2),
        z: zc,
        hx: railHalf,
        hz: 1.6,
        rotation: roadAngle(zc),
        minY: deck - 3,
        maxY: deck + BRIDGE_RAIL_HEIGHT + 1.4,
      });
    }
  }
  return group;
}

// -------------------------------------------------------------------- tunnel

function buildTunnel(feature, materials, addCollider, addFloor) {
  const group = new Group();
  group.name = 'tunnel';
  const profile = tunnelProfile();
  const z0 = feature.z0;
  const z1 = feature.z1;
  // The lining starts just behind each headwall so the two never z-fight.
  const startZ = z0 + TUNNEL_PORTAL_DEPTH / 2 - 0.2;
  const endZ = z1 - TUNNEL_PORTAL_DEPTH / 2 + 0.2;

  // Interior lining. This one is an indexed surface with shared vertices, not
  // a stack of separate quads: the normals run continuously around the arch and
  // along the bore, so the walls read as a curve instead of a row of facets.
  // The bore is a tube centred on the road, and the headwall's opening is a
  // straight prism in the frame of the portal plane. Where the road curves, the
  // two frames differ by a decimetre, and a tube even slightly narrower than the
  // hole on one side leaves a crescent of daylight between the pale lining and
  // the dark reveal — you look straight into the hollow shell of the headwall.
  // So the cross-section is pinned to the portal's own frame for as long as it
  // is inside the slab, and blends back onto the road over the next four metres.
  const halfDepth = TUNNEL_PORTAL_DEPTH / 2;
  const pin = (distance) => 1 - smoothstep(halfDepth, halfDepth + 4, distance);
  const frameAt = (z) => {
    let x = roadX(z);
    let y = roadY(z);
    const near = pin(Math.abs(z - z0));
    if (near > 0) {
      x = lerp(x, roadX(z0), near);
      y = lerp(y, roadY(z0), near);
    }
    const far = pin(Math.abs(z - z1));
    if (far > 0) {
      x = lerp(x, roadX(z1), far);
      y = lerp(y, roadY(z1), far);
    }
    return { z, x, y };
  };

  const slices = [];
  const length = endZ - startZ;
  const steps = Math.max(8, Math.ceil(length / 1.5));
  for (let i = 0; i <= steps; i += 1) {
    slices.push(frameAt(startZ + (length * i) / steps));
  }
  const ring = profile.length;
  // A hair larger than the headwall's opening: the lining then tucks in behind
  // the portal rim instead of ending a few centimetres short and leaving a slit
  // of daylight between the pale lining and the dark headwall.
  const liningScale = 1.003;
  const liningPositions = [];
  const liningUvs = [];
  for (const slice of slices) {
    for (const point of profile) {
      const px = point.x * liningScale;
      const py = TUNNEL_SPRING + (point.y - TUNNEL_SPRING) * liningScale;
      liningPositions.push(slice.x + px, slice.y + py, slice.z);
      liningUvs.push((point.x + TUNNEL_HALF) / 3, slice.z / 3);
    }
  }
  const liningIndices = [];
  for (let i = 0; i < slices.length - 1; i += 1) {
    for (let p = 0; p < ring - 1; p += 1) {
      const a = i * ring + p;
      const b = a + 1;
      const c = a + ring;
      const d = c + 1;
      liningIndices.push(a, b, c, b, d, c);
    }
  }
  const liningGeometry = new BufferGeometry();
  liningGeometry.setAttribute('position', new Float32BufferAttribute(liningPositions, 3));
  liningGeometry.setAttribute('uv', new Float32BufferAttribute(liningUvs, 2));
  liningGeometry.setIndex(liningIndices);
  liningGeometry.computeVertexNormals();
  liningGeometry.computeBoundingSphere();
  const liningMesh = new Mesh(liningGeometry, materials.tunnelLining);
  liningMesh.name = 'tunnel-lining';
  liningMesh.castShadow = false;
  liningMesh.receiveShadow = false;
  group.add(liningMesh);

  // Concrete curbs along the foot of each wall.
  const curb = new MeshBuilder(2.2);
  for (const side of [-1, 1]) {
    addSlab(curb, slices, 0.8, 0.06, -0.5, side * (TUNNEL_HALF - 0.4), 2.2);
  }
  const curbMesh = curb.build(materials.concrete, { name: 'tunnel-curb', castShadow: false });
  if (curbMesh) group.add(curbMesh);

  // Portals: a headwall pierced by the bore, wrapped around both mouths.
  const portal = new MeshBuilder(2.6);
  const hole = closeLoop(profile);
  const portalRing = boreRing(hole, TUNNEL_PORTAL_HALF_WIDTH, -1.3, TUNNEL_PORTAL_HEIGHT);
  for (const [portalZ, outward] of [
    [z0, -1],
    [z1, 1],
  ]) {
    const frontZ = portalZ + outward * (TUNNEL_PORTAL_DEPTH * 0.5);
    const backZ = portalZ - outward * (TUNNEL_PORTAL_DEPTH * 0.5);
    const y = roadY(portalZ);
    const x = roadX(portalZ);
    const toWorld = (p) => ({ x: x + p.x, y: y + p.y });
    // The bore itself, plus the four rectangle corners spliced into the ring so
    // the headwall's outline is the whole rectangle.
    const holeW = portalRing.map((p) => toWorld(p.inner));
    const outerW = portalRing.map((p) => toWorld(p.outer));
    // A proud arch ring so the mouth reads as a portal from a distance.
    const ringW = portalRing.map((p) =>
      toWorld({
        x: p.inner.x * 1.16,
        y: (p.inner.y - TUNNEL_SPRING) * 1.14 + TUNNEL_SPRING,
      }),
    );
    // The headwall's cheeks are solid concrete outside the bore; without a
    // collider a walker can step through them and look at the lining from the
    // wrong side. Walkers on the roof (portal height +) are above maxY.
    const cheekHalf = (TUNNEL_PORTAL_HALF_WIDTH + TUNNEL_HALF) / 2;
    const cheekWidth = TUNNEL_PORTAL_HALF_WIDTH - TUNNEL_HALF;
    for (const side of [-1, 1]) {
      addCollider({
        type: 'box',
        x: x + side * cheekHalf,
        z: portalZ,
        hx: cheekWidth / 2,
        hz: TUNNEL_PORTAL_DEPTH / 2 + 0.2,
        rotation: roadAngle(portalZ),
        maxY: y + TUNNEL_PORTAL_HEIGHT,
      });
    }
    const ringFront = frontZ + outward * 0.24;
    // The headwall is solid and its top is above the ground: make it a floor,
    // otherwise a walker crossing the ridge drops through the cut the portal
    // excavation leaves in the terrain.
    addFloor?.({
      x: roadX(portalZ),
      z: portalZ,
      hx: TUNNEL_PORTAL_HALF_WIDTH,
      hz: TUNNEL_PORTAL_DEPTH / 2 + 0.7,
      rotation: roadAngle(portalZ),
      y: y + TUNNEL_PORTAL_HEIGHT + 0.02,
    });
    flatStrip(portal, holeW, outerW, frontZ);
    // The headwall is a slab, not a shell: without this rear face a walker on
    // the shelf behind the portal looks straight into the box — a hollow of
    // flat panels — and the mouth is open to the sky through it. The lining
    // hides the ring from inside the bore, so nothing changes for a walker in
    // the tunnel; from behind, the portal is a solid wall.
    flatStrip(portal, holeW, outerW, backZ);
    rimStrip(portal, holeW, frontZ, backZ);
    rimStrip(portal, outerW, frontZ, backZ);
    flatStrip(portal, holeW, ringW, ringFront);
    rimStrip(portal, ringW, ringFront, frontZ);
    rimStrip(portal, holeW, ringFront, frontZ);
  }
  // Seal the annulus between the bore and the headwall's opening. The lining is
  // deliberately a hair (0.3%) larger than the hole so it tucks in behind the
  // rim, which leaves a 12-23 mm void between the two surfaces, open at the
  // back face of the slab. A ray grazing along the wall — or across the crown —
  // slipped into that void and came out on the far side: a thin see-through ring
  // exactly where the pale lining meets the dark reveal. One ring of concrete
  // at each mouth closes it.
  const seal = new MeshBuilder(2.4);
  for (const portalZ of [z0, z1]) {
    const inward = portalZ === z0 ? 1 : -1;
    const backZ = portalZ + inward * (TUNNEL_PORTAL_DEPTH / 2);
    const x = roadX(portalZ);
    const y = roadY(portalZ);
    const at = (point, scale) => [
      x + point.x * scale,
      y + TUNNEL_SPRING + (point.y - TUNNEL_SPRING) * scale,
      backZ,
    ];
    for (let i = 0; i < hole.length - 1; i += 1) {
      const a = at(hole[i], 1);
      const b = at(hole[i + 1], 1);
      const c = at(hole[i + 1], liningScale);
      const d = at(hole[i], liningScale);
      seal.quad(a, b, c, d, [0, 0], [1, 0], [1, 1], [0, 1]);
      // Double sided as geometry, not as a material flag: the ring is only a
      // couple of centimetres wide and is seen from both ends.
      seal.quad(a, d, c, b, [0, 0], [0, 1], [1, 1], [1, 0]);
    }
  }
  const sealMesh = seal.build(materials.tunnelPortal ?? materials.tunnelLining, { name: 'tunnel-seal', castShadow: false });
  if (sealMesh) group.add(sealMesh);

  const portalMesh = portal.build(materials.tunnelPortal ?? materials.tunnelLining, { name: 'tunnel-portal', castShadow: true });
  if (portalMesh) group.add(portalMesh);

  // Ceiling lamps: geometry for the fixture, a sprite for the warm halo.
  const lamps = new MeshBuilder(1.2);
  const glowMaterial = materials.lampGlow;
  const lampZ = [];
  for (let z = z0 + 5; z < z1 - 3; z += 7.5) lampZ.push(z);
  for (const z of lampZ) {
    const x = roadX(z);
    const y = roadY(z) + TUNNEL_CROWN - 0.85;
    lamps.box(x, y, z, 1.5, 0.16, 0.42, roadAngle(z), 1.2);
    if (glowMaterial) {
      const sprite = new Sprite(glowMaterial);
      sprite.position.set(x, y - 0.15, z);
      sprite.scale.set(2.2, 1.5, 1);
      group.add(sprite);
    }
  }
  const lampMesh = lamps.build(materials.tunnelLamp, { name: 'tunnel-lamps', castShadow: false, receiveShadow: false });
  if (lampMesh) group.add(lampMesh);

  // Walls are solid: they keep the walker inside the bore (a walker on the
  // mountain above the tunnel is above the collider band and stays free).
  // The walls are straight 3 m boxes rather than a chain of circles: a circle
  // chain scallops the surface by a few centimetres between posts, which is
  // exactly what a walker brushing the wall feels.
  for (let z = z0; z < z1; z += 3) {
    const zc = Math.min(z + 1.5, z1);
    const x = roadX(zc);
    const deck = roadY(zc);
    const angle = roadAngle(zc);
    for (const side of [-1, 1]) {
      addCollider({
        type: 'box',
        x: x + side * (TUNNEL_HALF - 0.3),
        z: zc,
        hx: 0.3,
        hz: 1.7,
        rotation: angle,
        minY: deck - 3,
        maxY: deck + TUNNEL_CROWN + 0.5,
      });
    }
  }
  return group;
}

// ---------------------------------------------------------------- entry point

export function buildStructures({ features, materials, addCollider, addFloor, heightAt }) {
  const group = new Group();
  group.name = 'structures';
  if (!features || !features.length) return group;
  for (const feature of features) {
    if (feature.kind === 'bridge') {
      group.add(buildBridge(feature, materials, addCollider, heightAt));
    } else if (feature.kind === 'tunnel') {
      group.add(buildTunnel(feature, materials, addCollider, addFloor));
    }
  }
  return group;
}
