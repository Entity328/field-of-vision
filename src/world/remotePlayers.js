// Other walkers. Each one is a small figure with a name over its head — or the
// same low-poly car the county is littered with, when its driver is driving.
// Snapshots arrive eight times a second, so positions are eased toward the last
// one; at walking speed that reads as motion instead of teleporting.
import {
  BoxGeometry,
  CanvasTexture,
  Group,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { buildVehicle } from './vehicles.js';

const COATS = [0x9d6a4e, 0x4e6a7c, 0x6f7c52, 0x7c5f7c, 0x8a7a52];

// Where each spare seat sits beside the driver's car, in the car's own frame
// (x lateral, z longitudinal). Seat 0 is the driver and is not in this table.
const SEAT_OFFSETS = {
  1: { x: -0.6, z: 0.6 },
  2: { x: 0.62, z: -1.15 },
  3: { x: -0.62, z: -1.15 },
};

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
      // A car is seat 0 (the driver) plus three passengers. When a passenger
      // references a driver's carId, their figure is parked beside that car
      // instead of walking; until boarding exists there is only ever a driver.
      entry.carId = player.car || null;
      entry.seat = player.seat ?? (entry.carId ? 0 : -1);
      entry.carMode = !!entry.carId && entry.seat === 0;
      entry.passengerMode = !!entry.carId && entry.seat >= 1;
    }
    for (const id of [...this.players.keys()]) if (!seen.has(id)) this.remove(id);
  }

  create(player) {
    const group = new Group();
    const coat = new MeshStandardMaterial({ color: COATS[player.id % COATS.length], roughness: 0.88 });
    const skin = new MeshStandardMaterial({ color: 0xd8ab84, roughness: 0.82 });
    const dark = new MeshStandardMaterial({ color: 0x30363a, roughness: 0.94 });
    const figure = new Group();
    const part = (geometry, material, y, x = 0, z = 0) => {
      const mesh = new Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      figure.add(mesh);
    };
    part(new BoxGeometry(0.18, 0.64, 0.22), dark, 0.32, -0.13);
    part(new BoxGeometry(0.18, 0.64, 0.22), dark, 0.32, 0.13);
    part(new BoxGeometry(0.52, 0.74, 0.34), coat, 1.02);
    part(new BoxGeometry(0.13, 0.52, 0.16), coat, 1.04, -0.33);
    part(new BoxGeometry(0.13, 0.52, 0.16), coat, 1.04, 0.33);
    part(new SphereGeometry(0.155, 8, 6), skin, 1.62);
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
    sprite.position.set(0, 2.1, 0);
    group.add(sprite);

    group.position.set(player.x, player.y, player.z);
    this.scene.add(group);
    const entry = {
      group,
      figure,
      car,
      sprite,
      target: new Vector3(player.x, player.y, player.z),
      yaw: player.yaw,
      carId: null,
      seat: -1,
      carMode: false,
      passengerMode: false,
    };
    this.players.set(player.id, entry);
    return entry;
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
    // Find each driver (seat 0) so a passenger can ride beside them.
    const drivers = new Map();
    for (const entry of this.players.values()) {
      if (entry.carMode) drivers.set(entry.carId, entry);
    }
    for (const entry of this.players.values()) {
      const position = entry.group.position;
      position.x += (entry.target.x - position.x) * ease;
      position.y += (entry.target.y - position.y) * ease;
      position.z += (entry.target.z - position.z) * ease;
      let delta = entry.yaw - entry.group.rotation.y;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      entry.group.rotation.y += delta * ease;
      const driver = entry.passengerMode ? drivers.get(entry.carId) : null;
      if (driver) {
        // A passenger sits in one of the three spare seats, offset from the
        // driver's car in its own frame and turned to face the same way.
        const offset = SEAT_OFFSETS[entry.seat] ?? SEAT_OFFSETS[1];
        const cos = Math.cos(driver.group.rotation.y);
        const sin = Math.sin(driver.group.rotation.y);
        entry.figure.visible = true;
        entry.car.visible = false;
        entry.figure.position.set(
          offset.x * cos + offset.z * sin,
          0,
          -offset.x * sin + offset.z * cos,
        );
        entry.sprite.position.y = 2.1;
      } else {
        entry.figure.visible = !entry.carMode;
        entry.car.visible = entry.carMode;
        entry.sprite.position.y = entry.carMode ? 2.5 : 2.1;
      }
    }
  }

  get count() {
    return this.players.size;
  }

  dispose() {
    for (const id of [...this.players.keys()]) this.remove(id);
  }
}
