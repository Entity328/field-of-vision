import { MathUtils, Vector3 } from 'three';
import {
  CAR_MAX_SPEED,
  CAR_REVERSE_SPEED,
  FUEL_MAX,
  PLAYER_EYE,
  PLAYER_MAX_HP,
  PLAYER_RADIUS,
  SPRINT_SPEED,
  WALK_SPEED,
} from '../core/constants.js';
import { CAR_BOX } from '../world/vehicles.js';

const FORWARD = new Vector3();
const RIGHT = new Vector3();
const MOVE = new Vector3();

/** The weight the walker can carry before a future system says "enough". */
const INVENTORY_MAX_KG = 20;

function damp(current, target, lambda, dt) {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

export class Player {
  constructor({ camera, world, canvas, onLockChange }) {
    this.camera = camera;
    this.world = world;
    this.canvas = canvas;
    this.onLockChange = onLockChange;
    this.position = new Vector3();
    this.velocity = new Vector3();
    this.feetY = 0;
    this.yaw = Math.PI;
    this.pitch = -0.02;
    // Third person: null = first person (the normal walk); 'back' = over the
    // shoulder looking forward; 'front' = in front, looking back at the face.
    this.viewMode = null;
    this.keys = new Set();
    this.locked = false;
    this.active = false;
    this.onGround = true;
    this.bobTime = 0;
    this.bobAmount = 0;
    this.baseFov = 68;
    this.sprintFov = 76;
    this.currentFov = 68;
    this.stepDistance = 0;
    this.onFootstep = null;
    this.mouseSensitivity = 0.0021;
    this.touchSensitivity = 0.005;
    this.distanceTravelled = 0;
    // Touch input: an analog stick vector plus a one-shot jump request. They
    // are merged with the keyboard in update(), so a phone and a laptop run
    // exactly the same physics.
    this.analog = { x: 0, y: 0 };
    this.jumpQueued = false;
    // Fall damage: the highest feet-Y since the last time the walker stood on
    // something. The drop is measured from that peak, not from the previous
    // frame, so a long fall is judged by its whole height.
    this.fallPeakY = this.feetY;
    this.onFallDamage = null;
    this.touchSprint = false;
    // On a touch screen there is no pointer lock at all, so the player owns a
    // "virtual lock" instead: main.js only needs one boolean to know whether
    // the walk is live.
    this.touchMode = false;
    // Driving: null while walking. When set it holds the car's own state, so
    // the walking physics below never has to know a car exists.
    this.car = null;
    // A car can carry four people: the driver (seat 0) and three passengers
    // (seats 1..3). `carId` is what ties a passenger to a specific driver's
    // car in the shared world; until a passenger boards there is only ever the
    // driver, but the seat field is plumbed through so the capacity is real.
    this.carId = null;
    this.seat = 0;
    // The walker's inventory. Presentational only for now: there is no pickup
    // or drop logic yet, just a place for future systems to hang item data and
    // a hard 20 kg weight cap. Each entry is { key, name, massKg, count }.
    this.inventory = {
      items: [],
      capacityKg: INVENTORY_MAX_KG,
    };
    // Health: a hundred points, one punch takes one, zero means death. The HUD
    // bar mirrors this number; the server keeps its own copy as the referee.
    // Resist (抗性) sits beside it: a syringe costs 20 of it, and it trickles
    // back at one point every twenty seconds.
    this.hp = PLAYER_MAX_HP;
    this.resist = 100;
    this.dead = false;
    this.injecting = false;
    this.onHealthChange = null;
    this.onResistChange = null;
    this.onDeath = null;
    this.cameraLift = 0;
    this.eyeY = null;
    this.eyeTarget = null;
    this.setSpawn(world.getSpawn());
    this.bindEvents();
  }

  setSpawn(spawn) {
    this.spawn = spawn;
    this.position.set(spawn.x, spawn.y + PLAYER_EYE, spawn.z);
    this.feetY = spawn.y;
    this.yaw = spawn.yaw;
    this.pitch = -0.025;
    this.velocity.set(0, 0, 0);
    this.fallPeakY = spawn.y;
    this.eyeY = this.position.y;
    this.camera.position.copy(this.position);
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.set(this.pitch, this.yaw, 0);
  }

  /**
   * Restores the inventory from saved resume data (server `positions` row).
   * Values are vetted so a hand-edited or corrupted payload cannot push a
   * negative mass or an impossible count in. No gameplay logic runs here yet —
   * this is just the data landing.
   */
  loadInventory(saved) {
    if (!Array.isArray(saved) || !saved.length) return;
    const items = [];
    for (const entry of saved) {
      if (!entry || typeof entry !== 'object') continue;
      const key = typeof entry.key === 'string' ? entry.key : '';
      const name = typeof entry.name === 'string' ? entry.name : key;
      const massKg = Number.isFinite(entry.massKg) ? Math.max(0, entry.massKg) : 0;
      const count = Number.isInteger(entry.count) ? Math.max(1, entry.count) : 1;
      if (key) items.push({ key, name, massKg, count });
    }
    this.inventory.items = items;
    this.inventory.capacityKg = INVENTORY_MAX_KG;
  }

  /** The total mass of the carried items, for the HUD's weight read-out. */
  carryMass() {
    let total = 0;
    for (const item of this.inventory.items) total += (item.massKg ?? 0) * (item.count ?? 1);
    return total;
  }


  bindEvents() {
    window.addEventListener('keydown', (event) => {
      if (!this.locked) return;
      // While the walker is typing in the chat or any field, the keys are for
      // the text box, not the road: do not move and do not swallow the input.
      const target = event.target;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      this.keys.add(event.code);
      if (['Space', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.code)) {
        event.preventDefault();
      }
    });
    window.addEventListener('keyup', (event) => {
      this.keys.delete(event.code);
    });
    window.addEventListener('blur', () => this.keys.clear());

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (!this.locked) this.keys.clear();
      if (this.onLockChange) this.onLockChange(this.locked);
    });
    document.addEventListener('pointerlockerror', () => {
      if (this.onLockChange) this.onLockChange(false);
    });

    document.addEventListener('mousemove', (event) => {
      // A touch device has no pointer lock; looking around is a finger drag.
      if (!this.locked || this.touchMode) return;
      this.yaw -= event.movementX * this.mouseSensitivity;
      this.pitch -= event.movementY * this.mouseSensitivity;
      this.pitch = MathUtils.clamp(this.pitch, -1.38, 1.38);
    });
  }

  requestLock() {
    if (this.touchMode) {
      if (!this.locked) {
        this.locked = true;
        this.onLockChange?.(true);
      }
      return;
    }
    if (document.pointerLockElement !== this.canvas) {
      this.canvas.requestPointerLock?.();
    }
  }

  releaseLock() {
    if (this.touchMode) {
      if (this.locked) {
        this.locked = false;
        this.clearAnalog();
        this.onLockChange?.(false);
      }
      return;
    }
    if (document.pointerLockElement) document.exitPointerLock?.();
  }

  /** Analog stick vector: x looks right, y walks forward, both in -1..1. */
  setAnalog(x, y) {
    this.analog.x = MathUtils.clamp(x, -1, 1);
    this.analog.y = MathUtils.clamp(y, -1, 1);
  }

  clearAnalog() {
    this.analog.x = 0;
    this.analog.y = 0;
    this.touchSprint = false;
    this.jumpQueued = false;
  }

  /** Drag-to-look, in CSS pixels. */
  addLook(dx, dy) {
    this.yaw -= dx * this.touchSensitivity;
    this.pitch = MathUtils.clamp(this.pitch - dy * this.touchSensitivity, -1.38, 1.38);
  }

  jump() {
    this.jumpQueued = true;
  }

  /** Steps into a parked car; returns false when it has no wheels to speak of. */
  enterVehicle(vehicle) {
    if (this.car) return false;
    this.world.takeVehicle(vehicle);
    this.car = {
      vehicle,
      x: vehicle.x,
      z: vehicle.z,
      y: vehicle.y,
      yaw: vehicle.yaw,
      speed: 0,
      fuel: vehicle.fuel ?? 0,
      maxFuel: FUEL_MAX,
    };
    // The driver's seat is 0; the other three seats wait for passengers. carId
    // ties the driver to their car in the shared world, so a passenger can ride
    // along even though boarding logic does not exist yet.
    this.carId = vehicle.worldKey || `car:${Math.floor(vehicle.z)}:${vehicle.side ?? -1}`;
    this.seat = 0;
    this.velocity.set(0, 0, 0);
    this.onGround = true;
    return true;
  }

  /** Steps out; the car keeps the spot and gets its collider back. */
  exitVehicle() {
    if (!this.car) return null;
    const car = this.car;
    const cos = Math.cos(car.yaw);
    const sin = Math.sin(car.yaw);
    // Out on the driver's side, a step clear of the door.
    const sideX = car.x - 1.9 * cos;
    const sideZ = car.z + 1.9 * sin;
    this.world.parkVehicle(car.vehicle, car.x, car.z, car.y, car.yaw);
    this.car = null;
    this.carId = null;
    this.seat = -1;
    this.position.set(sideX, car.y + PLAYER_EYE, sideZ);
    this.feetY = this.world.surfaceHeight(sideX, sideZ, car.y + 1) + 0.01;
    // Stepping out of a car is not a fall, wherever the car was parked.
    this.fallPeakY = this.feetY;
    this.velocity.set(0, 0, 0);
    this.onGround = true;
    this.cameraLift = 0;
    return car;
  }

  /** Fills the tank; the caller decides whether a pump is in reach. */
  refuel() {
    if (!this.car) return false;
    if (this.car.fuel >= this.car.maxFuel - 0.5) return false;
    this.car.fuel = this.car.maxFuel;
    return true;
  }

  /** The first carried oil canister, or null when the walker has none. */
  findOilCanister() {
    for (const item of this.inventory.items) {
      if (item.key === 'oilcan') return item;
    }
    return null;
  }

  /**
   * Takes an item into the bag, honouring the 20 kg cap. Returns null on
   * success or '背包已满' when the mass would not fit.
   */
  addItem(item) {
    if (!item || !item.key) return '不能拾起这个';
    const mass = (item.massKg ?? 0) * (item.count ?? 1);
    if (this.carryMass() + mass > this.inventory.capacityKg + 0.001) return '背包已满';
    this.inventory.items.push({ ...item, count: item.count ?? 1 });
    return null;
  }

  /**
   * Hands one item out of the bag to be dropped on the ground. The entry is
   * removed here; the caller places its model. Returns the entry, or null when
   * the index does not point at an item.
   */
  takeItemAt(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.inventory.items.length) return null;
    const [item] = this.inventory.items.splice(index, 1);
    return item ?? null;
  }

  /**
   * Moves one item to another position (a swap, so the displaced item lands
   * where the dragged one came from). This is how the quick bar works: slots
   * 0..2 are the bag's first three entries, so dragging a row onto a slot —
   * or onto another row — reorders the bag and the bar follows.
   */
  moveItem(from, to) {
    const list = this.inventory.items;
    if (!Number.isInteger(from) || !Number.isInteger(to)) return false;
    if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return false;
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    return true;
  }

  /**
   * A punch landed: one point of health gone. Returns the remaining hp, or
   * null when the walker was already down. Death is announced through
   * onDeath so main.js can run the respawn sequence.
   */
  hurt() {
    if (this.dead || !Number.isFinite(this.hp)) return null;
    this.hp = Math.max(0, this.hp - 1);
    this.onHealthChange?.(this.hp);
    if (this.hp === 0) {
      this.dead = true;
      this.onDeath?.();
    }
    return this.hp;
  }

  /** Server referee override: adopt the hp the county says this walker has. */
  setHealth(hp, dead = false) {
    const value = Number.isFinite(hp) ? Math.max(0, Math.min(PLAYER_MAX_HP, hp)) : PLAYER_MAX_HP;
    const wasDead = this.dead;
    this.hp = value;
    this.dead = dead || value === 0;
    this.onHealthChange?.(this.hp);
    if (this.dead && !wasDead) this.onDeath?.();
  }

  /** The county's referee says what this walker's resist now is. */
  setResist(resist) {
    const value = Number.isFinite(resist) ? Math.max(0, Math.min(100, resist)) : 100;
    this.resist = value;
    this.onResistChange?.(this.resist);
  }

  /**
   * The syringe goes in: health up by 30 (never past the cap), resist down by
   * 20 (never below zero). The caller owns the animation and the item spend.
   */
  applyInjection() {
    this.hp = Math.min(PLAYER_MAX_HP, this.hp + 30);
    this.resist = Math.max(0, this.resist - 20);
    this.onHealthChange?.(this.hp);
    this.onResistChange?.(this.resist);
  }

  /**
   * Wakes up again near the spawn point: full health, standing a step or two
   * from where a fresh walker would start, facing down the road.
   */
  respawn() {
    const s = this.spawn ?? this.world?.getSpawn?.();
    if (s) {
      // A nudge so two deaths do not stack a walker inside the same spot.
      const off = (Math.random() - 0.5) * 3;
      this.position.set(s.x + off, s.y + PLAYER_EYE, s.z + (Math.random() - 0.5) * 3);
      this.feetY = s.y;
      this.yaw = s.yaw ?? Math.PI;
      this.pitch = -0.025;
      this.eyeY = this.position.y;
      this.eyeTarget = null;
      this.velocity.set(0, 0, 0);
      this.onGround = true;
      this.fallPeakY = this.feetY;
      this.camera.position.copy(this.position);
      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.set(this.pitch, this.yaw, 0);
    }
    this.hp = PLAYER_MAX_HP;
    this.resist = 100;
    this.dead = false;
    this.onHealthChange?.(this.hp);
    this.onResistChange?.(this.resist);
  }

  /**
   * Picks up an oil canister off the shop floor. Each canister is its own item
   * (full 5 kg, empty 1 kg), so carrying two full ones weighs 10 kg. The pick-up
   * is refused when the carried mass would exceed the 20 kg backpack.
   */
  pickUpOilCanister(canister) {
    if (!canister) return null;
    if (this.carryMass() + canister.massKg > this.inventory.capacityKg + 0.001) {
      return '背包已满';
    }
    this.inventory.items.push({
      key: 'oilcan',
      name: '油桶',
      massKg: canister.massKg,
      count: 1,
      fuel: canister.fuel ?? 0,
      maxFuel: canister.maxFuel ?? FUEL_MAX,
    });
    this.world?.removeOilCanister?.(canister);
    return null;
  }

  /** Picks a shop's adrenaline syringe off the floor. */
  pickUpEpipen(pen) {
    if (!pen) return null;
    if (this.carryMass() + pen.massKg > this.inventory.capacityKg + 0.001) {
      return '背包已满';
    }
    this.inventory.items.push({
      key: 'epipen',
      name: '肾上腺素',
      massKg: pen.massKg ?? 0.05,
      count: 1,
    });
    this.world?.removeEpipen?.(pen);
    return null;
  }

  /** The first syringe in the bag, or null. */
  findEpipen() {
    return this.inventory.items.find((item) => item?.key === 'epipen') ?? null;
  }

  /**
   * Takes one syringe out of the bag (used up by the injection). Prefers the
   * one in the walker's hand — the selected quick-bar slot — so the pen that
   * disappears is the one on screen; with two pens the "wrong" one vanishing
   * read like the bag misbehaving.
   */
  takeEpipen(preferIndex = null) {
    let at = Number.isInteger(preferIndex)
      && this.inventory.items[preferIndex]?.key === 'epipen'
      ? preferIndex
      : this.inventory.items.findIndex((item) => item?.key === 'epipen');
    if (at < 0) return null;
    const [item] = this.inventory.items.splice(at, 1);
    return item ?? null;
  }

  /**
   * Refills a carried oil canister at a pump. A full canister weighs 5 kg; an
   * empty one weighs 1 kg, so the difference is added to the carried mass and
   * must fit in the 20 kg backpack.
   */
  refillCarriedCanister() {
    const canister = this.findOilCanister();
    if (!canister) return '背包里没有油桶';
    if ((canister.fuel ?? 0) >= (canister.maxFuel ?? FUEL_MAX) - 0.5) return '油桶已经满了';
    const addedMass = 5 - (canister.massKg ?? 1);
    if (this.carryMass() + addedMass > this.inventory.capacityKg + 0.001) {
      return '背包已满';
    }
    canister.fuel = canister.maxFuel ?? FUEL_MAX;
    canister.massKg = 5;
    return null;
  }

  /**
   * Pours a carried canister into the car's tank. Uses the whole canister (or
   * the remainder) to top up the car; the canister is left empty at 1 kg.
   * Returns a message, or null on success.
   */
  useCarriedCanisterToFuel() {
    if (!this.car) return '先上车';
    const canister = this.findOilCanister();
    if (!canister) return '背包里没有油桶';
    const need = this.car.maxFuel - this.car.fuel;
    if (need < 0.5) return '油箱已经满了';
    if ((canister.fuel ?? 0) < 0.5) return '油桶是空的';
    const pour = Math.min(need, canister.fuel);
    this.car.fuel = Math.min(this.car.maxFuel, this.car.fuel + pour);
    canister.fuel = Math.max(0, canister.fuel - pour);
    canister.massKg = canister.fuel > 0.5 ? 5 : 1;
    return null;
  }

  /**
   * Pours one specific canister (the hotbar's chosen item) into the tank.
   * Mirrors useCarriedCanisterToFuel but bound to an item, so the quick bar
   * can pour exactly the canister in the walker's hand.
   */
  useCanisterItemToFuel(item) {
    if (!this.car) return '先上车';
    if (!item || item.key !== 'oilcan') return '手里不是油桶';
    const need = this.car.maxFuel - this.car.fuel;
    if (need < 0.5) return '油箱已经满了';
    if ((item.fuel ?? 0) < 0.5) return '油桶是空的';
    const pour = Math.min(need, item.fuel);
    this.car.fuel = Math.min(this.car.maxFuel, this.car.fuel + pour);
    item.fuel = Math.max(0, item.fuel - pour);
    // An empty canister STAYS in the bag as a 1 kg slot (splicing it out slid
    // a different item into its hotbar slot, which read as "the canister did
    // not empty"). Poured-dry is now visible as a 1 kg canister; a pump fills
    // it again.
    item.massKg = item.fuel > 0.5 ? 5 : 1;
    return null;
  }

  /** 0..1 of whatever is left in the tank, or null while walking. */
  get fuelLevel() {
    if (!this.car) return null;
    return MathUtils.clamp(this.car.fuel / this.car.maxFuel, 0, 1);
  }

  /** Cycles first → back → front → first. Returns the new mode. */
  cycleView() {
    this.viewMode = this.viewMode === null ? 'back' : this.viewMode === 'back' ? 'front' : null;
    this.thirdPersonSnap = true;
    return this.viewMode;
  }

  /** Sets the view mode directly; used by the pause menu's buttons. */
  setViewMode(mode) {
    this.viewMode = mode === 'front' || mode === 'back' ? mode : null;
    this.thirdPersonSnap = true;
    return this.viewMode;
  }

  updateCar(dt) {
    const car = this.car;
    const forwardInput =
      (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) -
      (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0) +
      this.analog.y;
    const steerInput =
      (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
      (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0) +
      this.analog.x;

    const dry = car.fuel <= 0;
    // A car is heavy: it takes a moment to get going and coasts to a stop.
    const accel = dry ? 0 : 9.5;
    const targetSpeed =
      forwardInput > 0 ? CAR_MAX_SPEED * forwardInput : CAR_REVERSE_SPEED * forwardInput;
    if (!dry && forwardInput !== 0) {
      car.speed += Math.sign(targetSpeed) * accel * dt * (Math.abs(car.speed) < Math.abs(targetSpeed) ? 1 : 0);
    }
    // Rolling resistance and brakes, so a car with no throttle slows down.
    car.speed *= Math.exp(-(dry ? 1.6 : 0.55) * dt);
    car.speed = MathUtils.clamp(car.speed, -CAR_REVERSE_SPEED, CAR_MAX_SPEED);
    if (dry && Math.abs(car.speed) < 0.2) car.speed = 0;

    // Steering only bites while rolling; a parked car cannot turn on the spot.
    const bite = MathUtils.clamp(Math.abs(car.speed) / 6, 0, 1);
    car.yaw += steerInput * 1.35 * bite * Math.sign(car.speed || 1) * dt;

    const forwardX = -Math.sin(car.yaw);
    const forwardZ = -Math.cos(car.yaw);
    let nextX = car.x + forwardX * car.speed * dt;
    let nextZ = car.z + forwardZ * car.speed * dt;

    // The whole car has to be solid, not a circle around its middle: three
    // probes down the body (front, middle, rear) keep the bonnet and the boot
    // from sliding through a wall while the centre is still clear.
    const radius = 0.92;
    const probes = [-CAR_BOX.halfLength + radius, 0, CAR_BOX.halfLength - radius];
    let hit = false;
    for (const probe of probes) {
      let px = nextX + forwardX * probe;
      let pz = nextZ + forwardZ * probe;
      for (const collider of this.world.getCollidersNear({ x: px, z: pz }, 6)) {
        if (collider.disabled) continue;
        if (collider.maxY !== undefined && car.y > collider.maxY - 0.2) continue;
        if (collider.minY !== undefined && car.y + 1.8 < collider.minY) continue;
        if (collider.type === 'box') {
          const cos = Math.cos(collider.rotation ?? 0);
          const sin = Math.sin(collider.rotation ?? 0);
          const dx = px - collider.x;
          const dz = pz - collider.z;
          let lx = dx * cos - dz * sin;
          let lz = dx * sin + dz * cos;
          const ex = collider.hx + radius;
          const ez = collider.hz + radius;
          if (Math.abs(lx) < ex && Math.abs(lz) < ez) {
            const pushX = ex - Math.abs(lx);
            const pushZ = ez - Math.abs(lz);
            if (pushX < pushZ) lx += (lx >= 0 ? 1 : -1) * pushX;
            else lz += (lz >= 0 ? 1 : -1) * pushZ;
            nextX = collider.x + lx * cos + lz * sin - forwardX * probe;
            nextZ = collider.z - lx * sin + lz * cos - forwardZ * probe;
            px = nextX + forwardX * probe;
            pz = nextZ + forwardZ * probe;
            hit = true;
          }
          continue;
        }
        const dx = px - collider.x;
        const dz = pz - collider.z;
        const minimum = collider.radius + radius;
        const squared = dx * dx + dz * dz;
        if (squared < minimum * minimum && squared > 1e-8) {
          const distance = Math.sqrt(squared);
          nextX = collider.x + (dx / distance) * minimum - forwardX * probe;
          nextZ = collider.z + (dz / distance) * minimum - forwardZ * probe;
          hit = true;
        }
      }
    }
    if (hit) car.speed *= 0.25;

    const travelled = Math.hypot(nextX - car.x, nextZ - car.z);
    this.distanceTravelled += Number.isFinite(travelled) ? travelled : 0;
    // Fuel is measured in metres driven, which is what FUEL_RANGE promises.
    car.fuel = Math.max(0, car.fuel - travelled);
    car.x = nextX;
    car.z = nextZ;
    car.y = this.world.surfaceHeight(nextX, nextZ, car.y + 1);

    car.vehicle.group.position.set(car.x, car.y, car.z);
    car.vehicle.group.rotation.y = car.yaw;
    // Lean into the turn and pitch with the hills: a car that stays level on a
    // slope looks like a decal.
    const roll = -steerInput * bite * 0.035;
    const ahead = this.world.surfaceHeight(
      car.x + forwardX * 2.4,
      car.z + forwardZ * 2.4,
      car.y + 1,
    );
    const pitch = MathUtils.clamp(Math.atan2(ahead - car.y, 2.4), -0.35, 0.35);
    car.vehicle.group.rotation.set(pitch * Math.cos(car.yaw), car.yaw, roll + pitch * Math.sin(car.yaw));

    // The walker's own position rides along, so streaming, the HUD and the
    // biome blend all keep working without knowing about cars.
    this.position.set(car.x, car.y + PLAYER_EYE, car.z);
    this.feetY = car.y;
    // Driving tracks the car: the fall-damage peak follows, so stepping out of
    // a moving car never uses the mountain road you crossed earlier.
    this.fallPeakY = car.y;
    this.bobAmount = 0;

    // Chase camera: behind and above, easing so a jolt never snaps the view.
    const back = 7.4;
    const height = 3.2;
    const targetX = car.x + Math.sin(car.yaw) * back;
    const targetZ = car.z + Math.cos(car.yaw) * back;
    const targetY = car.y + height;
    const ease = 1 - Math.exp(-9 * dt);
    this.cameraLift += (1 - this.cameraLift) * ease;
    const camX = this.camera.position.x + (targetX - this.camera.position.x) * ease;
    const camY = this.camera.position.y + (targetY - this.camera.position.y) * ease;
    const camZ = this.camera.position.z + (targetZ - this.camera.position.z) * ease;
    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(car.x + forwardX * 9, car.y + 1.5, car.z + forwardZ * 9);
    this.yaw = car.yaw;
    this.currentFov = damp(this.currentFov, 74, 6, dt);
    if (Math.abs(this.camera.fov - this.currentFov) > 0.01) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }
  }

  update(dt) {
    if (this.car) {
      this.updateCar(dt);
      return;
    }
    const sprinting = this.touchSprint || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const speed = sprinting ? SPRINT_SPEED : WALK_SPEED;
    const forwardInput =
      (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) -
      (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0) +
      this.analog.y;
    const rightInput =
      (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
      (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0) +
      this.analog.x;

    FORWARD.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    RIGHT.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    MOVE.set(0, 0, 0).addScaledVector(FORWARD, forwardInput).addScaledVector(RIGHT, rightInput);
    if (MOVE.lengthSq() > 1) MOVE.normalize();
    const targetX = MOVE.x * speed;
    const targetZ = MOVE.z * speed;
    this.velocity.x = damp(this.velocity.x, targetX, this.onGround ? 11 : 4.5, dt);
    this.velocity.z = damp(this.velocity.z, targetZ, this.onGround ? 11 : 4.5, dt);

    if (this.onGround && (this.keys.has('Space') || this.jumpQueued)) {
      this.velocity.y = 5.0;
      this.onGround = false;
      this.fallPeakY = this.feetY;
    }
    this.jumpQueued = false;
    this.velocity.y -= 16.5 * dt;

    // No bounds on either axis: the county is generated wherever the walker
    // goes, so there is nothing to clamp against.
    let nextX = this.position.x + this.velocity.x * dt;
    let nextZ = this.position.z + this.velocity.z * dt;

    // Circles are enough for posts, poles, silos and bridge piers; walls are
    // rotated boxes, so a farmhouse can have a doorway instead of a fence of
    // overlapping circles. Colliders can declare a vertical range, so a bridge
    // pier never blocks the deck it is holding up.
    const colliders = this.world.getCollidersNear({ x: nextX, z: nextZ }, 7);
    for (const collider of colliders) {
      if (collider.maxY !== undefined && this.feetY > collider.maxY) continue;
      if (collider.minY !== undefined && this.feetY + 1.9 < collider.minY) continue;
      if (collider.type === 'box') {
        const cos = Math.cos(collider.rotation ?? 0);
        const sin = Math.sin(collider.rotation ?? 0);
        const dx = nextX - collider.x;
        const dz = nextZ - collider.z;
        let lx = dx * cos - dz * sin;
        let lz = dx * sin + dz * cos;
        const ex = collider.hx + PLAYER_RADIUS;
        const ez = collider.hz + PLAYER_RADIUS;
        if (Math.abs(lx) < ex && Math.abs(lz) < ez) {
          const pushX = ex - Math.abs(lx);
          const pushZ = ez - Math.abs(lz);
          if (pushX < pushZ) lx += (lx >= 0 ? 1 : -1) * pushX;
          else lz += (lz >= 0 ? 1 : -1) * pushZ;
          nextX = collider.x + lx * cos + lz * sin;
          nextZ = collider.z - lx * sin + lz * cos;
        }
        continue;
      }
      const dx = nextX - collider.x;
      const dz = nextZ - collider.z;
      const minimum = collider.radius + PLAYER_RADIUS;
      const squared = dx * dx + dz * dz;
      if (squared < minimum * minimum && squared > 1e-8) {
        // One square root per actual overlap, not one per collider tested.
        const distance = Math.sqrt(squared);
        nextX = collider.x + (dx / distance) * minimum;
        nextZ = collider.z + (dz / distance) * minimum;
      }
    }

    const travelled = Math.hypot(nextX - this.position.x, nextZ - this.position.z);
    this.distanceTravelled += Number.isFinite(travelled) ? travelled : 0;
    this.position.x = nextX;
    this.position.z = nextZ;
    this.feetY += this.velocity.y * dt;
    const wasGrounded = this.onGround;
    const ground = this.world.surfaceHeight(nextX, nextZ, this.feetY) + 0.01;
    // Diagnostic: a surface that appears or vanishes more than a stride away is
    // never a step, so it is worth reporting instead of silently teleporting.
    // (Kept in the shipped build: it only fires when something is wrong.)
    if (wasGrounded && Math.abs(ground - this.feetY) > 1.5) {
      const now = performance.now();
      if (now - (this.lastJumpLog ?? -1e9) > 1500) {
        this.lastJumpLog = now;
        const section = this.world.getSectionAt(nextX, nextZ);
        console.warn('[wheatfield] surface jump', {
          from: +this.feetY.toFixed(2),
          to: +ground.toFixed(2),
          z: +nextZ.toFixed(1),
          offset: +(nextX - this.world.getRoadContext(nextZ).x).toFixed(1),
          section: section ? section.kind : 'open',
          terrain: +this.world.groundHeight(nextX, nextZ).toFixed(2),
          deck: +this.world.getRoadContext(nextZ).y.toFixed(2),
        });
      }
    }
    const drop = this.feetY - ground;
    // Walking down a slope, the ground falls away faster than gravity pulls a
    // walker after it: without the second branch the feet leave the surface
    // every frame and the eye bounces. A real fall (a jump, a cliff, the edge
    // of a bridge) is still a fall.
    const stickDown = 0.25 + Math.hypot(this.velocity.x, this.velocity.z) * dt * 1.6;
    if (this.feetY <= ground) {
      // Landing. A drop of more than five metres hurts: two points for the
      // first metre over the limit, then two more per extra metre. Driving a
      // car or flying down a smooth slope (stickDown above) is not a fall.
      const fell = this.fallPeakY - ground;
      this.feetY = ground;
      if (this.velocity.y < 0) this.velocity.y = 0;
      this.onGround = true;
      if (fell > 5 && !this.dead) {
        // 5 m is the safe limit; two points for the first metre past it, then
        // two more per full metre beyond that (partial metres are free).
        const damage = 2 + Math.max(0, Math.floor(fell - 5)) * 2;
        this.hp = Math.max(0, this.hp - damage);
        this.onHealthChange?.(this.hp);
        this.onFallDamage?.(fell, damage);
        if (this.hp === 0) {
          this.dead = true;
          this.onDeath?.();
        }
      }
      this.fallPeakY = this.feetY;
    } else if (wasGrounded && this.velocity.y <= 0 && drop <= stickDown) {
      this.feetY = ground;
      this.velocity.y = 0;
      this.onGround = true;
      this.fallPeakY = this.feetY;
    } else {
      this.onGround = false;
      if (this.feetY > this.fallPeakY) this.fallPeakY = this.feetY;
    }

    const horizontalSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const moving = horizontalSpeed > 0.2 && this.onGround;
    if (moving) {
      this.bobTime += dt * (5.8 + horizontalSpeed * 0.62);
      this.stepDistance += horizontalSpeed * dt;
      if (this.stepDistance > (sprinting ? 2.35 : 1.75)) {
        this.stepDistance = 0;
        if (this.onFootstep) {
          this.onFootstep({
            sprinting,
            snow: this.world.getBiomeWeights(this.position.z).snow > 0.5,
          });
        }
      }
    } else {
      this.stepDistance = 0;
    }
    this.bobAmount = damp(this.bobAmount, moving ? 1 : 0, 8, dt);
    const bob = Math.sin(this.bobTime * 2) * 0.032 * this.bobAmount * (sprinting ? 1.25 : 1);
    const sideBob = Math.cos(this.bobTime) * 0.018 * this.bobAmount;

    // The feet stand on the exact surface; the eye rides the smooth version of
    // the same ground, which is what keeps a run across a snowfield steady.
    // In the air the eye rides with the body. Asking for the ground height
    // while falling returns the surface *below* — which snapped the view down
    // to the road the moment a walker stepped off the portal roof.
    const eyeGround = this.onGround
      ? this.world.eyeHeight(nextX, nextZ, this.feetY)
      : this.feetY;
    const targetEye = (Number.isFinite(eyeGround) ? eyeGround : this.feetY) + PLAYER_EYE + bob;
    if (this.eyeY === null || !Number.isFinite(this.eyeY)) {
      this.eyeY = targetEye;
    } else {
      const delta = targetEye - this.eyeY;
      // Judge a step by how much the *target* itself jumped between frames, not
      // by how far the eye lags behind it. A slope — however steep or however
      // fast the walker — moves the target smoothly by about (grade × distance
      // travelled), so the allowance grows with the distance covered; a porch,
      // a kerb or a tile that just popped in does not. The old `|delta| < 0.2`
      // test measured the lag, and on a fast climb the lag built up past 0.2 m,
      // the eye snapped, the lag reset, and it built up again — a sawtooth that
      // read as jitter on every up- and downhill.
      const jump = this.eyeTarget === null ? Infinity : Math.abs(targetEye - this.eyeTarget);
      const allowance = 0.28 + travelled * 1.6;
      if (jump > allowance || Math.abs(delta) > 2) {
        this.eyeY = targetEye; // a real step, or a teleport: take it now
      } else {
        this.eyeY += delta * (1 - Math.exp(-18 * dt));
      }
    }
    this.eyeTarget = targetEye;
    if (this.viewMode) {
      this.updateThirdPersonCamera(dt);
      return;
    }
    this.camera.position.set(this.position.x + sideBob, this.eyeY, this.position.z);
    this.camera.rotation.set(this.pitch, this.yaw, 0);
    this.updateFov(dt, sprinting && moving);
  }

  /**
   * Third person: the camera floats behind ('back') or in front of ('front')
   * the walker, at eye height, looking at the head. The boom eases so a turn
   * reads as a swing, not a cut. Walls are ignored for now — the road is wide
   * and interiors are shallow.
   */
  updateThirdPersonCamera(dt) {
    const front = this.viewMode === 'front';
    const back = 3.4;
    const forwardX = -Math.sin(this.yaw);
    const forwardZ = -Math.cos(this.yaw);
    const sign = front ? 1 : -1;
    const targetX = this.position.x + forwardX * back * sign;
    const targetZ = this.position.z + forwardZ * back * sign;
    const eye = Number.isFinite(this.eyeY) ? this.eyeY : this.position.y;
    const targetY = eye + 0.25;
    const ease = 1 - Math.exp(-14 * dt);
    if (this.camera.position.lengthSq() === 0 || this.thirdPersonSnap) {
      this.camera.position.set(targetX, targetY, targetZ);
      this.thirdPersonSnap = false;
    } else {
      this.camera.position.x += (targetX - this.camera.position.x) * ease;
      this.camera.position.y += (targetY - this.camera.position.y) * ease;
      this.camera.position.z += (targetZ - this.camera.position.z) * ease;
    }
    // 'front' looks back at the face; 'back' looks over the shoulder ahead.
    // The walker's head sits ~1.55 m up (feet + 1.4 m reads best on slopes).
    this.camera.lookAt(this.position.x, eye + (front ? 0.1 : 0.05), this.position.z);
    this.updateFov(dt, false);
  }

  updateFov(dt, sprinting) {
    this.currentFov = damp(this.currentFov, sprinting ? this.sprintFov : this.baseFov, 6, dt);
    if (Math.abs(this.camera.fov - this.currentFov) > 0.01) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }
  }
}
