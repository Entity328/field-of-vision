// Other walkers. Each one is a small figure with a name over its head — or the
// same low-poly car the county is littered with, when its driver is driving.
// Snapshots arrive eight times a second, so positions are eased toward the last
// one; at walking speed that reads as motion instead of teleporting.
import {
  BoxGeometry,
  CanvasTexture,
  DoubleSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  NearestFilter,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { buildVehicle } from './vehicles.js';
import { SKIN_SCALE, SKIN_SIZE, drawDefaultSkin, hasOverlayPixels, loadSkinCanvas } from './skins.mjs';

// Outfit palettes: each walker draws one by connection id, so a county of
// strangers does not look like a uniform.
const PALETTES = [
  { coat: '#6f7c52', hair: '#3d3630', pants: '#4a4a52' },
  { coat: '#4e6a7c', hair: '#6e5566', pants: '#3f3a44' },
  { coat: '#9d6a4e', hair: '#5c4a3a', pants: '#46403a' },
  { coat: '#7c5f7c', hair: '#2e2a30', pants: '#3a3a42' },
  { coat: '#8a7a52', hair: '#4a3a38', pants: '#40444a' },
];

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

/** One day a year, the head sinks back onto the chest — see main.js. */
let aprilFools = false;

export class RemotePlayers {
  constructor({ scene, materials }) {
    this.scene = scene;
    this.materials = materials;
    this.players = new Map();
    // accountId -> skin data URL, shared by the county.
    this.skins = new Map();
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
    const entry = this.buildFigure(player);
    this.players.set(player.id, entry);
    // A real Minecraft skin replaces the generated one: the roster may carry a
    // `skin` URL (future), or the walker can set one locally per account.
    entry.account = player.account;
    this.applySkin(entry, player.skin ?? this.skinFor(player.account));
    return entry;
  }

  /**
   * Builds one blocky walker: the shared figure builder, so remote walkers and
   * the local walker's third-person body are made of exactly the same boxes.
   * The returned entry carries everything the skin painter needs.
   */
  buildFigure(player) {
    const group = new Group();
    // A Minecraft-style blocky walker: head, torso, arms and legs are boxes
    // textured from a 64x64 skin. Each walker draws one palette tint; a real
    // MC skin URL can replace the generated one (see skins.mjs).
    const skinCanvas = document.createElement('canvas');
    drawDefaultSkin(skinCanvas, PALETTES[player.id % PALETTES.length]);
    const skinTexture = new CanvasTexture(skinCanvas);
    skinTexture.magFilter = NearestFilter;
    skinTexture.minFilter = NearestFilter;
    skinTexture.colorSpace = SRGBColorSpace;
    const skinMaterial = new MeshStandardMaterial({ map: skinTexture, roughness: 0.85 });
    // The second skin layer (hat, jacket, sleeves, pants overlay) shares the
    // same texture but draws as a slightly larger, transparent box around each
    // part; it is invisible until a skin with overlay pixels arrives.
    const overlayMaterial = new MeshStandardMaterial({
      map: skinTexture,
      roughness: 0.85,
      transparent: true,
      alphaTest: 0.05,
      side: DoubleSide,
    });
    overlayMaterial.visible = false;
    const figure = new Group();
    const S = SKIN_SCALE;

    /**
     * A box with Minecraft skin UVs: (u,v) is the layout origin of a
     * w x h x d box. BoxGeometry face order: +x, -x, +y, -y, +z, -z; each
     * face gets its rect from the classic unwrap:
     *   right (d,h) at (u, v+d), left (d,h) at (u+d+w, v+d),
     *   top (w,d) at (u+d, v), bottom (w,d) at (u+d+w, v),
     *   front (w,h) at (u+d, v+d), back (w,h) at (u+d+w+d, v+d).
     */
    const part = (w, h, d, u, v, x, y, z, grow = 0, parent = figure) => {
      // `grow` inflates the BOX only; the UVs still come from the w x h x d
      // layout, so an overlay part samples its own rect exactly.
      const geo = new BoxGeometry((w + grow) * S, (h + grow) * S, (d + grow) * S);
      const uv = geo.attributes.uv;
      const W = SKIN_SIZE; const H = SKIN_SIZE;
      const face = (fi, fu, fv, fw, fh) => {
        // Each face spans two triangles; four vertices, uv order:
        // (0,1) (1,1) (0,0) (1,0) — map onto the rect with a 1px inset
        // guard against bleeding.
        const e = 0.01;
        const l = (fu + e) / W; const r = (fu + fw - e) / W;
        const t = 1 - (fv + e) / H; const b = 1 - (fv + fh - e) / H;
        uv.setXY(fi * 4 + 0, l, t);
        uv.setXY(fi * 4 + 1, r, t);
        uv.setXY(fi * 4 + 2, l, b);
        uv.setXY(fi * 4 + 3, r, b);
      };
      // +x is the box's RIGHT face (u..u+d), -x its left.
      face(0, u, v + d, d, h);
      face(1, u + d + w, v + d, d, h);
      face(2, u + d, v, w, d);
      face(3, u + d + w, v, w, d);
      face(4, u + d, v + d, w, h);
      face(5, u + d + w + d, v + d, w, h);
      const mesh = new Mesh(geo, skinMaterial);
      mesh.position.set(x * S, y * S, z * S);
      mesh.castShadow = true;
      parent.add(mesh);
      return mesh;
    };

    /**
     * The overlay twin of a part: the same box, grown by a skin pixel on every
     * side, textured from the part's overlay region — (u+32, v) for the hat,
     * (u, v+16) etc. for the clothing overlays. Transparent pixels drop out,
     * so a plain skin leaves the layer invisible.
     */
    // Overlay UV origins travel with each call (hat @+32,0; clothes @0/+16,32),
    // so this helper is a straight resize-and-retint of `part`.
    const overlayPart = (w, h, d, u, v, x, y, z, parent = figure) => {
      const mesh = part(w, h, d, u, v, x, y, z, 1, parent);
      mesh.material = overlayMaterial;
      mesh.castShadow = false;
      return mesh;
    };

    // Layout (pixels, MC classic): head 8x8x8 @(0,0); torso 8x12x4 @(16,16);
    // right arm 4x12x4 @(40,16); right leg 4x12x4 @(0,16). The left limbs
    // mirror the right ones (the generated skin paints both identically).
    // Origins: the figure's feet are at y=0; head centre ≈ 28px up.
    const torso = part(8, 12, 4, 16, 16, 0, 18, 0); // torso

    /**
     * A limb hangs from a pivot group: the arm turns at the shoulder, the leg
     * at the hip, the head at the neck. The boxes are placed BELOW their pivot
     * (negative local y), so rotating the group swings the whole limb — which
     * is what makes walking and punching read as motion instead of a sliding
     * statue.
     */
    const limb = (w, h, d, u, v, x, yCentre, z) => {
      const pivot = new Group();
      pivot.position.set(x * S, (yCentre + h / 2) * S, z * S);
      figure.add(pivot);
      part(w, h, d, u, v, 0, -h / 2, 0, 0, pivot);
      return pivot;
    };
    const limbOverlay = (pivot, w, h, d, u, v) => {
      overlayPart(w, h, d, u, v, 0, -h / 2, 0, pivot);
    };

    const headPivot = new Group();
    headPivot.position.set(0, 24 * S, 0);
    figure.add(headPivot);
    // The head hangs above the neck pivot: its centre is +4 px from the pivot,
    // not -4 (below it) like the arms and legs. Getting that sign wrong put the
    // head at chest height and left a head-shaped hole between the shoulders.
    part(8, 8, 8, 0, 0, 0, 4, 0, 0, headPivot);
    overlayPart(8, 8, 8, 32, 0, 0, 4, 0, headPivot);

    const armR = limb(4, 12, 4, 40, 16, -6, 18, 0);
    const armL = limb(4, 12, 4, 32, 48, 6, 18, 0);
    const legR = limb(4, 12, 4, 0, 16, -2, 6, 0);
    const legL = limb(4, 12, 4, 16, 48, 2, 6, 0);
    // The second skin layer, part for part, hung on the same pivots. Overlay
    // UV origins per the modern 64x64 format: hat @(32,0), jacket @(16,32),
    // right sleeve @(40,32), left sleeve @(48,48), right pants @(0,32),
    // left pants @(0,48).
    limbOverlay(armR, 4, 12, 4, 40, 32);
    limbOverlay(armL, 4, 12, 4, 48, 48);
    limbOverlay(legR, 4, 12, 4, 0, 32);
    limbOverlay(legL, 4, 12, 4, 0, 48);
    overlayPart(8, 12, 4, 16, 32, 0, 18, 0);   // jacket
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
      id: player.id,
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
      limbs: { armR, armL, legR, legL, head: headPivot, torso },
      walkPhase: 0,
      swingAt: 0,
      speed: 0,
      skinCanvas,
      skinTexture,
      overlayMaterial,
      paletteIndex: player.id % PALETTES.length,
      account: player.account,
    };
    this.applyAprilFools(entry);
    return entry;
  }

  /**
   * The skin this walker should wear: the county's copy (shared by the server,
   * so everyone sees the same face), else a locally stored one.
   */
  skinFor(account) {
    if (account === undefined || account === null) return null;
    if (this.skins.has(account)) return this.skins.get(account);
    try {
      const map = JSON.parse(localStorage.getItem('wf-skins') ?? '{}');
      return map[account] ?? null;
    } catch {
      return null;
    }
  }

  /** Adopts every skin the county sent with its hello. */
  setSkins(map) {
    if (!map || typeof map !== 'object') return;
    for (const [account, url] of Object.entries(map)) {
      this.skins.set(Number(account), url);
    }
    for (const entry of this.players.values()) {
      if (entry.account === undefined) continue;
      if (this.skins.has(entry.account)) this.applySkin(entry, this.skins.get(entry.account));
    }
  }

  /** One walker changed their skin: repaint that figure only. */
  setSkin(account, url) {
    if (account === undefined || account === null) return;
    if (url) this.skins.set(Number(account), url);
    else this.skins.delete(Number(account));
    for (const entry of this.players.values()) {
      if (entry.account !== Number(account)) continue;
      this.applySkin(entry, url);
    }
  }

  /**
   * Paints a skin URL onto a figure. A null URL restores that walker's
   * generated default, so dropping your skin is visible to everyone too.
   */
  applySkin(entry, url) {
    if (!entry) return;
    if (!url) {
      entry.skinCanvas.getContext('2d').clearRect(0, 0, SKIN_SIZE, SKIN_SIZE);
      drawDefaultSkin(entry.skinCanvas, PALETTES[(entry.paletteIndex ?? 0) % PALETTES.length]);
      entry.skinTexture.needsUpdate = true;
      this.setOverlayVisible(entry, false);
      return;
    }
    loadSkinCanvas(url).then((canvas) => {
      if (!canvas) return;
      // The figure may have been removed or replaced while the image loaded.
      if (entry.group.parent !== this.scene) return;
      entry.skinCanvas.getContext('2d').clearRect(0, 0, SKIN_SIZE, SKIN_SIZE);
      entry.skinCanvas.getContext('2d').drawImage(canvas, 0, 0);
      entry.skinTexture.needsUpdate = true;
      // A modern skin may carry a second layer (hat, jacket, sleeves). It is
      // only drawn when the sheet actually has overlay pixels — the generated
      // defaults leave the layer empty, and an invisible box is still a cost.
      this.setOverlayVisible(entry, hasOverlayPixels(canvas));
    });
  }

  /** Shows or hides one figure's second skin layer. */
  setOverlayVisible(entry, visible) {
    if (!entry?.overlayMaterial) return;
    entry.overlayMaterial.visible = Boolean(visible);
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

  update(dt, time) {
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
      // The skin's face is on the +z side of the box, while a walker's forward
      // is (-sin yaw, -cos yaw): turning the figure by yaw + PI aligns the face
      // with the direction of travel. Without the extra half turn every remote
      // walker walked backwards — which read as a front/back flipped skin.
      let delta = entry.yaw + Math.PI - entry.group.rotation.y;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      entry.group.rotation.y += delta * ease;
      // Motion: a walk cycle driven by how fast the figure is actually moving,
      // and a punch when `swingAt` is recent. Snapshot easing gives a natural
      // speed: a walker standing still reads 0, a sprinter close to full.
      const speed = dt > 0 ? Math.hypot(position.x - (entry.poseX ?? position.x), position.z - (entry.poseZ ?? position.z)) / dt : 0;
      entry.poseX = position.x;
      entry.poseZ = position.z;
      entry.speed = speed;
      this.poseFigure(entry, dt, entry.id ?? 0);
      const driver = entry.passengerMode ? drivers.get(entry.carId) : null;
      if (driver) {
        // A passenger sits in one of the three spare seats, offset from the
        // driver's car in its own frame and turned to face the same way.
        const offset = SEAT_OFFSETS[entry.seat] ?? SEAT_OFFSETS[1];
        // Seat offsets are in the CAR's frame: use the driver's yaw, not the
        // figure's rotation (which carries the extra half turn above).
        const cos = Math.cos(driver.yaw);
        const sin = Math.sin(driver.yaw);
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

  /**
   * Poses one figure. `speed` is metres per second of travel; the walk cycle
   * only reads at a walking pace, so it is clamped. A punch plays for 350 ms:
   * the right arm whips forward and back, independent of the legs.
   */
  poseFigure(entry, dt, seed = 0) {
    const limbs = entry?.limbs;
    if (!limbs) return;
    const now = performance.now();
    const speed = entry.speed ?? 0;
    const moving = speed > 0.25 && entry.figure?.visible !== false;
    entry.walkPhase = (entry.walkPhase ?? 0) + (moving ? Math.min(speed, 5.2) * dt * 2.6 : 0);
    const stride = moving ? Math.min(1, speed / 4.2) : 0;
    const phase = Math.sin(entry.walkPhase);
    // A punch overrides the arm it uses: the right one swings from the shoulder.
    const swing = entry.swingAt ? (now - entry.swingAt) / 350 : 9;
    const punch = swing >= 0 && swing < 1 ? -Math.sin(swing * Math.PI) * 1.9 : 0;
    limbs.armR.rotation.x = phase * 0.62 * stride + punch;
    limbs.armL.rotation.x = -phase * 0.62 * stride;
    limbs.legR.rotation.x = -phase * 0.7 * stride;
    limbs.legL.rotation.x = phase * 0.7 * stride;
    limbs.head.rotation.z = Math.sin(now * 0.0014 + seed) * 0.04;
    limbs.head.rotation.x = moving ? Math.sin(entry.walkPhase * 2) * 0.04 : 0;
    // A tiny vertical bob while walking (feet plant, body lifts).
    const bob = moving ? Math.abs(Math.sin(entry.walkPhase)) * 0.035 * stride : 0;
    entry.figure.position.y = bob;
  }

  /** Somebody swung at the air or at somebody: play the punch on their figure. */
  swing(id) {
    const entry = this.players.get(id);
    if (entry) entry.swingAt = performance.now();
  }

  setAprilFools(on) {
    aprilFools = Boolean(on);
  }

  /** Flips one figure's head between neck (normal) and chest (April 1st). */
  applyAprilFools(entry) {
    const head = entry?.limbs?.head;
    if (!head) return;
    // 4 skin-pixels above the pivot is where a head belongs; −4 px is the old
    // bug. Positions are metres (× SKIN_SCALE): 4 raw would throw the head
    // four metres into the sky, which is exactly what a screenshot showed.
    const want = (aprilFools ? -4 : 4) * SKIN_SCALE;
    for (const child of head.children) child.position.y = want;
  }

  get count() {
    return this.players.size;
  }

  dispose() {
    for (const id of [...this.players.keys()]) this.remove(id);
  }
}
