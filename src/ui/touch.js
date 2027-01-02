/**
 * Touch controls for phones and tablets (and for anybody who would rather
 * drag than hold a mouse). Three pieces:
 *
 *   - a floating stick in the lower-left: the ring appears wherever the thumb
 *     lands, so the hand never has to find a fixed target;
 *   - a look surface covering the 3D view: dragging it turns the head;
 *   - two round buttons for running and jumping, plus pause and sound.
 *
 * The module only moves the player: it never touches the world or the HUD
 * state, so the desktop path stays exactly as it was.
 */

const STICK_RADIUS = 52;
const STICK_DEADZONE = 0.16;

export class TouchControls {
  constructor({ player, onInteract, onAttack, onPause, onSound, onChat, onInventory }) {
    this.player = player;
    this.onInteract = onInteract;
    this.onAttack = onAttack;
    this.onPause = onPause;
    this.onSound = onSound;
    this.onChat = onChat;
    this.onInventory = onInventory;

    this.layer = document.getElementById('touchLayer');
    this.hit = document.getElementById('touchStickZone');
    this.base = document.getElementById('touchStick');
    this.knob = document.getElementById('touchStickKnob');
    this.look = document.getElementById('touchLook');
    this.prompt = document.getElementById('interactionPrompt');

    this.stickPointer = null;
    this.lookPointer = null;
    this.origin = { x: 0, y: 0 };
    this.lastLook = { x: 0, y: 0 };

    this.bindStick();
    this.bindLook();
    this.bindButtons();
    this.blockBrowserGestures();
  }

  bindStick() {
    const { hit, base, knob, player } = this;
    const place = (clientX, clientY) => {
      const rect = this.layer.getBoundingClientRect();
      base.style.left = `${clientX - rect.left}px`;
      base.style.top = `${clientY - rect.top}px`;
    };

    hit.addEventListener('pointerdown', (event) => {
      if (this.stickPointer !== null) return;
      this.stickPointer = event.pointerId;
      hit.setPointerCapture?.(event.pointerId);
      this.origin.x = event.clientX;
      this.origin.y = event.clientY;
      place(event.clientX, event.clientY);
      base.classList.add('is-active');
      knob.style.transform = 'translate(-50%, -50%)';
      event.preventDefault();
    });

    hit.addEventListener('pointermove', (event) => {
      if (event.pointerId !== this.stickPointer) return;
      let dx = event.clientX - this.origin.x;
      let dy = event.clientY - this.origin.y;
      const length = Math.hypot(dx, dy);
      if (length > STICK_RADIUS) {
        dx = (dx / length) * STICK_RADIUS;
        dy = (dy / length) * STICK_RADIUS;
      }
      knob.style.transform = `translate(calc(-50% + ${dx.toFixed(1)}px), calc(-50% + ${dy.toFixed(1)}px))`;
      const magnitude = Math.min(1, Math.hypot(dx, dy) / STICK_RADIUS);
      const pushed = magnitude < STICK_DEADZONE ? 0 : (magnitude - STICK_DEADZONE) / (1 - STICK_DEADZONE);
      if (pushed <= 0) {
        player.setAnalog(0, 0);
        return;
      }
      const nx = dx / STICK_RADIUS;
      const ny = dy / STICK_RADIUS;
      const norm = Math.hypot(nx, ny) || 1;
      player.setAnalog((nx / norm) * pushed, (-ny / norm) * pushed);
      event.preventDefault();
    });

    const release = (event) => {
      if (event.pointerId !== this.stickPointer) return;
      this.stickPointer = null;
      player.setAnalog(0, 0);
      base.classList.remove('is-active');
    };
    hit.addEventListener('pointerup', release);
    hit.addEventListener('pointercancel', release);
  }

  bindLook() {
    const { look, player } = this;
    look.addEventListener('pointerdown', (event) => {
      if (this.lookPointer !== null) return;
      this.lookPointer = event.pointerId;
      look.setPointerCapture?.(event.pointerId);
      this.lastLook.x = event.clientX;
      this.lastLook.y = event.clientY;
    });
    look.addEventListener('pointermove', (event) => {
      if (event.pointerId !== this.lookPointer) return;
      const dx = event.clientX - this.lastLook.x;
      const dy = event.clientY - this.lastLook.y;
      this.lastLook.x = event.clientX;
      this.lastLook.y = event.clientY;
      player.addLook(dx, dy);
    });
    const release = (event) => {
      if (event.pointerId !== this.lookPointer) return;
      this.lookPointer = null;
    };
    look.addEventListener('pointerup', release);
    look.addEventListener('pointercancel', release);
  }

  bindButtons() {
    const sprint = document.getElementById('touchSprint');
    const jump = document.getElementById('touchJump');
    const attack = document.getElementById('touchAttack');
    const pause = document.getElementById('touchPause');
    const sound = document.getElementById('touchSound');

    const setSprint = (on) => {
      this.player.touchSprint = on;
      sprint.classList.toggle('is-active', on);
    };
    sprint.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      sprint.setPointerCapture?.(event.pointerId);
      setSprint(true);
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
      sprint.addEventListener(type, () => setSprint(false));
    }

    jump.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.player.jump();
      jump.classList.add('is-active');
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
      jump.addEventListener(type, () => jump.classList.remove('is-active'));
    }

    // The fist. One tap is one swing; the server decides whether it landed.
    attack?.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      attack.classList.add('is-active');
      this.onAttack?.();
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
      attack?.addEventListener(type, () => attack.classList.remove('is-active'));
    }

    pause.addEventListener('click', (event) => {
      event.preventDefault();
      this.onPause?.();
    });
    sound.addEventListener('click', (event) => {
      event.preventDefault();
      this.onSound?.();
    });
    const chat = document.getElementById('touchChat');
    if (chat) {
      chat.addEventListener('click', (event) => {
        event.preventDefault();
        this.onChat?.();
      });
    }
    const inventory = document.getElementById('touchInventory');
    if (inventory) {
      inventory.addEventListener('click', (event) => {
        event.preventDefault();
        this.onInventory?.();
      });
    }

    // The prompt pill doubles as the "read the sign" button on touch screens.
    this.prompt.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      if (this.prompt.classList.contains('is-hidden')) return;
      this.onInteract?.();
    });
  }

  /** Safari still zooms the page on a two-finger pinch and a double tap. */
  blockBrowserGestures() {
    const stop = (event) => event.preventDefault();
    document.addEventListener('gesturestart', stop, { passive: false });
    document.addEventListener('gesturechange', stop, { passive: false });
    document.addEventListener('gestureend', stop, { passive: false });
    this.look.addEventListener('dblclick', stop);
  }

  /** Called when the game is paused or resumed. */
  reset() {
    this.player.setAnalog(0, 0);
    this.player.touchSprint = false;
    this.stickPointer = null;
    this.lookPointer = null;
    this.base?.classList.remove('is-active');
    document.getElementById('touchSprint')?.classList.remove('is-active');
  }
}