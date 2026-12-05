import { MathUtils, Vector3 } from 'three';
import { PLAYER_EYE, PLAYER_RADIUS, SPRINT_SPEED, WALK_SPEED } from '../core/constants.js';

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
    this.setSpawn(world.getSpawn());
    this.bindEvents();
  }

  setSpawn(spawn) {
    this.position.set(spawn.x, spawn.y + PLAYER_EYE, spawn.z);
    this.feetY = spawn.y;
    this.yaw = spawn.yaw;
    this.pitch = -0.025;
    this.velocity.set(0, 0, 0);
    this.camera.position.copy(this.position);
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.set(this.pitch, this.yaw, 0);
  }

  bindEvents() {
    window.addEventListener('keydown', (event) => {
      if (!this.locked) return;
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

  update(dt) {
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
      const distance = Math.hypot(dx, dz);
      const minimum = collider.radius + PLAYER_RADIUS;
      if (distance < minimum && distance > 0.0001) {
        nextX = collider.x + (dx / distance) * minimum;
        nextZ = collider.z + (dz / distance) * minimum;
      }
    }

    const travelled = Math.hypot(nextX - this.position.x, nextZ - this.position.z);
    this.distanceTravelled += Number.isFinite(travelled) ? travelled : 0;
    this.position.x = nextX;
    this.position.z = nextZ;
    this.feetY += this.velocity.y * dt;
    const ground = this.world.surfaceHeight(nextX, nextZ, this.feetY) + 0.01;
    if (this.feetY <= ground) {
      this.feetY = ground;
      if (this.velocity.y < 0) this.velocity.y = 0;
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

    this.camera.position.set(this.position.x + sideBob, this.feetY + PLAYER_EYE + bob, this.position.z);
    this.camera.rotation.set(this.pitch, this.yaw, 0);
    this.currentFov = damp(this.currentFov, sprinting && moving ? this.sprintFov : this.baseFov, 6, dt);
    if (Math.abs(this.camera.fov - this.currentFov) > 0.01) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }
  }
}
