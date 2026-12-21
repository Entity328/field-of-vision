import { BoxGeometry, BufferGeometry, CylinderGeometry, Group, Line, MathUtils, Mesh, Vector3 } from 'three';
import { mergeStaticMeshes } from './meshkit.js';
import { mulberry32 } from '../core/random.js';
import { roadAngle, roadNormal, roadSidePoint } from './road.js';

const POLE_SPACING = 52;
const POLE_OFFSET = 12.6;

export function buildRoadsideFurniture({
  z0,
  z1,
  seed,
  heightAt,
  materials,
  addCollider,
  avoidCircles,
  isStructure = () => false,
  biomeAt = () => null,
}) {
  const group = new Group();
  group.name = 'roadside';
  const rng = mulberry32(seed ^ 0xa10e5);

  // Wheat country is a clean open field — it keeps its golden, uncluttered
  // look, so no utility poles or their wires are built there. Stakes and mile
  // markers still appear; only the poles are left out.
  const poleIndices = [];
  const start = Math.ceil((z0 - 17) / POLE_SPACING);
  const end = Math.floor((z1 - 17) / POLE_SPACING);
  for (let i = start; i <= end; i += 1) {
    const z = i * POLE_SPACING + 17;
    if (biomeAt(z) === 'wheat') continue;
    poleIndices.push(i);
  }

  const polePositions = new Map();

  for (const index of poleIndices) {
    const z = index * POLE_SPACING + 17;
    // Nothing stands on a bridge deck or inside a bore.
    if (isStructure(z - 6) || isStructure(z) || isStructure(z + 6)) continue;
    const at = roadSidePoint(z, 1, POLE_OFFSET);
    const y = heightAt(at.x, at.z);
    const pole = new Group();
    pole.position.set(at.x, y, at.z);
    pole.rotation.y = roadAngle(z);

    const shaft = new Mesh(new CylinderGeometry(0.13, 0.21, 8.6, 7), materials.poleWood);
    shaft.position.y = 4.3;
    shaft.castShadow = true;
    shaft.receiveShadow = true;
    pole.add(shaft);

    const crossarm = new Mesh(new BoxGeometry(3.25, 0.17, 0.18), materials.poleWood);
    crossarm.position.y = 7.75;
    crossarm.castShadow = true;
    pole.add(crossarm);

    for (const x of [-1.3, 0, 1.3]) {
      const insulator = new Mesh(
        new CylinderGeometry(0.055, 0.075, 0.2, 6),
        materials.glass,
      );
      insulator.position.set(x, 7.96, 0);
      pole.add(insulator);
    }

    if (index % 4 === 0) {
      const transformer = new Mesh(
        new CylinderGeometry(0.31, 0.34, 0.95, 9),
        materials.metalDark,
      );
      transformer.position.set(0.62, 6.6, 0);
      transformer.castShadow = true;
      pole.add(transformer);
    }

    // Step bolts give the silhouettes a little more texture.
    for (let s = 0; s < 6; s += 1) {
      const bolt = new Mesh(new BoxGeometry(0.5, 0.04, 0.04), materials.metalDark);
      bolt.position.set(0, 1.2 + s * 0.9, 0);
      bolt.rotation.y = s % 2 ? Math.PI / 2 : 0;
      pole.add(bolt);
    }

    group.add(pole);
    polePositions.set(index, { at, y });
    addCollider({ x: at.x, z: at.z, radius: 0.45 });
    avoidCircles.push({ x: at.x, z: at.z, radius: 0.45 });
  }

  // Three gentle catenary wires run to the next pole in line.
  for (const index of poleIndices) {
    const here = polePositions.get(index);
    if (!here) continue;
    const zNext = (index + 1) * POLE_SPACING + 17;
    // A pole is skipped over a bridge or a bore — or left out entirely in wheat
    // country — so `polePositions` has no entry for it. If the next pole in the
    // grid was skipped, there is nothing to string this span to: the wire used
    // to be drawn anyway and hung half-floating off the last real pole at the
    // edge of the wheat field.
    const next = polePositions.get(index + 1);
    if (!next) continue;
    // Only string a span when the whole run is clear of structures too (a pole
    // can stand on either side of a bridge, with the bridge in between).
    let blocked = false;
    for (let z = here.at.z; z <= zNext; z += 4) {
      if (isStructure(z)) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    const nextAt = next.at;
    for (const lateral of [-1.3, 1.3]) {
      const normalHere = roadNormal(here.at.z);
      const normalNext = roadNormal(next.at.z);
      const points = [];
      for (let s = 0; s <= 10; s += 1) {
        const t = s / 10;
        const x = MathUtils.lerp(here.at.x + normalHere.x * lateral, nextAt.x + normalNext.x * lateral, t);
        const z = MathUtils.lerp(here.at.z + normalHere.z * lateral, nextAt.z + normalNext.z * lateral, t);
        const top = MathUtils.lerp(here.y + 8.05, next.y + 8.05, t);
        const sag = Math.sin(Math.PI * t) * 0.85;
        points.push(new Vector3(x, top - sag, z));
      }
      const wireGeometry = new BufferGeometry().setFromPoints(points);
      const wire = new Line(wireGeometry, materials.wire);
      group.add(wire);
    }
    // A low center wire carries the line into the distance.
    const points = [];
    for (let s = 0; s <= 8; s += 1) {
      const t = s / 8;
      const x = MathUtils.lerp(here.at.x, nextAt.x, t);
      const z = MathUtils.lerp(here.at.z, nextAt.z, t);
      const top = MathUtils.lerp(here.y + 6.42, next.y + 6.42, t);
      points.push(new Vector3(x, top - Math.sin(Math.PI * t) * 0.55, z));
    }
    const lowWire = new Line(new BufferGeometry().setFromPoints(points), materials.wire);
    group.add(lowWire);
  }

  // White reflector stakes sit just beyond the gravel.
  for (let z = Math.ceil(z0 / 23) * 23; z < z1; z += 23) {
    if (isStructure(z)) continue;
    const side = Math.round(z / 23) % 2 === 0 ? -1 : 1;
    const at = roadSidePoint(z, side, 7.2);
    const y = heightAt(at.x, at.z);
    const stake = new Group();
    stake.position.set(at.x, y, at.z);
    stake.rotation.y = roadAngle(z);
    const post = new Mesh(new BoxGeometry(0.09, 0.78, 0.055), materials.reflectorWhite);
    post.position.y = 0.39;
    stake.add(post);
    const reflector = new Mesh(new BoxGeometry(0.07, 0.13, 0.065), materials.reflectorRed);
    reflector.position.set(0, 0.66, 0.01);
    stake.add(reflector);
    group.add(stake);
  }

  // Old mile markers appear at longer intervals.
  for (let z = Math.ceil(z0 / 126) * 126; z < z1; z += 126) {
    if (isStructure(z)) continue;
    const at = roadSidePoint(z, -1, 8.1);
    const y = heightAt(at.x, at.z);
    const marker = new Group();
    marker.position.set(at.x, y, at.z);
    marker.rotation.y = Math.PI + roadAngle(z);
    const plate = new Mesh(new BoxGeometry(0.42, 0.72, 0.04), materials.mileMarker);
    plate.position.y = 1.05;
    marker.add(plate);
    const stem = new Mesh(new BoxGeometry(0.08, 1.0, 0.08), materials.metalDark);
    stem.position.y = 0.45;
    marker.add(stem);
    group.add(marker);
  }

  return group;
}
