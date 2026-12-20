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
} from 'three';
import { buildVehicle } from './vehicles.js';
import { loadModelTemplate, instantiate, modelUrl } from './models.js';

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
      // A player who uploads a new model gets a new version string; swap the
      // body when that happens, without touching anything else about them.
      const wanted = player.skin ?? null;
      if (entry.modelVersion !== wanted) this.applyModel(entry, player, wanted);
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

    // Where an uploaded model goes. It starts hidden; the default figure stands
    // in until the file has arrived (or forever, if there is none).
    const modelHolder = new Group();
    modelHolder.visible = false;
    group.add(modelHolder);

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
      name: player.name,
      account: player.account,
      modelVersion: undefined,
      modelHolder,
      figure,
      loadedModel: null,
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

  /**
   * Points one player at a model version (or at nothing).
   *
   * Loading is asynchronous and a player can leave, or upload again, while the
   * file is still coming: the version is compared again when it resolves, and a
   * stale result is dropped instead of being attached to the wrong body.
   */
  applyModel(entry, player, version) {
    entry.modelVersion = version;
    entry.modelHolder.visible = false;
    if (entry.loadedModel) {
      this.disposeObject(entry.loadedModel);
      entry.loadedModel = null;
    }
    if (!version) {
      entry.figure.visible = !entry.carMode;
      return;
    }
    const url = modelUrl(player.account, version);
    loadModelTemplate(url)
      .then((template) => {
        // Anything could have happened while this was in flight.
        if (entry.modelVersion !== version || !this.players.has(player.id)) return;
        const body = instantiate(template);
        entry.modelHolder.add(body);
        entry.loadedModel = body;
        entry.modelHolder.visible = true;
        entry.figure.visible = false;
      })
      .catch(() => {
        // Leave the default walker in place: a broken upload must not turn a
        // player invisible.
      });
  }

  /** Frees a loaded model without touching the shared template. */
  disposeObject(object) {
    object.traverse((node) => {
      if (!node.isMesh && !node.isSkinnedMesh) return;
      node.geometry?.dispose?.();
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      // Materials belong to the template, so they are shared between clones and
      // must not be disposed here — only geometries are ours.
      void materials;
    });
    object.removeFromParent();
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

  /**
   * Whom a stab from `origin` along `direction` hits first, and where.
   *
   * `origin` is the eye, `direction` the aim. Only the nearest remote walker
   * is reported, with the part it was hit on ('upper' above the hip line, else
   * 'other') and its connection id. Returns null when nobody is in the way.
   */
  hitTest(origin, direction, maxDistance = 2.4) {
    const originY = origin.y;
    const dirX = direction.x;
    const dirY = direction.y;
    const dirZ = direction.z;
    let best = null;
    let bestT = maxDistance;
    for (const [id, entry] of this.players) {
      if (entry.carMode) continue;
      const position = entry.group.position;
      const dx = position.x - origin.x;
      const dy = position.y - originY;
      const dz = position.z - origin.z;
      // The figure is about 1.775 m tall and 0.6 m wide: a cheap box test
      // first, so the loop never touches the render graph unless somebody is
      // roughly in front of the blade.
      if (Math.abs(dx) > 1.2 || Math.abs(dz) > 1.2) continue;
      if (dy > 2.2 || dy < -0.4) continue;
      // How far along the (normalized) aim the figure's middle sits.
      const t = dx * dirX + dz * dirZ;
      if (t <= 0 || t > bestT) continue;
      // Perpendicular distance from the ray to the figure's centre.
      const perpX = dx - t * dirX;
      const perpZ = dz - t * dirZ;
      if (Math.hypot(perpX, perpZ) > 0.6) continue;
      const localY = originY + t * dirY - position.y;
      best = { id, part: localY >= 1.775 * 0.36 ? 'upper' : 'other', distance: t };
      bestT = t;
    }
    return best;
  }

  update(dt) {
    const ease = 1 - Math.exp(-10 * dt);
    for (const entry of this.players.values()) {
      const position = entry.group.position;
      position.x += (entry.target.x - position.x) * ease;
      position.y += (entry.target.y - position.y) * ease;
      position.z += (entry.target.z - position.z) * ease;
      let delta = entry.yaw - entry.group.rotation.y;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      entry.group.rotation.y += delta * ease;
      const custom = Boolean(entry.loadedModel);
      entry.figure.visible = !entry.carMode && !custom;
      entry.modelHolder.visible = !entry.carMode && custom;
      entry.car.visible = entry.carMode;
      // An uploaded model is normalised to 1.75 m, so its head sits a little
      // lower than the built-in walker's.
      entry.sprite.position.y = entry.carMode ? 2.5 : custom ? 2.0 : 2.1;
    }
  }

  get count() {
    return this.players.size;
  }

  dispose() {
    for (const id of [...this.players.keys()]) this.remove(id);
  }
}
