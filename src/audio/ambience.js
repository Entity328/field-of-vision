export class Ambience {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.windGain = null;
    this.windFilter = null;
    this.enabled = true;
    this.lastStep = 0;
    this.active = false;
    // Background music: a single song that surfaces at random times rather than
    // looping. The buffer is decoded lazily on the first play, and the gain sits
    // under the wind so the BGM is a layer, not a takeover.
    this.bgmBuffer = null;
    this.bgmGain = null;
    this.bgmTimer = null;
    this.bgmSource = null;
    this.bgmPaused = false;
    // How the BGM is scheduled: 'auto' (random moments, the default), 'on'
    // (plays continuously), or 'off' (never).
    this.bgmMode = 'auto';
    // The song surfaces at random moments between these two windows (in
    // seconds) and sits above a whisper but still under the wind so it reads as
    // a layer rather than a takeover.
    this.bgmMin = 20;
    this.bgmMax = 80;
    this.bgmVolume = 0.18;
  }

  /** The song to play, relative to the server root. */
  static get BGM_URL() {
    return `${import.meta.env.BASE_URL}bgm/snowfield-ambient.wav`;
  }

  async start() {
    if (this.ctx) {
      await this.ctx.resume();
      return;
    }
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(this.ctx.destination);

    const seconds = 5;
    const buffer = this.ctx.createBuffer(1, this.ctx.sampleRate * seconds, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i += 1) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.015 * white) / 1.015;
      data[i] = last * 3.1;
    }
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'lowpass';
    this.windFilter.frequency.value = 420;
    this.windFilter.Q.value = 0.4;
    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.045;
    source.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.master);
    source.start();

    // A very quiet high layer of air moving through wheat.
    const airSource = this.ctx.createBufferSource();
    airSource.buffer = buffer;
    airSource.loop = true;
    const airFilter = this.ctx.createBiquadFilter();
    airFilter.type = 'bandpass';
    airFilter.frequency.value = 1800;
    airFilter.Q.value = 0.55;
    const airGain = this.ctx.createGain();
    airGain.gain.value = 0.008;
    airSource.connect(airFilter);
    airFilter.connect(airGain);
    airGain.connect(this.master);
    airSource.start();

    const lfo = this.ctx.createOscillator();
    lfo.frequency.value = 0.075;
    const lfoGain = this.ctx.createGain();
    lfoGain.gain.value = 120;
    lfo.connect(lfoGain);
    lfoGain.connect(this.windFilter.frequency);
    lfo.start();

    await this.ctx.resume();
    this.rampMaster(0.72, 2.5);
    this.active = true;
    // Kick off the BGM: load the song once, then schedule its first random
    // appearance. This is inside the user gesture, so mobile autoplay allows it.
    this.loadBgm().then(() => {
      if (this.active && this.enabled && !this.bgmPaused) this.scheduleNextBgm();
    });
  }

  /**
   * Loads and decodes the BGM song. Called lazily so the ~9 MB file only
   * touches the network the first time the song is actually due.
   */
  async loadBgm() {
    if (this.bgmBuffer || !this.ctx) return;
    try {
      const response = await fetch(Ambience.BGM_URL);
      if (!response.ok) return;
      const arrayBuffer = await response.arrayBuffer();
      this.bgmBuffer = await this.ctx.decodeAudioData(arrayBuffer);
    } catch {
      // The song could not load; play the ambience alone.
    }
  }

  /**
   * Schedules the song to play at a random time in the future, between
   * BGM_MIN and BGM_MAX seconds from now. After it finishes it schedules the
   * next random moment, so the road is quiet for a while and then a song drifts
   * in when it is least expected.
   */
  scheduleNextBgm() {
    if (!this.ctx || !this.bgmBuffer || !this.enabled || this.bgmPaused) return;
    const delay = (this.bgmMin + Math.random() * (this.bgmMax - this.bgmMin)) * 1000;
    this.bgmTimer = setTimeout(() => this.playBgm(), delay);
  }

  /** Plays the whole song once, then asks for the next random moment. */
  async playBgm() {
    if (!this.ctx || !this.bgmBuffer || !this.enabled || this.bgmPaused) return;
    if (!this.bgmGain) {
      this.bgmGain = this.ctx.createGain();
      this.bgmGain.gain.value = 0;
      this.bgmGain.connect(this.master);
    }
    const source = this.ctx.createBufferSource();
    source.buffer = this.bgmBuffer;
    source.connect(this.bgmGain);
    source.onended = () => {
      this.bgmSource = null;
      this.scheduleNextBgm();
    };
    // Fade in so the song does not cut in like a slammed door.
    const now = this.ctx.currentTime;
    this.bgmGain.gain.cancelScheduledValues(now);
    this.bgmGain.gain.setValueAtTime(0.0001, now);
    this.bgmGain.gain.exponentialRampToValueAtTime(this.bgmVolume, now + 2.5);
    source.start(now);
    // Fade out just before the end so it exits the way it arrived.
    const length = this.bgmBuffer.duration;
    source.stop(now + length);
    this.bgmGain.gain.exponentialRampToValueAtTime(0.0001, now + length - 1.5);
    this.bgmSource = source;
  }

  /** Ties BGM to the sound toggle and to pause. */
  setBgm(paused, enabled = this.enabled) {
    this.bgmPaused = paused;
    if (enabled && !this.bgmTimer && !this.bgmSource && this.ctx && this.bgmBuffer) {
      if (this.bgmMode === 'on') this.playBgmLoop();
      else this.scheduleNextBgm();
    }
    if (paused || !enabled) {
      if (this.bgmTimer) {
        clearTimeout(this.bgmTimer);
        this.bgmTimer = null;
      }
      // A song that is mid-play fades out and stops.
      if (this.bgmSource && this.ctx) {
        const now = this.ctx.currentTime;
        this.bgmSource.stop(now + 0.4);
        this.bgmSource = null;
      }
    }
  }

  /** The chat commands: '/music on|auto|off'. */
  setMusicMode(mode) {
    if (!['on', 'auto', 'off'].includes(mode)) return false;
    this.bgmMode = mode;
    if (this.bgmTimer) {
      clearTimeout(this.bgmTimer);
      this.bgmTimer = null;
    }
    // Stop whatever is mid-play so the new mode starts clean.
    if (this.bgmSource && this.ctx) {
      const now = this.ctx.currentTime;
      this.bgmSource.stop(now + 0.3);
      this.bgmSource = null;
    }
    if (mode === 'on') {
      this.playBgmLoop();
    } else if (mode === 'auto') {
      this.scheduleNextBgm();
    }
    // mode === 'off' stops and does not reschedule.
    return true;
  }

  /** Plays the song continuously until told to stop. */
  async playBgmLoop() {
    if (!this.ctx || !this.bgmBuffer || !this.enabled || this.bgmPaused) return;
    if (this.bgmSource) return;
    if (!this.bgmGain) {
      this.bgmGain = this.ctx.createGain();
      this.bgmGain.gain.value = 0;
      this.bgmGain.connect(this.master);
    }
    const source = this.ctx.createBufferSource();
    source.buffer = this.bgmBuffer;
    source.loop = true;
    source.connect(this.bgmGain);
    const now = this.ctx.currentTime;
    this.bgmGain.gain.cancelScheduledValues(now);
    this.bgmGain.gain.setValueAtTime(0.0001, now);
    this.bgmGain.gain.exponentialRampToValueAtTime(this.bgmVolume, now + 2.5);
    source.start(now);
    this.bgmSource = source;
  }

  rampMaster(value, seconds) {
    if (!this.ctx || !this.master) return;
    const now = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setValueAtTime(this.master.gain.value, now);
    this.master.gain.linearRampToValueAtTime(value, now + seconds);
  }

  setEnvironment(weights, paused) {
    if (!this.ctx || !this.windGain || !this.enabled) return;
    const snow = weights?.snow ?? 0;
    const desert = weights?.desert ?? 0;
    this.windGain.gain.setTargetAtTime(0.032 + snow * 0.05 + desert * 0.01, this.ctx.currentTime, 1.2);
    if (this.windFilter) {
      this.windFilter.frequency.setTargetAtTime(360 + snow * 260 + desert * 80, this.ctx.currentTime, 1.5);
    }
    const target = paused ? 0.18 : 0.72;
    if (Math.abs(this.master.gain.value - target) > 0.08) this.rampMaster(target, 0.8);
    // BGM follows the same pause state as the ambience.
    this.setBgm(paused, this.enabled);
  }

  footstep({ sprinting, snow }) {
    if (!this.ctx || !this.active || !this.enabled) return;
    const now = this.ctx.currentTime;
    if (now - this.lastStep < 0.09) return;
    this.lastStep = now;

    const length = snow ? 0.13 : 0.08;
    const buffer = this.ctx.createBuffer(1, Math.ceil(this.ctx.sampleRate * length), this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) {
      const t = i / data.length;
      data[i] = (Math.random() * 2 - 1) * (1 - t) * (snow ? 0.95 : 0.55);
    }
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = snow ? 'bandpass' : 'lowpass';
    filter.frequency.value = snow ? 2100 : 330;
    filter.Q.value = snow ? 0.7 : 0.4;
    const gain = this.ctx.createGain();
    const volume = (snow ? 0.09 : 0.055) * (sprinting ? 1.3 : 1);
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + length);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    source.start(now);
  }

  signOpen() {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    for (const [frequency, delay] of [[392, 0], [587.33, 0.09]]) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, now + delay);
      gain.gain.exponentialRampToValueAtTime(0.025, now + delay + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + 0.7);
      osc.connect(gain);
      gain.connect(this.master);
      osc.start(now + delay);
      osc.stop(now + delay + 0.75);
    }
  }

  toggle() {
    this.enabled = !this.enabled;
    if (!this.ctx) return this.enabled;
    if (this.enabled) {
      this.rampMaster(0.72, 0.4);
    } else {
      this.rampMaster(0, 0.25);
    }
    // The BGM follows the sound toggle: mute stops it, unmute lets it come back.
    this.setBgm(this.bgmPaused, this.enabled);
    return this.enabled;
  }
}
