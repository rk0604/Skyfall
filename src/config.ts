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
    count: 8,
    /** Base cruise speed in voxels per second (individual profiles scale around this). */
    speed: 22,
    /** Base cruise altitude (world y) — low enough for ridge & valley hills to hide them. */
    flightAltitude: 13,
    /** Hit sphere radius for swept collision checks. */
    hitRadius: 2.2,
    /** Seed for deterministic spawn order & timing. */
    spawnSeed: 2026,
    firstSpawnDelay: 1.0,
    spawnIntervalMin: 2.0,
    spawnIntervalMax: 3.4,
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
    startingBudget: 400,
    /** Minimum horizontal spacing between placed units. */
    minUnitSpacing: 7,
    /** Extra clearance around the city plateau where units cannot be placed. */
    cityNoBuildPadding: 4,
  },

  /** Data-driven radar variants (tunable stats). */
  radars: {
    search: {
      name: 'Long-Range Search',
      shortName: 'Search',
      description: 'Wide 360° long-range sweep; slower position updates.',
      modelId: 'radar-search',
      cost: 110,
      range: 108,
      dishHeight: 7.5,
      fovDeg: 360,
      scanIntervalSec: 0.42,
      decoyRevealMult: 1.0,
      spinSpeed: 1.1,
      modelScale: 1.45,
      colorHex: 0x38bdf8,
    },
    'fire-control': {
      name: 'Fire Control',
      shortName: 'Fire Ctrl',
      description: 'Narrow 105° beam (press X to aim); pinpoint tracking & 2.2× faster decoy/dodge ID.',
      modelId: 'radar-fire-control',
      cost: 100,
      range: 92,
      dishHeight: 9.0,
      fovDeg: 105,
      scanIntervalSec: 0.05,
      decoyRevealMult: 2.2,
      spinSpeed: 0.0,
      modelScale: 1.45,
      colorHex: 0x60a5fa,
    },
    mobile: {
      name: 'Mobile Radar',
      shortName: 'Mobile',
      description: 'Compact, affordable 360° radar; leaves more budget for launchers.',
      modelId: 'radar-mobile',
      cost: 60,
      range: 68,
      dishHeight: 5.5,
      fovDeg: 360,
      scanIntervalSec: 0.22,
      decoyRevealMult: 1.25,
      spinSpeed: 2.6,
      modelScale: 1.35,
      colorHex: 0x22d3ee,
    },
  },

  /** Data-driven threat variants (tunable stats). */
  threats: {
    ballistic: {
      name: 'Ballistic',
      modelId: 'threat-ballistic',
      speed: 28,
      baseAlt: 15,
      arcPeak: 36,
      verticalAmp: 0.6,
      verticalCycles: 1.0,
      lateralAmp: 1.0,
      lateralCycles: 1.0,
      hitRadius: 1.15,
      damage: 1,
      isDecoy: false,
      revealTrackTime: 0,
      maxDodges: 0,
      dodgeTriggerDist: 0,
      dodgeCooldownSec: 0,
      dodgeSpeedLoss: 0,
      dodgeImpulse: 0,
      dodgeDurationSec: 0,
      dodgeRevealTrackTime: 0,
      modelScale: 1.75,
      trailHeadHex: 0xff6b35,
    },
    cruise: {
      name: 'Cruise',
      modelId: 'threat-cruise',
      speed: 21,
      baseAlt: 11.2,
      arcPeak: 0,
      verticalAmp: 2.0,
      verticalCycles: 3.5,
      lateralAmp: 2.4,
      lateralCycles: 3.0,
      hitRadius: 1.05,
      damage: 1,
      isDecoy: false,
      revealTrackTime: 0,
      maxDodges: 0,
      dodgeTriggerDist: 0,
      dodgeCooldownSec: 0,
      dodgeSpeedLoss: 0,
      dodgeImpulse: 0,
      dodgeDurationSec: 0,
      dodgeRevealTrackTime: 0,
      modelScale: 1.6,
      trailHeadHex: 0xffb703,
    },
    hypersonic: {
      name: 'Hypersonic Glider',
      modelId: 'threat-hypersonic',
      speed: 26.5,
      baseAlt: 14.0,
      arcPeak: 3.0,
      verticalAmp: 4.4,
      verticalCycles: 3.2,
      lateralAmp: 3.3,
      lateralCycles: 2.8,
      hitRadius: 1.05,
      damage: 1,
      isDecoy: false,
      revealTrackTime: 0,
      maxDodges: 0,
      dodgeTriggerDist: 0,
      dodgeCooldownSec: 0,
      dodgeSpeedLoss: 0,
      dodgeImpulse: 0,
      dodgeDurationSec: 0,
      dodgeRevealTrackTime: 0,
      modelScale: 1.65,
      trailHeadHex: 0xf43f5e,
    },
    evasive: {
      name: 'Evasive Striker',
      modelId: 'threat-evasive',
      speed: 24.5,
      baseAlt: 13.0,
      arcPeak: 1.5,
      verticalAmp: 1.8,
      verticalCycles: 2.5,
      lateralAmp: 1.8,
      lateralCycles: 2.2,
      hitRadius: 1.05,
      damage: 1,
      isDecoy: false,
      revealTrackTime: 0,
      maxDodges: 2,
      dodgeTriggerDist: 22,
      dodgeCooldownSec: 1.7,
      dodgeSpeedLoss: 0.22,
      dodgeImpulse: 12.5,
      dodgeDurationSec: 0.34,
      dodgeRevealTrackTime: 1.6,
      modelScale: 1.65,
      trailHeadHex: 0xf97316,
    },
    decoy: {
      name: 'Decoy',
      modelId: 'threat-decoy',
      speed: 22.5,
      baseAlt: 12.2,
      arcPeak: 1.5,
      verticalAmp: 2.4,
      verticalCycles: 3.0,
      lateralAmp: 2.5,
      lateralCycles: 2.5,
      hitRadius: 1.0,
      damage: 0,
      isDecoy: true,
      revealTrackTime: 2.2,
      maxDodges: 0,
      dodgeTriggerDist: 0,
      dodgeCooldownSec: 0,
      dodgeSpeedLoss: 0,
      dodgeImpulse: 0,
      dodgeDurationSec: 0,
      dodgeRevealTrackTime: 0,
      modelScale: 1.55,
      trailHeadHex: 0xf59e0b,
    },
  },

  /** Data-driven interceptor / launcher variants (keys 1-3). */
  interceptorVariants: {
    short: {
      name: 'Short-Range (Iron Dome)',
      shortName: 'Short',
      description: 'Cheap & agile; great against low cruise threats & staggered follow-up shots.',
      hotkey: '1',
      modelId: 'ic-short',
      launcherModelId: 'launcher-short',
      cost: 65,
      ammoPerLauncher: 5,
      range: 70,
      maxAltitude: 27,
      speed: 44,
      turnRateRad: 6.6,
      fuelSec: 4.5,
      hitRadius: 0.9,
      maxFlightTime: 4.5,
      modelScale: 1.25,
      launcherScale: 1.45,
      colorHex: 0x4ade80,
      trailHeadHex: 0x4ade80,
    },
    long: {
      name: 'Long-Range (S-400 / Patriot)',
      shortName: 'Long',
      description: 'Versatile all-rounder with long reach and solid mid-altitude ceiling.',
      hotkey: '2',
      modelId: 'ic-long',
      launcherModelId: 'launcher-long',
      cost: 110,
      ammoPerLauncher: 4,
      range: 102,
      maxAltitude: 44,
      speed: 52,
      turnRateRad: 5.0,
      fuelSec: 6.4,
      hitRadius: 1.0,
      maxFlightTime: 6.4,
      modelScale: 1.45,
      launcherScale: 1.55,
      colorHex: 0x38bdf8,
      trailHeadHex: 0x38bdf8,
    },
    high: {
      name: 'High-Altitude (THAAD)',
      shortName: 'High-Alt',
      description: 'Extreme speed & 85m ceiling built to intercept high ballistic warheads.',
      hotkey: '3',
      modelId: 'ic-high',
      launcherModelId: 'launcher-high',
      cost: 135,
      ammoPerLauncher: 3,
      range: 124,
      maxAltitude: 85,
      speed: 64,
      turnRateRad: 4.1,
      fuelSec: 7.8,
      hitRadius: 1.0,
      maxFlightTime: 7.8,
      modelScale: 1.55,
      launcherScale: 1.55,
      colorHex: 0xc084fc,
      trailHeadHex: 0xc084fc,
    },
  },

  /** Legacy defaults pointing to standard variants for existing helper compatibility. */
  radar: {
    cost: 110,
    range: 108,
    dishHeight: 7.5,
    modelScale: 1.45,
    spinSpeed: 1.4,
  },

  launcher: {
    cost: 110,
    range: 102,
    ammoPerLauncher: 4,
    modelScale: 1.55,
  },

  interceptors: {
    speed: 52,
    turnRateRad: 5.2,
    hitRadius: 2.6,
    maxFlightTime: 9.5,
    lastKnownArriveRadius: 3.0,
    modelScale: 1.4,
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
