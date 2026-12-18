// Everything the road signs say, in one place.
//
// The game reads this object at boot, and `public/phrases.json` can override
// any of it without a rebuild: edit that file, refresh the page, and the road
// speaks in your words. This module is the fallback for when the JSON is
// missing (an offline build, a bare file server).
//
//   chance      how likely a 64 m stretch of road is to carry a sign
//               (0.26 ≈ one sign every 240 m; the old 0.86 gave one per 67 m)
//   extraChance a second sign on the other shoulder of the same stretch
//   plates      the enamel mile plate bolted under each phrase
//   phrases     the pool a signpost draws from; the first entry also opens the
//               county at the very first sign
export const SIGN_CONFIG = {
  chance: 0.07,
  extraChance: 0.02,
  plates: ['12 MI', '4 MI', '9 MI', '27 MI', '½ MI', '106', 'R-9'],
  phrases: [
    { phrase: '风从麦田来', subtitle: 'WHEATFIELD COUNTY · ROUTE 12' },
    { phrase: '慢一点，风景不会跑', subtitle: 'OLD COUNTY ROAD · 12 MI' },
    { phrase: '下一场雨，在星期四', subtitle: 'HIGH DESERT · WEATHER PERMITTING' },
    { phrase: '骆驼刺也会开花', subtitle: 'DESERT BOTANICAL SOCIETY' },
    { phrase: '雪化之前，记得回家', subtitle: 'NORTH RIDGE · ELEV. 1,840 M' },
    { phrase: '此路通往你还没去过的地方', subtitle: 'NO SERVICES · KEEP GOING' },
    { phrase: '如果你看见这块牌子，说明你走对了', subtitle: 'WELCOME TO THE LONG WAY' },
    { phrase: '今天适合绕远路', subtitle: 'SCENIC BYWAY · NEXT 48 MI' },
    { phrase: '老约翰的苹果派，还有两英里', subtitle: "JOHN'S DINER · OPEN LATE" },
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
  ],
};

/**
 * Merges a parsed phrases.json over the defaults. Anything missing or the wrong
 * shape is ignored, so a half-written file cannot empty the road of signs.
 */
export function applySignConfig(raw) {
  if (!raw || typeof raw !== 'object') return SIGN_CONFIG;
  const clamp01 = (value) => Math.max(0, Math.min(1, value));
  if (Number.isFinite(raw.chance)) SIGN_CONFIG.chance = clamp01(raw.chance);
  if (Number.isFinite(raw.extraChance)) SIGN_CONFIG.extraChance = clamp01(raw.extraChance);
  if (Array.isArray(raw.plates)) {
    const plates = raw.plates.filter((plate) => typeof plate === 'string' && plate.trim());
    if (plates.length) SIGN_CONFIG.plates = plates.map((plate) => plate.trim());
  }
  if (Array.isArray(raw.phrases)) {
    const phrases = raw.phrases
      .map((entry) => (typeof entry === 'string' ? { phrase: entry } : entry))
      .filter((entry) => entry && typeof entry.phrase === 'string' && entry.phrase.trim())
      .map((entry) => ({
        phrase: entry.phrase.trim(),
        subtitle:
          typeof entry.subtitle === 'string' && entry.subtitle.trim()
            ? entry.subtitle.trim()
            : 'WHEATFIELD COUNTY · ROUTE 12',
      }));
    if (phrases.length) SIGN_CONFIG.phrases = phrases;
  }
  return SIGN_CONFIG;
}
