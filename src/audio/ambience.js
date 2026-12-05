export class Ambience {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.windGain = null;
    this.windFilter = null;
    this.enabled = true;
    this.lastStep = 0;
    this.active = false;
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
    return this.enabled;
  }
}
