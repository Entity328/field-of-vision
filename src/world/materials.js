import { AdditiveBlending, Color, DoubleSide, LineBasicMaterial, MeshBasicMaterial, MeshStandardMaterial, SpriteMaterial } from 'three';
import {
  getAsphaltTexture,
  getBrickTexture,
  getConcreteTexture,
  getGlowTexture,
  getGravelTexture,
  getMileMarkerTexture,
  getRoofTexture,
  getSidingTexture,
  getWindowTexture,
  getWoodTexture,
} from '../core/textures.js';

export function createMaterials() {
  const asphalt = new MeshStandardMaterial({
    map: getAsphaltTexture(),
    color: 0x8d8d87,
    roughness: 0.94,
    metalness: 0.02,
    bumpMap: getAsphaltTexture(),
    bumpScale: 0.035,
  });
  const gravel = new MeshStandardMaterial({
    map: getGravelTexture(),
    color: 0xaaa18b,
    roughness: 1,
  });
  const roadPaint = new MeshStandardMaterial({
    color: 0xd8d1b7,
    roughness: 0.7,
    emissive: 0x1b1a14,
    emissiveIntensity: 0.1,
  });
  const roadPaintYellow = new MeshStandardMaterial({
    color: 0xe6bd59,
    roughness: 0.72,
    emissive: 0x3a2a08,
    emissiveIntensity: 0.08,
  });
  const roadSeam = new MeshBasicMaterial({
    color: 0x1e2020,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
  });

  const sidingTints = [0xe9e2cd, 0xd3d8ce, 0xc7d3d5, 0xd8cab4, 0xbcc5b7, 0xe4d8c9];
  const sidings = sidingTints.map(
    (color) =>
      new MeshStandardMaterial({
        map: getSidingTexture(),
        color,
        roughness: 0.88,
      }),
  );
  const roofTints = [0x5a5b57, 0x6a5146, 0x485052, 0x6a4c41, 0x4f5850];
  const roofs = roofTints.map(
    (color) =>
      new MeshStandardMaterial({
        map: getRoofTexture(),
        color,
        roughness: 0.96,
      }),
  );
  // Real glass: the texture carries an alpha channel (clear panes, solid
  // frame), so a room reads as a room from outside and the light inside shows
  // through instead of being painted on. Depth writes stay off: a pane must
  // never occlude what is behind it, and two panes of a window are meant to
  // blend.
  const windowMaterial = new MeshStandardMaterial({
    map: getWindowTexture(),
    color: 0xffffff,
    roughness: 0.18,
    metalness: 0.04,
    emissive: 0xf4b86d,
    emissiveMap: getWindowTexture(),
    emissiveIntensity: 0.12,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    alphaTest: 0,
  });
  const trim = new MeshStandardMaterial({ color: 0xe5decf, roughness: 0.72 });
  const trimShadow = new MeshStandardMaterial({ color: 0xbeb6a6, roughness: 0.8 });
  const porchWood = new MeshStandardMaterial({
    map: getWoodTexture(),
    color: 0xbca98b,
    roughness: 0.9,
  });
  const darkWood = new MeshStandardMaterial({
    map: getWoodTexture(),
    color: 0x7a6349,
    roughness: 0.94,
  });
  const brick = new MeshStandardMaterial({
    map: getBrickTexture(),
    color: 0xb98e74,
    roughness: 0.94,
  });
  const foundation = new MeshStandardMaterial({ color: 0x857c6b, roughness: 1 });
  const barnRed = new MeshStandardMaterial({
    map: getSidingTexture(),
    color: 0x9f4a36,
    roughness: 0.9,
  });
  const barnRoof = new MeshStandardMaterial({
    map: getRoofTexture(),
    color: 0x4b4b45,
    roughness: 0.95,
  });
  const whitePaint = new MeshStandardMaterial({ color: 0xe3ddcd, roughness: 0.8 });
  const metal = new MeshStandardMaterial({
    color: 0x9ba19b,
    roughness: 0.55,
    metalness: 0.55,
  });
  const metalDark = new MeshStandardMaterial({
    color: 0x5f665f,
    roughness: 0.6,
    metalness: 0.4,
  });
  const doorColors = [0x354c40, 0x6b382f, 0x3a4657, 0x5e4b36];
  const doors = doorColors.map(
    (color) => new MeshStandardMaterial({ color, roughness: 0.72 }),
  );
  const signWood = new MeshStandardMaterial({
    map: getWoodTexture(),
    color: 0x76573c,
    roughness: 0.95,
  });
  const signBack = new MeshStandardMaterial({ color: 0x4a3f2c, roughness: 0.95 });
  const poleWood = new MeshStandardMaterial({
    map: getWoodTexture(),
    color: 0x5e4b39,
    roughness: 1,
  });
  const wire = new LineBasicMaterial({ color: 0x282c2b, transparent: true, opacity: 0.72 });
  const mailboxMetal = new MeshStandardMaterial({
    color: 0x555c58,
    roughness: 0.62,
    metalness: 0.5,
  });
  const glass = new MeshStandardMaterial({
    color: 0x7a95a1,
    roughness: 0.2,
    metalness: 0.15,
    transparent: true,
    opacity: 0.78,
  });
  const mileMarker = new MeshStandardMaterial({
    map: getMileMarkerTexture(),
    color: 0xe8e6da,
    roughness: 0.72,
  });
  // Inside a farmhouse there is no sun: these two carry just enough self-lit
  // value to read as a room instead of a black box.
  const interiorFloor = new MeshStandardMaterial({
    map: getWoodTexture(),
    color: 0x9c8362,
    roughness: 0.92,
    emissive: 0x1a1410,
    emissiveIntensity: 1,
  });
  const interiorCeiling = new MeshStandardMaterial({
    color: 0xcfc4ad,
    roughness: 1,
    emissive: 0x1c1812,
    emissiveIntensity: 1,
  });
  const reflectorWhite = new MeshStandardMaterial({ color: 0xd8d7c9, roughness: 0.6 });
  const reflectorRed = new MeshStandardMaterial({
    color: 0xc45132,
    emissive: 0x3a0b04,
    emissiveIntensity: 0.35,
    roughness: 0.5,
  });

  // Abandoned cars: sun-bleached paints, black tyres, and a rust colour for the
  // panels that have given up.
  const carPaints = [0x8c8f84, 0x8f5a44, 0x5c6b7a, 0x9c9169, 0x6f7a5f].map(
    (color) =>
      new MeshStandardMaterial({
        color,
        roughness: 0.74,
        metalness: 0.18,
      }),
  );
  const tyre = new MeshStandardMaterial({ color: 0x212325, roughness: 0.96 });
  const rust = new MeshStandardMaterial({ color: 0x7a4f36, roughness: 0.98 });
  const chrome = new MeshStandardMaterial({ color: 0xb0b4b2, roughness: 0.42, metalness: 0.62 });

  // Filling station: painted canopy on galvanised legs, a red pump, and a lit
  // price board that still works after all these years.
  const canopy = new MeshStandardMaterial({ color: 0xdfd7c4, roughness: 0.82 });
  const canopyTrim = new MeshStandardMaterial({ color: 0x9d4436, roughness: 0.78 });
  const pumpBody = new MeshStandardMaterial({ color: 0xb0463a, roughness: 0.66, metalness: 0.12 });
  const pumpScreen = new MeshStandardMaterial({
    color: 0x1c2320,
    roughness: 0.3,
    emissive: 0x3f7a4a,
    emissiveIntensity: 0.7,
  });
  const stationGlow = new MeshStandardMaterial({
    color: 0xf3e6c4,
    roughness: 0.5,
    emissive: 0xf0cf8a,
    emissiveIntensity: 0.55,
  });

  // Bridges and tunnels: pale concrete that reads cold in snow light.
  const concrete = new MeshStandardMaterial({
    map: getConcreteTexture(),
    color: 0xb8b4aa,
    roughness: 0.94,
    metalness: 0.02,
  });
  const concreteDark = new MeshStandardMaterial({
    map: getConcreteTexture(),
    color: 0x8b8881,
    roughness: 0.97,
  });
  const tunnelLining = new MeshStandardMaterial({
    map: getConcreteTexture(),
    color: 0x918e87,
    roughness: 0.98,
    side: DoubleSide,
    // The bore is inside the mountain, so the sun and the sky never reach it.
    // A faint self-lit value keeps the walls readable instead of pitch black.
    emissive: 0x2b2a28,
    emissiveIntensity: 1,
  });
  // The headwall stands in daylight, so it keeps the plain concrete look.
  const tunnelPortal = tunnelLining.clone();
  tunnelPortal.emissive = new Color(0x000000);
  tunnelPortal.emissiveIntensity = 1;
  const tunnelLamp = new MeshStandardMaterial({
    color: 0xffeccd,
    emissive: 0xffc27a,
    emissiveIntensity: 2.6,
    roughness: 0.35,
  });
  const lampGlow = new SpriteMaterial({
    map: getGlowTexture(),
    color: 0xffd39a,
    transparent: true,
    opacity: 0.68,
    depthWrite: false,
    blending: AdditiveBlending,
    fog: true,
  });

  return {
    asphalt,
    gravel,
    roadPaint,
    roadPaintYellow,
    roadSeam,
    sidings,
    roofs,
    window: windowMaterial,
    trim,
    trimShadow,
    interiorFloor,
    interiorCeiling,
    porchWood,
    darkWood,
    brick,
    foundation,
    barnRed,
    barnRoof,
    whitePaint,
    metal,
    metalDark,
    doors,
    signWood,
    signBack,
    poleWood,
    wire,
    mailboxMetal,
    glass,
    mileMarker,
    reflectorWhite,
    reflectorRed,
    carPaints,
    tyre,
    rust,
    chrome,
    canopy,
    canopyTrim,
    pumpBody,
    pumpScreen,
    stationGlow,
    concrete,
    concreteDark,
    tunnelLining,
    tunnelPortal,
    tunnelLamp,
    lampGlow,
    terrain: new MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.97,
      metalness: 0,
    }),
  };
}
