import { CHUNK_LENGTH, ROAD_HALF, ROAD_SHOULDER } from '../core/constants.js';
import { BIOMES } from '../world/biomes.js';
import { roadX } from '../world/road.js';

const BIOME_ORDER = ['wheat', 'desert', 'snow', 'plains'];
const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const headingNames = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function normalizeDegrees(value) {
  return ((value % 360) + 360) % 360;
}

export class Hud {
  constructor({ seed }) {
    this.seed = seed;
    this.$ = (id) => document.getElementById(id);
    this.startScreen = this.$('startScreen');
    this.loader = this.$('loader');
    this.pauseScreen = this.$('pauseScreen');
    this.readerScreen = this.$('signReader');
    this.hud = this.$('hud');
    this.compassCanvas = this.$('compassCanvas');
    this.compassCtx = this.compassCanvas.getContext('2d');
    this.minimap = this.$('minimap');
    this.mapCtx = this.minimap.getContext('2d');
    this.currentBiome = null;
    this.biomeToastTimer = null;
    this.mapTimer = 0;
    this.readSet = this.loadReadSet();
    this.promptVisible = false;
    this.readerOpen = false;
    this.onReaderClose = null;
    this.lastSign = null;
    this.spanKey = null;
    this.setSeed(seed);
  }

  loadReadSet() {
    try {
      const raw = localStorage.getItem(`wheatfield.read.${this.seed}`);
      const parsed = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(parsed) ? parsed : []);
    } catch {
      return new Set();
    }
  }

  saveReadSet() {
    try {
      localStorage.setItem(`wheatfield.read.${this.seed}`, JSON.stringify([...this.readSet]));
    } catch {
      // Private browsing or a full disk: reading still works without storage.
    }
  }

  setSeed(seed) {
    this.seed = seed;
    this.seedLabel = this.$('seedLabel');
    this.seedInput = this.$('seedInput');
    if (this.seedLabel) this.seedLabel.textContent = `SEED ${seed}`;
    if (this.seedInput) this.seedInput.value = String(seed);
    this.$('signCount').textContent = String(this.readSet.size);
  }

  bindStartControls({ onStart, onReseed }) {
    this.onStart = onStart;
    this.onReseed = onReseed;
    this.$('startButton').addEventListener('click', () => this.onStart?.());
    this.$('resumeButton').addEventListener('click', () => this.onStart?.());
    const reseed = () => {
      const value = this.seedInput.value.trim() || String(Date.now() % 100000000);
      this.onReseed?.(value);
    };
    this.$('reseedButton').addEventListener('click', reseed);
    this.$('pauseReseedButton').addEventListener('click', reseed);
    this.$('backToTitleButton').addEventListener('click', () => window.location.reload());
    this.$('seedInput').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        reseed();
      }
    });
    this.$('closeReader').addEventListener('click', () => this.closeReader());
  }

  setLoading(progress, label) {
    const bar = this.$('loaderProgress');
    if (bar) bar.style.width = `${Math.round(clamp01(progress) * 100)}%`;
    if (label) this.$('loaderLabel').textContent = label;
  }

  hideLoader() {
    this.loader.classList.add('is-hidden');
  }

  showStart() {
    this.startScreen.classList.remove('is-hidden');
    this.hud.classList.add('is-hidden');
    this.pauseScreen.classList.add('is-hidden');
  }

  enterGame() {
    this.startScreen.classList.add('is-hidden');
    this.loader.classList.add('is-hidden');
    this.pauseScreen.classList.add('is-hidden');
    this.hud.classList.remove('is-hidden');
    this.$('firstHint').classList.remove('dismiss');
    clearTimeout(this.firstHintTimer);
    this.firstHintTimer = window.setTimeout(() => this.$('firstHint').classList.add('dismiss'), 11000);
  }

  showPause({ distance, biomeName }) {
    this.pauseScreen.classList.remove('is-hidden');
    this.$('pauseDistance').textContent = `${(distance / 1000).toFixed(2)} km`;
    this.$('pauseSigns').textContent = String(this.readSet.size);
    this.$('pauseBiome').textContent = biomeName;
    this.$('firstHint').classList.add('dismiss');
  }

  hidePause() {
    this.pauseScreen.classList.add('is-hidden');
  }

  flash(text) {
    const toast = this.$('miniToast');
    if (!toast) return;
    toast.textContent = text;
    toast.classList.add('show');
    clearTimeout(this.miniToastTimer);
    this.miniToastTimer = window.setTimeout(() => toast.classList.remove('show'), 1500);
  }

  setPrompt(text) {
    const prompt = this.$('interactionPrompt');
    if (!text) {
      prompt.classList.add('is-hidden');
      this.promptVisible = false;
      return;
    }
    if (this.$('promptText').textContent !== text) this.$('promptText').textContent = text;
    prompt.classList.remove('is-hidden');
    this.promptVisible = true;
  }

  updateBiome(key, world, z) {
    if (!key || key === this.currentBiome) return;
    this.currentBiome = key;
    const definition = BIOMES[key];
    const card = this.$('biomeCard');
    document.documentElement.style.setProperty('--accent', definition.accent);
    const hex = definition.accent.replace('#', '');
    const accentRgb = `${parseInt(hex.slice(0, 2), 16)}, ${parseInt(hex.slice(2, 4), 16)}, ${parseInt(hex.slice(4, 6), 16)}`;
    document.documentElement.style.setProperty('--accent-rgb', accentRgb);
    this.$('biomeEn').textContent = definition.english;
    this.$('biomeName').textContent = definition.name;
    this.$('biomeBlurb').textContent = definition.blurb;
    this.$('biomeIndex').textContent = `BIOME 0${BIOME_ORDER.indexOf(key) + 1} / 04`;
    this.$('toastName').textContent = definition.name;
    this.$('toastEn').textContent = definition.english;
    const toast = this.$('biomeToast');
    toast.classList.add('show');
    clearTimeout(this.biomeToastTimer);
    this.biomeToastTimer = window.setTimeout(() => toast.classList.remove('show'), 3600);
    card.animate(
      [
        { opacity: 0.35, transform: 'translateY(8px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 600, easing: 'ease-out' },
    );
  }

  openReader(sign) {
    if (!sign) return;
    this.readerOpen = true;
    const isNew = !this.readSet.has(sign.worldKey);
    this.readSet.add(sign.worldKey);
    this.saveReadSet();
    this.lastSign = sign;
    this.$('readerPhrase').textContent = sign.phrase;
    this.$('readerSub').textContent = sign.subtitle;
    const number = String(([...this.readSet].indexOf(sign.worldKey) + 1)).padStart(3, '0');
    this.$('readerIndex').textContent = `NO. ${number}`;
    this.$('readerStatus').textContent = isNew
      ? `新收录 · ${this.readSet.size} / ∞`
      : `重读 · ${this.readSet.size} / ∞`;
    this.$('signCount').textContent = String(this.readSet.size);
    this.readerScreen.classList.remove('is-hidden');
    this.$('interactionPrompt').classList.add('is-hidden');
    this.$('firstHint').classList.add('dismiss');
  }

  closeReader() {
    if (!this.readerOpen) return;
    this.readerOpen = false;
    this.readerScreen.classList.add('is-hidden');
    this.setPrompt(null);
    this.onReaderClose?.();
  }

  update(player, world, dt) {
    const heading = normalizeDegrees((Math.atan2(-Math.sin(player.yaw), -Math.cos(player.yaw)) * 180) / Math.PI);
    this.drawCompass(heading);
    const cardinalIndex = Math.round(heading / 45) % 8;
    this.$('headingText').textContent = `${CARDINALS[cardinalIndex]} ${String(Math.round(heading)).padStart(3, '0')}°`;
    this.$('distance').textContent = (player.distanceTravelled / 1000).toFixed(2);

    const distanceFromRoad = Math.abs(player.position.x - roadX(player.position.z));
    // A span is only "entered" while the walker is actually on the carriageway.
    const span = world.landform?.sectionAt(player.position.z) ?? null;
    const onSpan = span && distanceFromRoad < 9.2 ? span : null;
    const spanKey = onSpan ? `${onSpan.kind}:${onSpan.feature.z0}` : null;
    if (spanKey !== this.spanKey) {
      this.spanKey = spanKey;
      if (onSpan) this.flash(onSpan.kind === 'bridge' ? '走上桥面 · 桥下是雪谷' : '进入隧道 · 山体在头顶');
    }
    if (onSpan) {
      this.$('roadBearing').textContent = onSpan.kind === 'bridge' ? '正在过桥' : '隧道中';
    } else if (distanceFromRoad < ROAD_HALF + ROAD_SHOULDER) {
      this.$('roadBearing').textContent = '正在公路上';
    } else if (distanceFromRoad < 30) {
      this.$('roadBearing').textContent = `距公路 ${Math.round(distanceFromRoad)} m`;
    } else {
      this.$('roadBearing').textContent = '离开公路';
    }

    this.mapTimer += dt;
    if (this.mapTimer > 0.09) {
      this.mapTimer = 0;
      this.drawMinimap(player, world);
      this.$('mapCoords').textContent = `X ${Math.round(player.position.x)} · Z ${Math.round(player.position.z)}`;
    }
  }

  drawCompass(heading) {
    const ctx = this.compassCtx;
    const width = this.compassCanvas.width;
    const center = width / 2;
    const pixelsPerDegree = 5.1;
    ctx.clearRect(0, 0, width, this.compassCanvas.height);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let offset = -50; offset <= 50; offset += 1) {
      const degree = normalizeDegrees(heading + offset);
      if (Math.abs(degree - Math.round(degree)) > 0.02) continue;
      const rounded = Math.round(degree);
      if (rounded % 5 !== 0) continue;
      const x = center + (offset - (heading - Math.floor(heading))) * pixelsPerDegree;
      const major = rounded % 45 === 0;
      ctx.strokeStyle = major ? 'rgba(240,232,214,0.7)' : 'rgba(240,232,214,0.26)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, 48 - (major ? 14 : 6));
      ctx.lineTo(x, 48);
      ctx.stroke();
      if (major) {
        const label = rounded % 90 === 0 ? CARDINALS[Math.round(rounded / 90) % 4] : `${rounded}`;
        ctx.fillStyle = rounded % 90 === 0 ? 'rgba(240,232,214,0.86)' : 'rgba(240,232,214,0.38)';
        ctx.font = rounded % 90 === 0
          ? '600 15px "Noto Sans SC Variable", sans-serif'
          : '500 9px "Noto Sans SC Variable", sans-serif';
        ctx.fillText(label, x, 21);
      }
    }
  }

  drawMinimap(player) {
    const ctx = this.mapCtx;
    const width = this.minimap.width;
    const height = this.minimap.height;
    const centerX = width / 2;
    const centerY = height / 2;
    const scaleX = 1.23;
    const scaleZ = 1.08;
    const pz = player.position.z;
    const px = player.position.x;
    const toX = (x) => centerX + (x - px) * scaleX;
    const toY = (z) => centerY - (z - pz) * scaleZ;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#192019';
    ctx.fillRect(0, 0, width, height);

    // Biome bands run across the route.
    for (let z = pz - 170; z < pz + 170; z += 12) {
      const biome = this.worldDominant(z);
      const def = BIOMES[biome];
      ctx.fillStyle = def.mapColor;
      ctx.globalAlpha = 0.2;
      const y = toY(z + 12);
      const h = 12 * scaleZ + 1;
      ctx.fillRect(0, y, width, h);
      ctx.globalAlpha = 1;
    }

    ctx.strokeStyle = 'rgba(222,208,174,0.08)';
    ctx.lineWidth = 1;
    for (let i = -3; i <= 3; i += 1) {
      ctx.beginPath();
      ctx.moveTo(centerX + i * 65, 0);
      ctx.lineTo(centerX + i * 65, height);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, centerY + i * 60);
      ctx.lineTo(width, centerY + i * 60);
      ctx.stroke();
    }

    // Road ribbon.
    ctx.beginPath();
    for (let i = 0; i <= 80; i += 1) {
      const z = pz - 175 + (i / 80) * 350;
      const x = toX(roadX(z));
      const y = toY(z);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(12,15,12,0.85)';
    ctx.lineWidth = 9;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.strokeStyle = '#c9ac6e';
    ctx.lineWidth = 3.2;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,245,220,0.45)';
    ctx.lineWidth = 0.9;
    ctx.setLineDash([5, 8]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Bridges and tunnels sit on top of the route: a solid casing for a span
    // over a gorge, a dashed one for a bore through a ridge.
    const landform = this.world?.landform;
    if (landform) {
      for (const feature of landform.featuresNear(pz, 175)) {
        const bridge = feature.kind === 'bridge';
        const steps = 14;
        ctx.beginPath();
        for (let i = 0; i <= steps; i += 1) {
          const z = feature.z0 + ((feature.z1 - feature.z0) * i) / steps;
          const x = toX(roadX(z));
          const y = toY(z);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.lineCap = 'butt';
        ctx.strokeStyle = 'rgba(10,13,11,0.9)';
        ctx.lineWidth = 13;
        ctx.stroke();
        ctx.strokeStyle = bridge ? '#8fb6cf' : '#d8a05c';
        ctx.lineWidth = bridge ? 7 : 5;
        ctx.setLineDash(bridge ? [] : [7, 5]);
        ctx.stroke();
        ctx.setLineDash([]);
        if (bridge) {
          // Rungs so a span reads as a span even when the map is scaled down.
          ctx.strokeStyle = 'rgba(10,13,11,0.55)';
          ctx.lineWidth = 1;
          for (let i = 1; i < steps; i += 1) {
            const z = feature.z0 + ((feature.z1 - feature.z0) * i) / steps;
            const x = toX(roadX(z));
            const y = toY(z);
            ctx.beginPath();
            ctx.moveTo(x - 5, y);
            ctx.lineTo(x + 5, y);
            ctx.stroke();
          }
        }
      }
      ctx.lineCap = 'round';
    }

    // Farmsteads and signs from loaded chunks.
    for (const chunk of this.chunkList(player)) {
      for (const site of chunk.sites ?? []) {
        if (Math.abs(site.z - pz) > 180 || Math.abs(site.x - px) > 170) continue;
        const x = toX(site.x);
        const y = toY(site.z);
        ctx.fillStyle = '#e2d8bf';
        ctx.fillRect(x - 3, y - 3, 6, 6);
        ctx.strokeStyle = 'rgba(22,28,22,0.8)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x - 3, y - 3, 6, 6);
      }
      for (const sign of chunk.signs) {
        if (Math.abs(sign.z - pz) > 180 || Math.abs(sign.x - px) > 170) continue;
        const x = toX(sign.x);
        const y = toY(sign.z);
        ctx.beginPath();
        ctx.arc(x, y, 3.1, 0, Math.PI * 2);
        ctx.fillStyle = this.readSet.has(sign.worldKey) ? '#e4c47b' : '#b18b50';
        ctx.fill();
        ctx.strokeStyle = 'rgba(18,23,18,0.8)';
        ctx.stroke();
      }
    }

    // Player triangular heading marker.
    const forwardX = -Math.sin(player.yaw);
    const forwardY = Math.cos(player.yaw);
    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.rotate(Math.atan2(forwardX, forwardY));
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(6.2, 6);
    ctx.lineTo(0, 3.2);
    ctx.lineTo(-6.2, 6);
    ctx.closePath();
    ctx.fillStyle = '#f0e2be';
    ctx.fill();
    ctx.strokeStyle = 'rgba(20,28,22,0.8)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();

    // North arrow and scale bar.
    ctx.fillStyle = 'rgba(240,232,214,0.55)';
    ctx.font = '600 11px "Noto Sans SC Variable", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('N', width / 2, 22);
    ctx.beginPath();
    ctx.moveTo(width / 2, 28);
    ctx.lineTo(width / 2 - 4, 36);
    ctx.lineTo(width / 2 + 4, 36);
    ctx.closePath();
    ctx.fill();
    const scaleStart = width - 104;
    const scaleY = height - 22;
    ctx.strokeStyle = 'rgba(240,232,214,0.6)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(scaleStart, scaleY);
    ctx.lineTo(scaleStart + 50 * scaleX, scaleY);
    ctx.moveTo(scaleStart, scaleY - 3);
    ctx.lineTo(scaleStart, scaleY + 3);
    ctx.moveTo(scaleStart + 50 * scaleX, scaleY - 3);
    ctx.lineTo(scaleStart + 50 * scaleX, scaleY + 3);
    ctx.stroke();
    ctx.fillStyle = 'rgba(240,232,214,0.45)';
    ctx.font = '500 8px "Noto Sans SC Variable", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('50 m', width - 13, scaleY - 5);

    ctx.strokeStyle = 'rgba(222,208,174,0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, width - 1, height - 1);
  }

  chunkList(player) {
    const pz = player.position.z;
    const chunks = [];
    for (const chunk of this.world.roadChunks.values()) {
      const center = chunk.index * CHUNK_LENGTH + CHUNK_LENGTH / 2;
      if (Math.abs(center - pz) < 500) chunks.push(chunk);
    }
    return chunks;
  }

  worldDominant(z) {
    return this.world.getDominantBiome(z);
  }

  attachWorld(world) {
    this.world = world;
  }
}
