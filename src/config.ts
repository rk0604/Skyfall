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
    width: 192,
    depth: 192,
    seed: 1337,
    /** Valley floor height. */
    baseHeight: 3,
    /** Amplitude of gentle rolling noise on the floor. */
    baseNoise: 3,
    /** Spatial frequency of the floor noise. */
    baseNoiseScale: 0.045,
    minHeight: 1,
    maxHeight: 40,
    ridge: {
      /** Mean z of the ridge crest line. */
      centerZ: 52,
      wobbleAmp: 6,
      wobbleFreq: 0.045,
      /** Gaussian half-thickness of the ridge, in voxels. */
      width: 8,
      minPeak: 22,
      maxPeak: 32,
      peakNoiseScale: 0.035,
      /** Extra jaggedness multiplier range (0 = smooth). */
      jagged: 0.3,
      jaggedNoiseScale: 0.13,
    },
    /**
     * Notches cut through the ridge that missiles can fly through.
     * flatWidth: half-width of the flat pass floor; halfWidth: softness of the walls.
     */
    passes: [
      { x: 36, halfWidth: 3, flatWidth: 4 },
      { x: 82, halfWidth: 3, flatWidth: 4 },
      { x: 124, halfWidth: 3, flatWidth: 4 },
      { x: 160, halfWidth: 3, flatWidth: 4 },
    ],
    /** Gaussian hills in the valley that create radar blind spots. */
    hills: [
      { x: 58, z: 100, height: 20, radius: 8 },
      { x: 132, z: 96, height: 22, radius: 9 },
      { x: 98, z: 118, height: 13, radius: 5 },
      { x: 100, z: 86, height: 12, radius: 4.5 },
      { x: 40, z: 140, height: 16, radius: 6 },
      { x: 154, z: 138, height: 17, radius: 6 },
      { x: 28, z: 104, height: 14, radius: 5 },
      { x: 168, z: 106, height: 15, radius: 5.5 },
      { x: 120, z: 150, height: 10, radius: 4 },
      { x: 70, z: 158, height: 11, radius: 4 },
    ],
    /** Mountain walls along the east and west map edges. */
    sideWallWidth: 16,
    sideWallHeight: 30,
    sideWallNoiseScale: 0.1,
    /** Flattened plateau the city is built on. */
    cityFlatRadius: 18,
    cityGroundHeight: 4,
  },

  city: {
    x: 96,
    z: 170,
    /** Radius of the city's hit volume. */
    hitRadius: 10,
    /** Scale applied to the voxel city model. */
    modelScale: 2.2,
    /** City survives 3 hits; the 4th hit loses. */
    maxHealth: 4,
  },

  camera: {
    fovDeg: 50,
    /** Initial point the camera orbits around (can be panned). */
    target: { x: 96, y: 6, z: 106 },
    initialYawDeg: 0,
    initialPitchDeg: 55,
    minPitchDeg: 25,
    maxPitchDeg: 85,
    initialDistance: 230,
    minDistance: 25,
    maxDistance: 340,
    /** Radians of yaw/pitch per pixel of right-drag. */
    dragRotateSpeed: 0.006,
    /** Pixels the pointer may move before a press counts as a drag, not a click. */
    clickDragThreshold: 3,
    /** Zoom sensitivity for mouse wheel / two-finger vertical scroll (per pixel of deltaY). */
    wheelZoomSpeed: 0.0015,
    /** Zoom sensitivity for trackpad pinch (ctrl+wheel). */
    pinchZoomSpeed: 0.012,
    /** Yaw radians per pixel of two-finger horizontal scroll. */
    wheelRotateSpeed: 0.004,
    keyRotateSpeedDeg: 90,
    keyTiltSpeedDeg: 45,
    /** Keyboard pan speed as a fraction of camera distance per second. */
    keyPanSpeed: 0.8,
    /** Higher = snappier camera smoothing. */
    damping: 18,
    /** How far the orbit target may be panned beyond the map edge. */
    panMargin: 10,
  },

  render: {
    skyColor: 0x8fb4d9,
    fogNear: 300,
    fogFar: 650,
    shadowMapSize: 2048,
    sunDirection: { x: -0.5, y: 1.0, z: 0.35 },
    maxPixelRatio: 1,
    presets: {
      high: {
        resolutionScale: 1.0,
        antialias: true,
        shadows: true,
      },
      low: {
        resolutionScale: 0.75,
        antialias: false,
        shadows: false,
      },
    },
  },

  sim: {
    /** Fixed simulation timestep in seconds. */
    fixedDt: 1 / 60,
    /** Clamp real frame dt to avoid spiral of death after tab switch. */
    maxFrameDt: 0.1,
    /** Time multiplier while holding Shift. */
    slowMoScale: 0.25,
  },

  missiles: {
    count: 6,
    /** Base cruise speed in voxels per second (individual profiles scale around this). */
    speed: 22,
    /** Base cruise altitude (world y) — low enough for ridge & valley hills to hide them. */
    flightAltitude: 13,
    /** Hit sphere radius for swept collision checks. */
    hitRadius: 2.2,
    /** Seed for deterministic spawn order & timing. */
    spawnSeed: 2026,
    firstSpawnDelay: 1.0,
    spawnIntervalMin: 2.2,
    spawnIntervalMax: 3.6,
    /** Distance from city at which a missile begins diving into the city. */
    diveStartDistance: 24,
    /** Target altitude inside the city buildings. */
    targetY: 8,
    /** Visual scale of the voxel missile model. */
    modelScale: 1.6,
    /** Number of sampled points in each missile's exhaust trail. */
    trailPoints: 28,
    /** Generous screen-space click radius (px) around tracked missiles in manual mode. */
    clickPickRadiusPx: 54,
  },

  economy: {
    startingBudget: 350,
    /** Minimum horizontal spacing between placed units. */
    minUnitSpacing: 7,
    /** Extra clearance around the city plateau where units cannot be placed. */
    cityNoBuildPadding: 4,
  },

  radar: {
    cost: 75,
    /** Detection radius in voxels. */
    range: 78,
    /** Height of the radar dish above the terrain column it sits on. */
    dishHeight: 5.5,
    /** Visual scale of the voxel radar model. */
    modelScale: 1.4,
    /** Dish rotation speed in radians/sec. */
    spinSpeed: 1.8,
  },

  launcher: {
    cost: 100,
    /** Engagement radius in voxels. */
    range: 84,
    /** Interceptors carried by each placed launcher. */
    ammoPerLauncher: 4,
    /** Visual scale of the voxel launcher model. */
    modelScale: 1.55,
  },

  interceptors: {
    /** Speed in voxels per second (faster than incoming missiles). */
    speed: 46,
    /** Max steering turn rate in radians per second. */
    turnRateRad: 5.5,
    /** Hit sphere radius combined with missile hitRadius for swept collision. */
    hitRadius: 2.6,
    /** Max flight time before self-destruct (seconds). */
    maxFlightTime: 9.0,
    /** Distance at which an untracked interceptor reaches last-known-pos and expires. */
    lastKnownArriveRadius: 3.0,
    /** Visual scale of the voxel interceptor model. */
    modelScale: 1.35,
    /** Number of sampled points in each interceptor's trail. */
    trailPoints: 24,
    /** Minimum delay (seconds) between automated interceptor launches. */
    autoFireCooldown: 0.45,
  },

  explosions: {
    /** Duration of a voxel explosion effect in seconds. */
    duration: 0.85,
    /** Number of debris voxel cubes per explosion. */
    particleCount: 16,
    /** Camera shake amplitudes. */
    interceptShake: 0.9,
    cityHitShake: 2.8,
  },
} as const;

export type GameConfig = typeof CONFIG;
