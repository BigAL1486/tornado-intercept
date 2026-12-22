// World conventions
//   +x = east, -z = north, +y = up. Units: metres, seconds, m/s.
//   Truck forward at yaw 0 is -z (north); yaw increases clockwise seen from above (toward east).

export const ROAD = {
  L: 804.67,        // half-mile road grid spacing
  EW0: -180,        // z of the reference east-west road (roads at EW0 + k*L)
  NS0: 0,           // x of the reference north-south road (roads at NS0 + k*L)
  half: 4.1,        // half width of the graded caliche surface
  ditch: 8.2,       // distance from centreline to the ditch bottom
  ditchDepth: 0.85,
  edge: 12.0,       // field edge; fences stand at 11.4
  fence: 11.4,
  pole: 9.9,        // utility pole line, on the east side of N-S roads and north side of E-W roads
};

// Late-May Kansas golden hour: sun at azimuth 293 deg (WNW), a few degrees up.
const AZ = (293 * Math.PI) / 180, EL = (6.2 * Math.PI) / 180;
export const SUN_DIR = [Math.sin(AZ) * Math.cos(EL), Math.sin(EL), -Math.cos(AZ) * Math.cos(EL)];
// Six degrees up, the sun is pale gold, not orange. Most of the warmth in a storm photo comes from the sky round it.
export const SUN_COL = [1.0, 0.735, 0.445];
export const SUN_POWER = 6.4;

export const QUALITY = {
  high: {
    name: 'HIGH', maxPixels: 1920 * 1080, maxDpr: 1.25, msaa: 4, volScale: 0.5, cloudSteps: 72, rainSteps: 14,
    shadow: 2048, grass: 1.0, rain: 1.0, particles: 700, debris: 1800, aniso: 8, terrainN: 96, stormMap: 384,
  },
  ultra: {
    name: 'ULTRA', maxPixels: 3840 * 2160, maxDpr: 2, msaa: 4, volScale: 0.5, cloudSteps: 110, rainSteps: 22,
    shadow: 4096, grass: 1.7, rain: 1.6, particles: 1100, debris: 2800, aniso: 16, terrainN: 128, stormMap: 512,
  },
};
