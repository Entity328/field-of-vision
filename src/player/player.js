import { MathUtils, Vector3 } from 'three';
import {
  CAR_MAX_SPEED,
  CAR_REVERSE_SPEED,
  FUEL_MAX,
  PLAYER_EYE,
  PLAYER_RADIUS,
  SPRINT_SPEED,
  TUNNEL_CROWN,
  TUNNEL_HALF,
  WALK_SPEED,
} from '../core/constants.js';
import { CAR_BOX } from '../world/vehicles.js';
import { LADDER_CLIMB_SPEED } from '../world/watchtowers.js';
import { addItem, emptyInventory, ITEMS, removeItem, roomLeft, totalWeight } from './inventory.js';
import { MAX_HEALTH } from './combat.js';

const FORWARD = new Vector3();
const RIGHT = new Vector3();
const MOVE = new Vector3();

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
    this.touchSprint = false;
    // On a touch screen there is no pointer lock at all, so the player owns a
    // "virtual lock" instead: main.js only needs one boolean to know whether
    // the walk is live.
    this.touchMode = false;
    // Ladder climbing: while set, the walker is glued to the ladder rail and
    // rides it up. It is `null` while walking on the ground.
    this.climbing = null;
    // Driving: null while walking. When set it holds the car's own state, so
    // the walking physics below never has to know a car exists.
    this.car = null;
    // Fuel drums in hand. Empty ones are filled at a pump; full ones pour a
    // tank's worth into the car anywhere and come back empty.
    this.inventory = emptyInventory();
    // Health and the hotbar. Health is the same for every walker and is driven
    // by the server's stab reports. The hotbar is three slots; slot 0 is the
    // dagger (a weapon, not a carried item, so it costs no weight), and slots 1
    // and 2 reference carried items from the bag — putting a bag item on a slot
    // keeps it in the bag (it still weighs, and the count shown is the bag's).
    this.health = MAX_HEALTH;
    this.maxHealth = MAX_HEALTH;
    this.hotSlot = 0;
    // Each slot is { item: <inventory key>|null }. Slots 1 and 2 start empty.
    this.hotbar = [
      { item: null },
      { item: null },
      { item: null },
    ];
    this.inputBlocked = false;
    this.cameraLift = 0;
    this.eyeY = null;
    this.eyeTarget = null;
    this.setSpawn(world.getSpawn());
    this.bindEvents();
  }

  setSpawn(spawn) {
    this.position.set(spawn.x, spawn.y + PLAYER_EYE, spawn.z);
    this.feetY = spawn.y;
    this.yaw = spawn.yaw;
    this.pitch = -0.025;
    this.velocity.set(0, 0, 0);
    this.eyeY = this.position.y;
    this.camera.position.copy(this.position);
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.set(this.pitch, this.yaw, 0);
  }

  bindEvents() {
    // `inputBlocked` is set while the chat field is open: the pointer stays
    // locked, so without this every letter typed into chat would also walk,
    // and moving the mouse would swing the head.
    window.addEventListener('keydown', (event) => {
      if (!this.locked || this.inputBlocked) return;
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
      if (!this.locked || this.touchMode || this.inputBlocked) return;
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
  /**
   * Sits down in a car. The barrels stay with the walker — they are carried,
   * not stored — so they must survive both entering and leaving.
   */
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
    // The tank belongs to the car, not to the seat: getting out must not put
    // back whatever the plan said before anybody drove it.
    car.vehicle.fuel = car.fuel;
    this.world.parkVehicle(car.vehicle, car.x, car.z, car.y, car.yaw);
    this.car = null;
    this.inputBlocked = false;
    // `this.barrels` is deliberately untouched: they are in the walker's hands.
    this.position.set(sideX, car.y + PLAYER_EYE, sideZ);
    this.feetY = this.world.surfaceHeight(sideX, sideZ, car.y + 1) + 0.01;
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

  /**
   * Picks up one empty drum at a filling station. Returns false when the bag
   * has no room — a drum is five kilograms and the walker carries twenty.
   */
  takeEmptyBarrel() {
    return addItem(this.inventory, 'barrel_empty', 1) === 1;
  }

  /**
   * Fills one carried empty drum at a pump. The pump is an infinite source,
   * so there is no per-visit limit and nothing to track between calls.
   */
  fillBarrel() {
    if (removeItem(this.inventory, 'barrel_empty', 1) !== 1) return false;
    addItem(this.inventory, 'barrel_full', 1);
    return true;
  }

  /**
   * Pours a full drum into the car, anywhere. The drum is not consumed: it
   * comes back empty, ready to be filled at the next pump.
   */
  useFullBarrel() {
    if (!this.car) return false;
    if (this.car.fuel >= this.car.maxFuel - 0.5) return false;
    if (removeItem(this.inventory, 'barrel_full', 1) !== 1) {
      addItem(this.inventory, 'barrel_full', 1); // put it back: nothing was used
      return false;
    }
    addItem(this.inventory, 'barrel_empty', 1);
    this.car.fuel = this.car.maxFuel;
    return true;
  }

  /** How much the bag weighs, in kilograms. */
  get carriedWeight() {
    return totalWeight(this.inventory);
  }

  /** How much more fits. */
  get freeWeight() {
    return roomLeft(this.inventory);
  }

  /**
   * Counts for the HUD and the prompt. Derived, never stored: the bag itself
   * is the single source of truth, and two numbers that can disagree is how a
   * drum gets lost.
   */
  get barrels() {
    return {
      empty: this.inventory.barrel_empty ?? 0,
      full: this.inventory.barrel_full ?? 0,
    };
  }

  /** The item key (or null) sitting in a hotbar slot; slot 0 is the dagger. */
  hotbarItem(slot) {
    if (slot === 0) return 'dagger';
    return this.hotbar?.[slot]?.item ?? null;
  }

  /** How many of a hotbar slot's item are in the bag (the count the slot shows). */
  hotbarCount(slot) {
    const item = this.hotbarItem(slot);
    if (item === 'dagger') return 0;
    if (!item) return 0;
    return this.inventory?.[item] ?? 0;
  }

  /**
   * Puts a bag item on a hotbar slot. The item stays in the bag (and so keeps
   * its weight); the slot now references it. Returns true on success.
   */
  setHotbarItem(slot, item) {
    const index = Number(slot);
    if (index < 1 || index > 2) return false;
    if (!(item in ITEMS)) return false;
    if ((this.inventory?.[item] ?? 0) <= 0) return false;
    this.hotbar[index] = { item };
    return true;
  }

  /** Empties a hotbar slot; the item stays in the bag. */
  clearHotbarSlot(slot) {
    const index = Number(slot);
    if (index < 1 || index > 2) return false;
    this.hotbar[index] = { item: null };
    return true;
  }

  /** 0..1 of whatever is left in the tank, or null while walking. */
  get fuelLevel() {
    if (!this.car) return null;
    return MathUtils.clamp(this.car.fuel / this.car.maxFuel, 0, 1);
  }

  /**
   * True when a point is inside a tunnel bore. The chase camera must not go
   * there: the lining is drawn from the inside only, so from behind it the
   * whole tunnel disappears and the view looks through the mountain.
   */
  inBore(x, y, z) {
    const section = this.world.getSectionAt?.(z);
    if (!section || section.kind !== 'tunnel') return false;
    const roadX = this.world.getRoadContext(z).x;
    if (Math.abs(x - roadX) > TUNNEL_HALF) return false;
    const deck = this.world.getRoadContext(z).y;
    return y > deck - 1.2 && y < deck + TUNNEL_CROWN + 0.4;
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
    // The faster it goes, the less of the wheel it gets: 1.35 rad/s is a pleasant
    // urban turn at 40 km/h and a spin at 100, so the input is scaled away as the
    // speed climbs.
    const bite = MathUtils.clamp(Math.abs(car.speed) / 6, 0, 1);
    const sharpness = 1 - 0.55 * MathUtils.clamp(Math.abs(car.speed) / CAR_MAX_SPEED, 0, 1);
    car.yaw += steerInput * 1.35 * sharpness * bite * Math.sign(car.speed || 1) * dt;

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
    // Height: follow the ground like a wheel, not like a teleporter. A car that
    // jumps straight to `surfaceHeight` snaps down 10 m when it rolls off the
    // shelf above a tunnel portal, and the fall reads as a cut — the weirder
    // half is that the shelf is 4 m of portal roof hanging over the road, so
    // the step is there even though the hill looks continuous. So:
    //   * a drop of up to a wheel's worth (a kerb, a slope) is followed at once;
    //   * a bigger drop starts a fall: gravity takes over, and the car lands
    //     when it reaches the surface below.
    // Going uphill is always followed — the ground pushes the wheels up.
    const ground = this.world.surfaceHeight(nextX, nextZ, car.y + 1);
    const step = ground - car.y;
    if (car.vy === undefined) car.vy = 0;
    if (step >= -0.35 && step <= 1.2) {
      // Continuous ground: stay planted, and kill any vertical speed.
      car.y = ground;
      car.vy = 0;
      car.airborne = false;
    } else if (step > 1.2) {
      // A wall, not a ramp: the collider sweep above should have stopped this,
      // but a missed edge must not launch a car into the sky. Take the step.
      car.y = Math.min(car.y + 8 * dt, ground);
      car.vy = 0;
    } else {
      // Open air below: fall.
      car.airborne = true;
      car.vy -= 16.5 * dt;
      car.y += car.vy * dt;
      if (car.y <= ground) {
        car.y = ground;
        car.vy = 0;
        car.airborne = false;
      }
    }

    car.vehicle.group.position.set(car.x, car.y, car.z);
    car.vehicle.group.rotation.y = car.yaw;
    // The car's own record keeps up with its mesh: the map, the collider
    // bookkeeping and the saved `carState` all read these, not the group.
    car.vehicle.x = car.x;
    car.vehicle.z = car.z;
    car.vehicle.y = car.y;
    car.vehicle.yaw = car.yaw;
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
    this.bobAmount = 0;

    // Chase camera: behind and above, easing so a jolt never snaps the view.
    //
    // The rig is a ray from the car's roof out to where the camera wants to be.
    // On a steep slope the ideal spot is inside the hill — or behind a tunnel
    // wall — and a camera that goes there sees the world from inside out: a
    // wall is a single-sided sheet, so from behind it simply is not drawn and
    // the view punches through terrain. The ray stops the camera short of the
    // first thing in the way, and the remaining distance is eased so that
    // pulling in is quick and letting go is gentle.
    const back = 7.4;
    const height = 3.2;
    const pivotX = car.x;
    const pivotZ = car.z;
    const pivotY = car.y + 1.55;                 // roughly the car's roof
    const idealX = car.x + Math.sin(car.yaw) * back;
    const idealZ = car.z + Math.cos(car.yaw) * back;
    const idealY = car.y + height;

    // How much of the way out to the ideal spot is clear.
    let reach = 1;
    const dirX = idealX - pivotX;
    const dirY = idealY - pivotY;
    const dirZ = idealZ - pivotZ;
    const span = Math.hypot(dirX, dirY, dirZ) || 1;
    const steps = 8;
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const px = pivotX + dirX * t;
      const py = pivotY + dirY * t;
      const pz = pivotZ + dirZ * t;
      // Ground: allow a small skin so the camera can skim a crest.
      const ground = this.world.surfaceHeight(px, pz, py);
      const roofed = this.inBore(px, py, pz);
      if (py < ground + 0.45 || roofed) {
        reach = Math.max(0.18, (i - 1) / steps);
        break;
      }
    }

    const targetX = pivotX + dirX * reach;
    const targetY = pivotY + dirY * reach;
    const targetZ = pivotZ + dirZ * reach;
    // Pulling in must be instant (otherwise the wall is already in the lens),
    // while easing back out can be slow — hence the different rates.
    const closing = reach < (this.camReach ?? 1);
    const ease = 1 - Math.exp(-(closing ? 30 : 6) * dt);
    this.camReach = (this.camReach ?? 1) + (reach - (this.camReach ?? 1)) * ease;
    this.cameraLift += (1 - this.cameraLift) * ease;
    let camX = this.camera.position.x + (targetX - this.camera.position.x) * ease;
    let camY = this.camera.position.y + (targetY - this.camera.position.y) * ease;
    let camZ = this.camera.position.z + (targetZ - this.camera.position.z) * ease;
    // The easing above follows the *target*, and the target is already pulled
    // in — but the camera itself lags, and a lagging camera can still be on the
    // wrong side of a crest it has not caught up with yet. So the final position
    // is swept too, and clamped to the last clear point on the pivot ray. This
    // is the guarantee: whatever the easing does, the lens never ends up inside
    // the ground or inside a tunnel wall.
    const fixX = camX - pivotX;
    const fixY = camY - pivotY;
    const fixZ = camZ - pivotZ;
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const px = pivotX + fixX * t;
      const py = pivotY + fixY * t;
      const pz = pivotZ + fixZ * t;
      if (py < this.world.surfaceHeight(px, pz, py) + 0.4 || this.inBore(px, py, pz)) {
        const safe = Math.max(0.15, (i - 1) / steps);
        camX = pivotX + fixX * safe;
        camY = pivotY + fixY * safe;
        camZ = pivotZ + fixZ * safe;
        break;
      }
    }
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

    // Ladder climb: while engaged the walker is glued to the ladder rail and
    // rides it up. Letting go (or reaching the top) drops them back to the
    // ordinary walking physics, so gravity and the platform floor take over.
    if (this.climbing) {
      const L = this.climbing;
      const backingOff =
        this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.analog.y < -0.2;
      const stillHolding =
        this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.analog.y > 0.2;
      if (backingOff || !stillHolding) {
        this.climbing = null;
        this.velocity.set(0, 0, 0);
      } else {
        this.position.x = L.x;
        this.position.z = L.z;
        this.feetY += LADDER_CLIMB_SPEED * dt;
        // Face the tower while on the ladder.
        this.yaw = Math.atan2(-L.fx, -L.fz);
        this.velocity.set(0, 0, 0);
        if (this.feetY >= L.top - 0.05) {
          this.feetY = L.top;
          this.climbing = null;
          this.onGround = true;
        } else {
          this.onGround = false;
        }
      }
    } else if (this.onGround) {
      // Not climbing: look for a ladder to grab. Approach the front face and
      // hold forward — the walker snaps to the rail and starts to ride up.
      const near = this.world.getLaddersNear(this.position, 2.4);
      const fwd =
        (this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.analog.y > 0.2)
        && !(this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.analog.y < -0.2);
      if (fwd && near.length) {
        // Player forward in world space.
        const pfx = -Math.sin(this.yaw);
        const pfz = -Math.cos(this.yaw);
        for (const L of near) {
          const dx = L.x - this.position.x;
          const dz = L.z - this.position.z;
          const dist = Math.hypot(dx, dz) || 1;
          const facing = (dx / dist) * pfx + (dz / dist) * pfz;
          if (dist < 2.4 && facing > 0.35 && this.feetY <= L.bottom + 0.8) {
            this.climbing = L;
            break;
          }
        }
      }
    }

    // While climbing, horizontal movement and ground collision are handled by
    // the climb block above; skip the whole walk integrator so the rail keeps
    // the walker glued. `nextX/nextZ` are set below so the shared ground and
    // eye code still runs.
    let nextX;
    let nextZ;
    if (!this.climbing) {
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
    } else {
      // Climbing: the climb block already set the position; keep it fixed and
      // only let gravity and the shared ground/eye code below act.
      nextX = this.position.x;
      nextZ = this.position.z;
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
      this.feetY = ground;
      if (this.velocity.y < 0) this.velocity.y = 0;
      this.onGround = true;
    } else if (wasGrounded && this.velocity.y <= 0 && drop <= stickDown) {
      this.feetY = ground;
      this.velocity.y = 0;
      this.onGround = true;
    } else {
      this.onGround = false;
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
    this.camera.position.set(this.position.x + sideBob, this.eyeY, this.position.z);
    this.camera.rotation.set(this.pitch, this.yaw, 0);
    this.currentFov = damp(this.currentFov, sprinting && moving ? this.sprintFov : this.baseFov, 6, dt);
    if (Math.abs(this.camera.fov - this.currentFov) > 0.01) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }
  }
}
