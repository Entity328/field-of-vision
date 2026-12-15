// Other walkers. Each one is a small figure with a name over its head — or the
// same low-poly car the county is littered with, when its driver is driving.
// Snapshots arrive eight times a second, so positions are eased toward the last
// one; at walking speed that reads as motion instead of teleporting.
import {
  CanvasTexture,
  Color,
  Group,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { buildVehicle } from './vehicles.js';
import { buildSkin, skinHeight, DEFAULT_SKIN_ID } from './skins/index.js';

const COATS = [0x9d6a4e, 0x4e6a7c, 0x6f7c52, 0x7c5f7c, 0x8a7a52];

function labelTexture(name) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, 256, 64);
  ctx.font = '600 30px "Noto Sans SC Variable", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const width = Math.min(236, Math.max(64, ctx.measureText(name).width + 30));
  ctx.fillStyle = 'rgba(12,16,13,0.74)';
  ctx.beginPath();
  ctx.roundRect?.(128 - width / 2, 12, width, 40, 12);
  if (!ctx.roundRect) ctx.rect(128 - width / 2, 12, width, 40);
  ctx.fill();
  ctx.fillStyle = '#f0e6cd';
  ctx.fillText(name, 128, 33);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

export class RemotePlayers {
  constructor({ scene, materials }) {
    this.scene = scene;
    this.materials = materials;
    this.players = new Map();
  }

  /**
   * A roster replaces everything; a leave event removes one; null means leave.
   * A figure is skipped if it is this connection (`selfId`) **or** this account
   * (`selfAccount`): a reload can leave the old socket alive for a moment, and
   * nobody wants to meet themselves on the road.
   */
  setRoster(list, { selfId, selfAccount, leaveId } = {}) {
    if (list === null) {
      if (leaveId !== undefined && leaveId !== null) this.remove(leaveId);
      return;
    }
    const seen = new Set();
    for (const player of list) {
      if (player.id === selfId) continue;
      if (selfAccount !== undefined && player.account === selfAccount) continue;
      seen.add(player.id);
      const entry = this.players.get(player.id) ?? this.create(player);
      entry.target.set(player.x, player.y, player.z);
      entry.yaw = player.yaw;
      entry.carMode = !!player.car;
    }
    for (const id of [...this.players.keys()]) if (!seen.has(id)) this.remove(id);
  }

  create(player) {
    const group = new Group();
    // The body comes from the skin registry. An id this client does not know
    // falls back to the default walker, so a player can never be invisible just
    // because they are wearing something this build has never heard of.
    const skinId = typeof player.skin === 'string' ? player.skin : DEFAULT_SKIN_ID;
    const tint = new Color(COATS[player.id % COATS.length]);
    const { object: figure } = buildSkin(skinId, { tint });
    group.add(figure);

    const car = buildVehicle(
      { x: 0, y: 0, z: 0, yaw: 0, color: player.id % 5, abandoned: false },
      this.materials,
    );
    car.visible = false;
    car.position.set(0, 0, 0);
    group.add(car);

    const sprite = new Sprite(
      new SpriteMaterial({ map: labelTexture(player.name), transparent: true, depthWrite: false }),
    );
    sprite.scale.set(2.4, 0.6, 1);
    // The plate hangs above the head of whatever skin is being worn.
    sprite.position.set(0, skinHeight(skinId) + 0.24, 0);
    group.add(sprite);

    group.position.set(player.x, player.y, player.z);
    this.scene.add(group);
    const entry = {
      name: player.name,
      skin: skinId,
      skinHeight: skinHeight(skinId),
      group,
      figure,
      car,
      sprite,
      target: new Vector3(player.x, player.y, player.z),
      yaw: player.yaw,
      carMode: false,
    };
    this.players.set(player.id, entry);
    return entry;
  }

  /**
   * Who is around, in a stable order, for the teleport picker: connection id,
   * display name, and how far away they are (nearer first, because the people
   * you can see are the ones you want to ask).
   */
  list(origin = null) {
    const out = [];
    for (const [id, entry] of this.players) {
      const name = entry.name ?? '漫游者';
      const dx = origin ? entry.group.position.x - origin.x : 0;
      const dz = origin ? entry.group.position.z - origin.z : 0;
      out.push({ id, name, distance: Math.hypot(dx, dz) });
    }
    out.sort((a, b) => a.distance - b.distance || a.id - b.id);
    return out;
  }

  remove(id) {
    const entry = this.players.get(id);
    if (!entry) return;
    this.scene.remove(entry.group);
    entry.group.traverse((object) => {
      if (object.isMesh) object.geometry.dispose();
      if (object.material?.map) object.material.map.dispose();
      if (object.material) object.material.dispose();
    });
    this.players.delete(id);
  }

  update(dt) {
    const ease = 1 - Math.exp(-10 * dt);
    this.elapsed = (this.elapsed ?? 0) + dt;
    for (const entry of this.players.values()) {
      const position = entry.group.position;
      position.x += (entry.target.x - position.x) * ease;
      position.y += (entry.target.y - position.y) * ease;
      position.z += (entry.target.z - position.z) * ease;
      let delta = entry.yaw - entry.group.rotation.y;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      entry.group.rotation.y += delta * ease;
      entry.figure.visible = !entry.carMode;
      entry.car.visible = entry.carMode;
      // The plate rides just above whatever head the skin has, and a little
      // higher when its wearer is in a car.
      entry.sprite.position.y = (entry.carMode ? entry.skinHeight + 0.9 : entry.skinHeight + 0.24);
      // Skins may animate themselves: a tail, a sway, a bob. Optional, and only
      // called for the figure that is actually on screen.
      if (entry.figure.visible) entry.figure.userData?.animate?.(dt, this.elapsed);
    }
  }

  get count() {
    return this.players.size;
  }

  dispose() {
    for (const id of [...this.players.keys()]) this.remove(id);
  }
}
