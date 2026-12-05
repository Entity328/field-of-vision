import { Group, Sprite } from 'three';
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
import { MeshBuilder } from './meshkit.js';
import { roadAngle, roadX, roadY } from './road.js';

// ------------------------------------------------------------------ helpers

/** Slab that follows the road: top, bottom and both flanks. */
function addSlab(builder, slices, halfWidth, topOffset, bottomOffset, centerOffset = 0, tile = 2.4) {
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
    const vW = (halfWidth * 2) / tile;
    const vH = (topOffset - bottomOffset) / tile;
    builder.quad([ax0, aTop, a.z], [ax0, bTop, b.z], [ax1, bTop, b.z], [ax1, aTop, a.z], [0, uA], [0, uB], [vW, uB], [vW, uA]);
    builder.quad([ax0, aBot, a.z], [ax1, aBot, a.z], [bx1, bBot, b.z], [bx0, bBot, b.z], [0, uA], [vW, uA], [vW, uB], [0, uB]);
    builder.quad([ax0, aTop, a.z], [ax0, aBot, a.z], [bx0, bBot, b.z], [bx0, bTop, b.z], [uA, 0], [uA, vH], [uB, vH], [uB, 0]);
    builder.quad([ax1, aTop, a.z], [ax1, bTop, b.z], [bx1, bBot, b.z], [bx1, aBot, a.z], [uA, 0], [uB, 0], [uB, vH], [uA, vH]);
  }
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
  const segments = 10;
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
  const z0 = feature.z0;
  const z1 = feature.z1;

  const deck = new MeshBuilder(2.6);
  addSlab(deck, slices, BRIDGE_HALF, -0.02, -BRIDGE_SLAB_DEPTH, 0, 2.6);
  // Parapets, with a slightly wider rail cap so the silhouette has a lip.
  for (const side of [-1, 1]) {
    addSlab(deck, slices, 0.18, BRIDGE_RAIL_HEIGHT, -0.1, side * (BRIDGE_HALF - 0.2), 2.0);
    addSlab(deck, slices, 0.28, BRIDGE_RAIL_HEIGHT + 0.16, BRIDGE_RAIL_HEIGHT - 0.04, side * (BRIDGE_HALF - 0.2), 2.0);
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
    pierBuilder.box(x, deckBottom - height / 2, endZ, BRIDGE_HALF * 2 + 0.5, height, 2.6, roadAngle(endZ), 3.2);
  }
  const pierMesh = pierBuilder.build(materials.concreteDark, { name: 'bridge-piers' });
  if (pierMesh) group.add(pierMesh);

  // The parapets are what keeps a walker on the deck, so they get colliders.
  for (let z = z0 + 0.2; z < z1; z += 1.4) {
    const x = roadX(z);
    const deck = roadY(z);
    for (const side of [-1, 1]) {
      addCollider({
        x: x + side * (BRIDGE_HALF - 0.15),
        z,
        radius: 0.5,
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
  const startZ = z0 + TUNNEL_PORTAL_DEPTH / 2 + 0.03;
  const endZ = z1 - TUNNEL_PORTAL_DEPTH / 2 - 0.03;

  // Interior lining, sliced along the bore so it follows the road curve.
  const lining = new MeshBuilder(3.0);
  const slices = [];
  const length = endZ - startZ;
  const steps = Math.max(4, Math.ceil(length / 3));
  for (let i = 0; i <= steps; i += 1) {
    const z = startZ + (length * i) / steps;
    slices.push({ z, x: roadX(z), y: roadY(z) });
  }
  for (let i = 0; i < slices.length - 1; i += 1) {
    const a = slices[i];
    const b = slices[i + 1];
    for (let p = 0; p < profile.length - 1; p += 1) {
      const pa0 = [a.x + profile[p].x, a.y + profile[p].y, a.z];
      const pa1 = [a.x + profile[p + 1].x, a.y + profile[p + 1].y, a.z];
      const pb0 = [b.x + profile[p].x, b.y + profile[p].y, b.z];
      const pb1 = [b.x + profile[p + 1].x, b.y + profile[p + 1].y, b.z];
      const uA = (profile[p].x + TUNNEL_HALF) / 3;
      const uB = (profile[p + 1].x + TUNNEL_HALF) / 3;
      const vA = a.z / 3;
      const vB = b.z / 3;
      lining.quad(pa0, pa1, pb1, pb0, [uA, vA], [uB, vA], [uB, vB], [uA, vB]);
    }
  }
  const liningMesh = lining.build(materials.tunnelLining, { name: 'tunnel-lining', castShadow: false });
  if (liningMesh) group.add(liningMesh);

  // Concrete curbs along the foot of each wall.
  const curb = new MeshBuilder(2.2);
  for (const side of [-1, 1]) {
    addSlab(curb, slices, 0.5, 0.06, -0.5, side * (TUNNEL_HALF - 0.55), 2.2);
  }
  const curbMesh = curb.build(materials.concrete, { name: 'tunnel-curb', castShadow: false });
  if (curbMesh) group.add(curbMesh);

  // Portals: a headwall pierced by the bore, wrapped around both mouths.
  const portal = new MeshBuilder(2.6);
  const hole = closeLoop(profile);
  for (const [portalZ, outward] of [
    [z0, -1],
    [z1, 1],
  ]) {
    const frontZ = portalZ + outward * (TUNNEL_PORTAL_DEPTH * 0.5);
    const backZ = portalZ - outward * (TUNNEL_PORTAL_DEPTH * 0.5);
    const y = roadY(portalZ);
    const x = roadX(portalZ);
    const toWorld = (p) => ({ x: x + p.x, y: y + p.y });
    const holeW = hole.map(toWorld);
    // The headwall's outer edge: the bore is ray cast onto a big rectangle.
    const outerW = hole.map((p) =>
      toWorld(projectToRect(p, TUNNEL_PORTAL_HALF_WIDTH, -1.3, TUNNEL_PORTAL_HEIGHT)),
    );
    // A proud arch ring so the mouth reads as a portal from a distance.
    const ringW = hole.map((p) =>
      toWorld({
        x: p.x * 1.16,
        y: (p.y - TUNNEL_SPRING) * 1.14 + TUNNEL_SPRING,
      }),
    );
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
    rimStrip(portal, holeW, frontZ, backZ);
    rimStrip(portal, outerW, frontZ, backZ);
    flatStrip(portal, holeW, ringW, ringFront);
    rimStrip(portal, ringW, ringFront, frontZ);
    rimStrip(portal, holeW, ringFront, frontZ);
  }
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
  for (let z = z0 + 1.5; z < z1 - 1.5; z += 2.4) {
    const x = roadX(z);
    const deck = roadY(z);
    for (const side of [-1, 1]) {
      addCollider({
        x: x + side * (TUNNEL_HALF - 0.3),
        z,
        radius: 0.55,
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
