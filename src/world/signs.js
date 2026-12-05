import { BoxGeometry, Group, Mesh, MeshStandardMaterial, PlaneGeometry } from 'three';
import { getRoutePlateTexture, getSignTexture } from '../core/textures.js';
import { hashInt } from '../core/random.js';
import { roadAngle } from './road.js';

export const SIGN_PHRASES = [
  { phrase: '风从麦田来', subtitle: 'WHEATFIELD COUNTY · ROUTE 12' },
  { phrase: '慢一点，风景不会跑', subtitle: 'OLD COUNTY ROAD · 12 MI' },
  { phrase: '下一场雨，在星期四', subtitle: 'HIGH DESERT · WEATHER PERMITTING' },
  { phrase: '骆驼刺也会开花', subtitle: 'DESERT BOTANICAL SOCIETY' },
  { phrase: '雪化之前，记得回家', subtitle: 'NORTH RIDGE · ELEV. 1,840 M' },
  { phrase: '此路通往你还没去过的地方', subtitle: 'NO SERVICES · KEEP GOING' },
  { phrase: '如果你看见这块牌子，说明你走对了', subtitle: 'WELCOME TO THE LONG WAY' },
  { phrase: '今天适合绕远路', subtitle: 'SCENIC BYWAY · NEXT 48 MI' },
  { phrase: '老约翰的苹果派，还有两英里', subtitle: 'JOHN\'S DINER · OPEN LATE' },
  { phrase: '请让风先过', subtitle: 'OPEN RANGE · WIND ADVISORY' },
  { phrase: '所有的麦子都在等一阵风', subtitle: 'FARM ROAD 106 · WHEAT SEASON' },
  { phrase: '前面的小镇没有名字', subtitle: 'UNINCORPORATED · POP. 41' },
  { phrase: '别按喇叭，奶牛在午睡', subtitle: 'LIVESTOCK MAY BE PRESENT' },
  { phrase: '你走多慢，黄昏就多长', subtitle: 'SUNSET ROUTE · MILE 214' },
  { phrase: '路是写给远方的一封信', subtitle: 'STATE LINE · 9 MI' },
  { phrase: '这里的海拔刚刚好', subtitle: 'ELEVATION 1,262 M · AIR IS FREE' },
  { phrase: '停下来，听一会儿电线', subtitle: 'NO RADIO · JUST THE WIND' },
  { phrase: '往北是雪，往南是沙', subtitle: 'DIVIDE COUNTY · ROUTE 9' },
  { phrase: '草长得很慢，人也是', subtitle: 'PRAIRIE PRESERVE · SLOW GROWTH' },
  { phrase: '邮差星期三来，别错过', subtitle: 'RURAL DELIVERY · BOX 14' },
  { phrase: '所有远方，都从路边开始', subtitle: 'BEGIN SCENIC ROUTE' },
  { phrase: '如果你迷路了，就跟着电线走', subtitle: 'POWER LINE ROAD · DUE NORTH' },
  { phrase: '这条路上只有一件事要赶：日落', subtitle: 'CHASE THE SUN · 18:42' },
  { phrase: '麦子熟了，世界就轻了一点', subtitle: 'HARVEST SEASON · COUNTY 6' },
  { phrase: '前方没有景点，只有风景', subtitle: 'NO ATTRACTIONS · ALL VIEWS' },
  { phrase: '雪地里没有脚印，你是第一个', subtitle: 'FRESH SNOW · 2 INCHES' },
  { phrase: '慢一点，骆驼刺会扎人', subtitle: 'DESERT CAUTION · STAY ON ROAD' },
  { phrase: '晚饭前回来就好', subtitle: 'HOME IS THAT WAY · 4 MI' },
];

export const SIGN_DISTANCE_PLATES = ['12 MI', '4 MI', '9 MI', '27 MI', '½ MI', '106', 'R-9'];

export function makeSignSite({ x, z, y, side, seed }) {
  const rng = hashInt(seed, Math.floor(x * 7), Math.floor(z * 7));
  const entry = SIGN_PHRASES[rng % SIGN_PHRASES.length];
  const plate = SIGN_DISTANCE_PLATES[Math.floor((rng >>> 8) % SIGN_DISTANCE_PLATES.length)];
  return {
    x,
    z,
    y,
    side,
    seed,
    ...entry,
    subtitle: `${entry.subtitle}  ·  ${plate}`,
    rotation: Math.PI + roadAngle(z),
    worldKey: `sign:${Math.floor(z)}:${side}`,
  };
}

export function buildSignpost(site, materials, addCollider) {
  const group = new Group();
  group.name = 'sign';
  group.position.set(site.x, site.y, site.z);
  group.rotation.y = site.rotation;

  const postHeight = 2.85;
  for (const x of [-1.08, 1.08]) {
    const post = new Mesh(new BoxGeometry(0.12, postHeight, 0.12), materials.signWood);
    post.position.set(x, postHeight / 2, 0);
    post.castShadow = true;
    post.receiveShadow = true;
    group.add(post);
    const cap = new Mesh(new BoxGeometry(0.18, 0.08, 0.18), materials.metalDark);
    cap.position.set(x, postHeight + 0.03, 0);
    group.add(cap);
  }

  addBox(group, materials.signBack, 3.05, 0.94, 0.1, 0, 2.11, 0);
  addBox(group, materials.signWood, 3.3, 0.18, 0.16, 0, 2.72, 0);

  const texture = getSignTexture(site.phrase, site.subtitle);
  const boardMaterial = new MeshStandardMaterial({
    map: texture,
    roughness: 0.82,
    metalness: 0.02,
  });
  const front = new Mesh(new PlaneGeometry(2.92, 0.82), boardMaterial);
  front.position.set(0, 2.11, 0.056);
  group.add(front);
  const back = new Mesh(new PlaneGeometry(2.92, 0.82), boardMaterial);
  back.position.set(0, 2.11, -0.056);
  back.rotation.y = Math.PI;
  group.add(back);

  // A little enamel mile plate under the phrase, like the ones bolted onto
  // rural route markers for decades.
  addBox(group, materials.trim, 1.1, 0.3, 0.05, 1.0, 1.55, 0.07, false);
  const plateMaterial = new MeshStandardMaterial({ map: getRoutePlateTexture(), roughness: 0.7 });
  const plate = new Mesh(new PlaneGeometry(1.0, 0.23), plateMaterial);
  plate.position.set(1.0, 1.55, 0.1);
  group.add(plate);

  const brace = addBox(group, materials.metalDark, 2.3, 0.08, 0.07, 0, 1.72, 0.02, false);
  brace.rotation.z = 0.03;

  addCollider({ x: site.x, z: site.z, radius: 0.7 });
  return group;
}

function addBox(parent, material, width, height, depth, x, y, z, castShadow = true) {
  const mesh = new Mesh(new BoxGeometry(width, height, depth), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}
