// Headless probe: loads the world in Chromium and reports structure/elevation
// statistics that are hard to eyeball from a screenshot.
import { chromium } from 'playwright';

const executablePath = process.env.CHROME_PATH;
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') logs.push(`[${msg.type()}] ${msg.text()}`);
});
page.on('pageerror', (err) => logs.push(`[pageerror] ${err.stack || err.message}`));
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 180000 });
await page.waitForTimeout(1500);

const report = await page.evaluate(() => {
  const api = window.__wheatfield;
  const world = api.world;
  const landform = world.landform;
  const out = {};

  const counts = {};
  for (let z = 0; z < 12000; z += 8) {
    const key = world.getDominantBiome(z);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  out.biomes = Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, +((v / total) * 100).toFixed(1)]));

  let minDeck = Infinity;
  let maxDeck = -Infinity;
  let maxBridge = 0;
  let maxTunnel = 0;
  let minGrade = 0;
  let maxGrade = 0;
  let prevDeck = null;
  const sections = {};
  for (let z = 0; z < 6000; z += 1) {
    const deck = world.getRoadContext(z).y;
    if (prevDeck !== null) {
      const grade = (deck - prevDeck) / 1;
      minGrade = Math.min(minGrade, grade);
      maxGrade = Math.max(maxGrade, grade);
    }
    prevDeck = deck;
    const ground = landform.groundAt(z);
    minDeck = Math.min(minDeck, deck);
    maxDeck = Math.max(maxDeck, deck);
    maxBridge = Math.max(maxBridge, deck - ground);
    maxTunnel = Math.max(maxTunnel, ground - deck);
    const section = landform.sectionAt(z);
    const key = section?.kind ?? 'ground';
    sections[key] = (sections[key] ?? 0) + 1;
  }
  out.deckRange = [+minDeck.toFixed(2), +maxDeck.toFixed(2)];
  out.maxDeckGrade = +(Math.max(Math.abs(minGrade), Math.abs(maxGrade)) * 100).toFixed(1) + '%';
  out.maxBridgeClearance = +maxBridge.toFixed(2);
  out.maxTunnelOverburden = +maxTunnel.toFixed(2);
  out.sectionShare = Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, +((v / 6000) * 100).toFixed(1)]));

  // Wheat flatness: spread of ground heights over a 200 x 80 m patch.
  let wheatZ = null;
  for (let z = 50; z < 3000; z += 4) {
    if (world.getDominantBiome(z) === 'wheat' && Math.abs(landform.groundAt(z)) < 0.001) {
      wheatZ = z;
      break;
    }
  }
  if (wheatZ !== null) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < 800; i += 1) {
      const x = -140 + (i % 40) * 7;
      const z = wheatZ + Math.floor(i / 40) * 4;
      const h = world.heightAt(x, z, []);
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
    out.wheatFlatness = { z: wheatZ, min: +lo.toFixed(3), max: +hi.toFixed(3), spread: +(hi - lo).toFixed(3) };
  }

  // Snow relief: how tall the landform gets in the first snow regions.
  out.snowRelief = [];
  for (let i = 0; i < 14; i += 1) {
    const plan = landform.planFor(i);
    if (!plan.features.length) continue;
    let lo = Infinity;
    let hi = -Infinity;
    for (let u = 0; u <= 190; u += 1) {
      const g = landform.groundAt(plan.z0 + u);
      lo = Math.min(lo, g);
      hi = Math.max(hi, g);
    }
    out.snowRelief.push({
      region: i,
      low: +lo.toFixed(1),
      high: +hi.toFixed(1),
      features: plan.features.map((f) => `${f.kind}@${f.z0.toFixed(0)}-${f.z1.toFixed(0)} (${(f.u1 - f.u0).toFixed(0)}m)`),
    });
  }

  // Structure geometry sanity: portal walls must cover the terrain holes.
  const chunkErrors = [];
  const groups = [...world.roadChunks.values()].map((c) => c.group).concat([...world.tiles.values()].map((t) => t.group));
  for (const group of groups) {
    group.traverse((object) => {
      if (!object.isMesh || !object.geometry) return;
      object.geometry.computeBoundingBox();
      const box = object.geometry.boundingBox;
      const values = [...box.min.toArray(), ...box.max.toArray()];
      if (values.some((v) => !Number.isFinite(v))) chunkErrors.push({ name: object.name, box: values });
    });
  }
  out.badGeometry = chunkErrors.slice(0, 6);
  out.roadChunks = world.roadChunks.size;
  out.tiles = world.tiles.size;
  out.chunkObjects = [...world.roadChunks.values()].map((c) => ({ index: c.index, objects: c.group.children.length, colliders: c.colliders.length, structures: c.structures.length }));
  out.tileStats = [...world.tiles.values()].slice(0, 6).map((t) => ({ key: t.key, stats: t.stats }));
  let meshes = 0;
  let geometryBytes = 0;
  world.root.traverse((o) => {
    if (o.isMesh) {
      meshes += 1;
      geometryBytes += o.geometry?.attributes?.position?.array?.length ?? 0;
    }
  });
  out.meshes = meshes;
  out.positionFloats = geometryBytes;
  out.features = api.structuresNear(0, 8);
  return out;
});

console.log(JSON.stringify({ ...report, logs }, null, 2));
await browser.close();
