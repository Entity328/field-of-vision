// The county is a grid of square tiles centred on the walker. The road always
// runs along Z, but nothing stops the land from continuing sideways for as long
// as the walker cares to leave it.
export const CHUNK_LENGTH = 64;
export const CHUNK_RADIUS = 4;
export const TILE_SIZE = 64;
export const TILE_RADIUS = 4;

// A region has to outlast the distance at which the fog swallows the land, or a
// walker can see two biomes at once. The fog is drawn close (around 230 m, see
// environment.js) so that a single wheat region's solid core — 528 m after the
// 120 m cross-fades — comfortably exceeds the view: stand anywhere in the wheat
// and the edge never shows. A region is twelve 64 m tiles long, well past the
// sighting distance.
export const REGION_LENGTH = 768;
export const REGION_BLEND = 120;

export const ROAD_HALF = 4.7;
export const ROAD_SHOULDER = 2.1;

// Bridge cross section. The deck is a little wider than the gravel so the
// parapets have something to stand on.
export const BRIDGE_HALF = 7.35;
export const BRIDGE_RAIL_HEIGHT = 1.08;
export const BRIDGE_SLAB_DEPTH = 1.05;
export const BRIDGE_PIER_SPACING = 17;

// Tunnel cross section: vertical walls up to the spring line, then a round arch.
export const TUNNEL_HALF = 7.6;
export const TUNNEL_SPRING = 2.45;
export const TUNNEL_CROWN = 6.55;
export const TUNNEL_PORTAL_HALF_WIDTH = 11.4;
export const TUNNEL_PORTAL_HEIGHT = 9.6;
export const TUNNEL_PORTAL_DEPTH = 4.6;

export const PLAYER_EYE = 1.72;
export const PLAYER_RADIUS = 0.45;
export const WALK_SPEED = 4.6;
export const SPRINT_SPEED = 9.2;

export const DEFAULT_SEED = 19470613;

// Driving. The county is measured in the same units as everything else: one
// "coordinate unit" is one metre of road. One refuel — a pump or a full barrel
// — carries a car 4000 m (4 km); abandoned cars are 4800 m apart on average,
// and a filling station turns up every 4096 m, so a driver who runs dry walks
// the last stretch, and the numbers are tuned in one place.
export const FUEL_RANGE = 16000;
export const FUEL_MAX = 16000;
export const VEHICLE_SPACING = 4800;
export const STATION_SPACING = 4096;
export const CAR_MAX_SPEED = 28; // m/s, about 100 km/h

// The carried inventory. Everything a walker picks up goes in it and every
// item has a weight; the total is capped, so a field of drums is not a pocket
// dimension. Oil drums are the only item so far: five kilograms each, and four
// of them fill the twenty the walker can carry.
export const INVENTORY_MAX_WEIGHT = 20;
export const BARREL_WEIGHT = 5;
export const CAR_REVERSE_SPEED = 5.5;


export const BIOME_KEYS = ['wheat', 'desert', 'snow', 'plains'];

// Share of the world each biome asks for. Region 0 is always wheat, so the
// observed share of wheat is a little higher than this number.
export const BIOME_SHARE = [
  { key: 'snow', weight: 0.6 },
  { key: 'wheat', weight: 0.25 },
  { key: 'desert', weight: 0.1 },
  { key: 'plains', weight: 0.05 },
];
