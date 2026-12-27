/**
 * All tunable numbers live here. Game logic and rendering read from this
 * object; nothing else should hard-code gameplay values.
 *
 * World units: 1 unit = 1 voxel. The map spans x ∈ [0, width), z ∈ [0, depth).
 * North (where threats come from) is low z; the city sits at high z.
 * A terrain column at cell (cx, cz) is a stack of cubes whose top surface is at
 * y = height.
 */
export const CONFIG = {
  terrain: {
    width: 64,
    depth: 64,
    seed: 1337,
    /** Valley floor height. */
    baseHeight: 2,
    /** Amplitude of gentle rolling noise on the floor. */
    baseNoise: 1.4,
    minHeight: 1,
    maxHeight: 18,
    ridge: {
      /** Mean z of the ridge crest line. */
      centerZ: 18,
      wobbleAmp: 2.5,
      wobbleFreq: 0.14,
      /** Gaussian half-thickness of the ridge, in voxels. */
      width: 3.4,
      minPeak: 11,
      maxPeak: 15,
      /** Extra jaggedness multiplier range (0 = smooth). */
      jagged: 0.3,
    },
    /** Notches cut through the ridge that missiles can fly through. */
    passes: [
      { x: 13, halfWidth: 2.0, depth: 1.0 },
      { x: 35, halfWidth: 1.9, depth: 1.0 },
      { x: 52, halfWidth: 2.0, depth: 1.0 },
    ],
    /** Gaussian hills in the valley that create radar blind spots. */
    hills: [
      { x: 22, z: 35, height: 7.5, radius: 3.0 },
      { x: 44, z: 33, height: 8.5, radius: 3.2 },
      { x: 33, z: 41, height: 5.5, radius: 2.2 },
      { x: 12, z: 46, height: 6.0, radius: 2.6 },
      { x: 53, z: 46, height: 6.5, radius: 2.6 },
    ],
    /** Mountain walls along the east and west map edges. */
    sideWallWidth: 6,
    sideWallHeight: 12,
    /** Flattened plateau the city is built on. */
    cityFlatRadius: 7,
    cityGroundHeight: 3,
  },

  city: {
    x: 32,
    z: 55,
    /** Radius of the city's hit volume (sphere centred at ground + radius/2). */
    hitRadius: 4.5,
  },

  camera: {
    fovDeg: 50,
    /** Point the camera orbits around. */
    target: { x: 32, y: 4, z: 34 },
    initialYawDeg: 0,
    initialPitchDeg: 55,
    minPitchDeg: 30,
    maxPitchDeg: 80,
    initialDistance: 78,
    minDistance: 30,
    maxDistance: 120,
    /** Radians of yaw per pixel of drag. */
    dragRotateSpeed: 0.006,
    keyRotateSpeedDeg: 90,
    zoomStep: 1.1,
    /** Higher = snappier camera smoothing. */
    damping: 10,
  },

  render: {
    skyColor: 0x8fb4d9,
    fogNear: 110,
    fogFar: 230,
    shadowMapSize: 2048,
    sunDirection: { x: -0.5, y: 1.0, z: 0.35 },
  },
} as const;

export type GameConfig = typeof CONFIG;
