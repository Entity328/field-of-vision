// Is there a sun in the sky? Replicates the sky shader's sun terms and measures
// the disc's contribution per biome, so "there is a sun over the snowfield"
// becomes a number instead of an opinion.
import { installDom, makeScene } from './softlib.mjs';
installDom();
const { Environment } = await import('../src/world/environment.js');
const THREE = await import('three');

const { scene } = await makeScene();
const cam = { position: { x: 0, y: 1.7, z: 0 } };

function settle(weights) {
  const env = new Environment(scene, { lowEnd: false, mountains: false });
  for (let i = 0; i < 700; i += 1) env.update(1 / 60, i / 60, cam, weights, null);
  return env;
}

/** The fragment shader's sun contribution, at the disc and 3° off it. */
function sunTerms(env) {
  const visibility = env.skyUniforms.sunVisibility.value;
  const direction = env.skyUniforms.sunDirection.value.clone().normalize();
  const colour = env.skyUniforms.sunColor.value;
  const offAxis = direction.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.052).normalize();
  const at = (dir) => {
    const dot = Math.max(dir.dot(direction), 0);
    const disk = Math.pow(dot, 920) * 1.6 * visibility;
    const glow = Math.pow(dot, 14) * 0.17 * (0.12 + 0.88 * visibility);
    return (disk + glow) * colour.r; // red channel is enough for a brightness ratio
  };
  return { visibility, disc: at(direction), off: at(offAxis) };
}

const cases = {
  麦田: { wheat: 1, desert: 0, snow: 0, plains: 0 },
  荒漠: { wheat: 0, desert: 1, snow: 0, plains: 0 },
  平原: { wheat: 0, desert: 0, snow: 0, plains: 1 },
  雪原: { wheat: 0, desert: 0, snow: 1, plains: 0 },
  半雪: { wheat: 0.5, desert: 0, snow: 0.5, plains: 0 },
};

const rows = [];
for (const [label, weights] of Object.entries(cases)) {
  const env = settle(weights);
  const terms = sunTerms(env);
  rows.push({ label, ...terms });
}

for (const row of rows) {
  // What the eye reads is the *contrast*: a broad glow is invisible, a disc is
  // not. Ratio 1.00 means the sky is flat there.
  row.contrast = row.off > 0 ? row.disc / row.off : Infinity;
  console.log(
    `${row.label.padEnd(4)} sunVisibility=${row.visibility.toFixed(3)}` +
      `  圆盘亮度=${row.disc.toFixed(4)}  盘外3°=${row.off.toFixed(4)}` +
      `  对比度=${row.contrast.toFixed(3)}`,
  );
}

const snow = rows.find((r) => r.label === '雪原');
const wheat = rows.find((r) => r.label === '麦田');
const fail = [];
const ok = (label, pass, detail = '') => {
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) fail.push(label);
};
const half = rows.find((r) => r.label === '半雪');
ok('雪原的太阳圆盘完全消失', snow.visibility === 0, `sunVisibility=${snow.visibility}`);
ok('雪原天空在太阳方向没有亮斑', snow.contrast < 1.02, `对比度 ${snow.contrast.toFixed(3)}`);
ok('雪原残余辉光低到看不见', snow.disc < 0.05, `绝对亮度 ${snow.disc.toFixed(4)}`);
ok('麦田的太阳照常', wheat.contrast > 1.2 && wheat.disc > 1.0, `对比度 ${wheat.contrast.toFixed(2)}`);
ok('过渡区按雪量逐渐变暗', half.disc < wheat.disc && half.disc > snow.disc,
  `${wheat.disc.toFixed(2)} → ${half.disc.toFixed(2)} → ${snow.disc.toFixed(2)}`);

console.log(fail.length ? `\n失败 ${fail.length} 项` : '\n全部通过');
process.exit(fail.length ? 1 : 0);
